-- Smaller points of the audit: LO-06, LO-08, LO-09, LO-16, RI-05, RI-06, and "Ajouté par" on teachers.
-- Deploy the new invite-user right AFTER this migration: it calls the functions of section 3, and the
-- old one adds members with the director's own rights, which that section takes away.

-- ---------------------------------------------------------------------------- 1. Journal and stamps
create or replace function private.log_columns(p_table text)
returns text[] language sql immutable set search_path = '' as $$
  select case p_table
    when 'students'          then array['id','school_id','stage','staff','source','last_contact','created_at','level','filiere','archived_at','created_by_name','updated_at','updated_by_name']
    when 'school_members'    then array['school_id','user_id','role','teacher_id','created_at']
    when 'enrollments'       then array['id','school_id','student_id','course_id','group_id','enrolled_on','status','total','created_at','monthly_fee','ends_on','created_by_name','updated_at','updated_by_name']
    when 'teachers'          then array['id','school_id','subject','contract','hourly_rate','monthly_salary','pay_mode','per_student_rate','revenue_share','color','created_at','created_by_name','updated_at','updated_by_name']
    when 'student_documents' then array['id','school_id','student_id','type','status','created_at']
    when 'student_notes'     then array['id','school_id','student_id','created_at','created_by_name','updated_at','updated_by_name']
    when 'complaints'        then array['id','school_id','student_id','source','category','status','created_at','closed_at']
    else null
  end;
$$;

-- 0054 added these to teachers, whose columns are readable one by one (0020): nobody could see them.
grant select (created_by_name, updated_at, updated_by_name) on public.teachers to authenticated;

-- ---------------------------------------------------------------------------- 2. A note's author
create function private.stamp_note_author()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.author_id is not null then new.author_id := old.author_id; end if; -- null: the login was deleted
  elsif auth.uid() is not null then new.author_id := auth.uid();
  end if;
  return new;
end $$;
create trigger stamp_note_author before insert or update on public.student_notes
  for each row execute function private.stamp_note_author();

-- ---------------------------------------------------------------------------- 3. Members come by invitation
-- A director could insert any login's id into their school, or swap one in an existing line. Now
-- they read, edit (name, role, teacher) and remove; only invite-user adds, through the function below.
drop policy "director manages members" on public.school_members;
create policy "director reads members" on public.school_members for select to authenticated using (private.has_role(school_id, '{director}'));
create policy "director edits members" on public.school_members for update to authenticated
  using (private.has_role(school_id, '{director}')) with check (private.has_role(school_id, '{director}'));
create policy "director removes members" on public.school_members for delete to authenticated using (private.has_role(school_id, '{director}'));
revoke insert, update on public.school_members from authenticated;
grant update (full_name, role, teacher_id) on public.school_members to authenticated;

-- One attempt counted, or refused past p_max in an hour. The school's row is locked: ten requests
-- sent together used to read the same count (RI-05).
create function public.claim_invite(p_school_id bigint, p_actor uuid, p_max integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.schools s where s.id = p_school_id for no key update;
  if (select count(*) from public.invite_attempts i where i.school_id = p_school_id and i.at > now() - interval '1 hour') >= p_max then return false; end if;
  insert into public.invite_attempts (school_id, actor) values (p_school_id, p_actor);
  return true;
end $$;

-- The service role has no row security to stop it, so the rules are checked again here.
create function public.add_invited_member(p_actor uuid, p_school_id bigint, p_user_id uuid, p_role text, p_email text, p_full_name text, p_teacher_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor text;
begin
  select coalesce(nullif(trim(m.full_name), ''), m.email) into v_actor from public.school_members m
   where m.school_id = p_school_id and m.user_id = p_actor and m.role = 'director';
  if not found then raise exception 'Seul le directeur peut inviter des utilisateurs.' using errcode = '42501'; end if;
  if private.is_frozen(p_school_id) then raise exception 'École en lecture seule.' using errcode = '42501'; end if;
  insert into public.school_members (school_id, user_id, role, email, full_name, teacher_id)
  values (p_school_id, p_user_id, p_role, p_email, nullif(trim(p_full_name), ''), case when p_role = 'teacher' then p_teacher_id end);
  -- The journal's trigger saw the service role; the line says which director invited.
  update public.activity_log set actor = p_actor, actor_name = v_actor
   where id = (select max(l.id) from public.activity_log l where l.school_id = p_school_id and l.table_name = 'school_members'
               and l.action = 'INSERT' and l.new_row ->> 'user_id' = p_user_id::text);
end $$;
revoke execute on function public.claim_invite(bigint, uuid, integer), public.add_invited_member(uuid, bigint, uuid, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.claim_invite(bigint, uuid, integer), public.add_invited_member(uuid, bigint, uuid, text, text, text, bigint) to service_role;

-- ---------------------------------------------------------------------------- 4. The student limit, two desks at once (RI-05)
create or replace function private.enforce_student_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cap integer;
begin
  select s.student_limit into cap from public.schools s where s.id = new.school_id;
  if cap is null then return new; end if;
  -- Locked before counting: two desks adding the last student each used to see one place left.
  perform 1 from public.schools s where s.id = new.school_id for no key update;
  if (select count(*) from public.students st where st.school_id = new.school_id) >= cap then
    raise exception 'Limite de % étudiants atteinte.', cap using errcode = 'CL001';
  end if;
  return new;
end $$;

-- Same file names as student documents (0037): "?" or "#" would break the backup, which now copies this bucket too.
create policy "teacher documents keep simple names" on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'teacher-documents' or name ~ '^[0-9]+/[0-9]+/[A-Za-z0-9._-]+$');

-- ---------------------------------------------------------------------------- 5. Orders: the caller's address
-- A plain md5 of an IPv4 address is undone by trying them all. Now it is hashed with a key only the
-- database knows, and forgotten after a day: the hourly bound needs no more.
insert into private.app_settings (key, value) values ('ip_hash_key', gen_random_uuid()::text || gen_random_uuid()::text) on conflict (key) do nothing;
create or replace function private.client_ip_hash()
returns text language sql stable security definer set search_path = '' as $$
  -- Hashed twice, the key first each time (the shape of HMAC): pgcrypto is not in the test database.
  select encode(sha256(k.key || sha256(k.key || convert_to(i.ip, 'UTF8'))), 'hex')
    from (select convert_to(value, 'UTF8') as key from private.app_settings where key = 'ip_hash_key') k,
         (select nullif(trim(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'cf-connecting-ip'), '') as ip) i
   where i.ip is not null;
$$;
revoke all on function private.client_ip_hash() from public, anon, authenticated;
update public.orders set ip_hash = null where ip_hash is not null;

create function private.forget_old_ips()
returns void language sql security definer set search_path = '' as $$
  update public.orders set ip_hash = null where ip_hash is not null and created_at < now() - interval '24 hours';
$$;
revoke all on function private.forget_old_ips() from public, anon, authenticated;
do $$ begin
  perform cron.schedule('forget-order-ips', '15 * * * *', 'select private.forget_old_ips()');
exception when others then
  raise notice 'pg_cron unavailable here: order addresses are not erased by themselves.';
end $$;

-- 0036's place_order. RI-06: the platform ceiling now counts and stops anonymous orders only, so a
-- flood of them no longer blocks someone who has signed in (bound to ten a day by account).
create or replace function public.place_order(
  p_school_name text, p_school_type text, p_wilaya text, p_director_name text,
  p_email text, p_phone text, p_plan text, p_billing text, p_notes text default null,
  p_extra_students integer default 0, p_extra_on_quote boolean default false
) returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint; clean_email text := lower(trim(p_email)); v_ip text := private.client_ip_hash();
begin
  if (select count(*) from public.orders o where o.email = clean_email and o.created_at > now() - interval '1 day') >= 5 then
    raise exception 'Trop de demandes pour cette adresse. Contactez-nous directement.' using errcode = '53400';
  end if;
  if auth.uid() is not null and (select count(*) from public.orders o
      where o.user_id = auth.uid() and o.created_at > now() - interval '1 day') >= 10 then
    raise exception 'Trop de demandes pour ce compte. Contactez-nous directement.' using errcode = '53400';
  end if;
  if v_ip is not null and (select count(*) from public.orders o
      where o.ip_hash = v_ip and o.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Trop de demandes depuis cette connexion. Réessayez dans une heure ou contactez-nous.' using errcode = '53400';
  end if;
  if auth.uid() is null and (select count(*) from public.orders o
      where o.billing <> 'trial' and o.user_id is null and o.created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Trop de demandes en ce moment. Réessayez dans quelques minutes.' using errcode = '53400';
  end if;
  insert into public.orders (school_name, school_type, wilaya, director_name, email, phone, plan, billing, notes, user_id,
                             extra_students, extra_on_quote, ip_hash)
  values (trim(p_school_name), nullif(trim(p_school_type), ''), trim(p_wilaya), trim(p_director_name),
          clean_email, regexp_replace(p_phone, '[^0-9]', '', 'g'), p_plan, p_billing, nullif(trim(p_notes), ''), auth.uid(),
          coalesce(p_extra_students, 0), coalesce(p_extra_on_quote, false), v_ip)
  returning id into new_id;
  return new_id;
end $$;
