-- The school's "today" is an Algiers day. The server runs on UTC, one hour behind (Algeria has no
-- daylight saving), so from 23:00 to midnight UTC current_date was still yesterday in Algiers:
-- a payment or enrolment saved then without a date got yesterday's date, a monthly enrolment closed
-- then ended a day early, and the subscription grace, trial end and deletion dates were a day late.
-- private.today() is the Algiers date; every function and default that used current_date uses it now.
-- The functions below are the current definitions with only current_date replaced.

create function private.today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Africa/Algiers')::date $$;
revoke execute on function private.today() from public;
grant execute on function private.today() to authenticated, anon, service_role;

alter table public.enrollments alter column enrolled_on set default private.today();
alter table public.payments alter column paid_on set default private.today();

-- approve_order(bigint)
CREATE OR REPLACE FUNCTION public.approve_order(p_order_id bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o public.orders; new_school bigint;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Commande introuvable.'; end if;
  if o.school_id is not null then return o.school_id; end if;

  if o.renews_school_id is not null then
    -- From the current end date if still running, from today if it had lapsed. A school opened
    -- before plans had a limit keeps having none; otherwise the plan's 500 plus any pack, never less
    -- than what it already had.
    update public.schools set billing = o.billing,
      paid_until = greatest(coalesce(paid_until, private.today()), private.today())
        + case o.billing when 'yearly' then interval '1 year' when 'semester' then interval '6 months' else interval '1 month' end,
      student_limit = case when student_limit is null then null else greatest(student_limit, 500 + o.extra_students) end
     where id = o.renews_school_id;
    update public.orders set school_id = o.renews_school_id, status = 'payé', paid_at = coalesce(paid_at, now()) where id = p_order_id;
    return o.renews_school_id;
  end if;

  if o.user_id is null then
    -- Only an account that has confirmed this address may claim the order (0014).
    select u.id into o.user_id from auth.users u
     where lower(u.email) = o.email and u.email_confirmed_at is not null;
    if o.user_id is null then raise exception 'Cette commande n''a pas de compte confirmé : le directeur doit créer son compte avec ''%'' et cliquer le lien de confirmation.', o.email; end if;
    update public.orders set user_id = o.user_id where id = p_order_id;
  end if;

  insert into public.schools (name, slug, currency, billing, paid_until, kind, student_limit)
  values (o.school_name, private.school_slug(o.school_name), 'DA', o.billing,
          private.today() + case o.billing when 'yearly' then interval '1 year' when 'semester' then interval '6 months' else interval '1 month' end,
          case when o.school_type ilike '%soutien%' then 'soutien' else 'formation' end,
          500 + o.extra_students)   -- a pack on quote is added by hand once agreed
  returning id into new_school;

  insert into public.school_members (school_id, user_id, role, full_name, email)
  values (new_school, o.user_id, 'director', o.director_name, o.email);

  update public.orders set school_id = new_school, status = 'payé', paid_at = coalesce(paid_at, now()) where id = p_order_id;
  return new_school;
end $function$;

-- create_enrollment(bigint,bigint,bigint,bigint,date,integer,text,integer,text,integer,text)
CREATE OR REPLACE FUNCTION public.create_enrollment(p_school_id bigint, p_student_id bigint, p_course_id bigint, p_group_id bigint, p_enrolled_on date, p_total integer, p_notes text, p_first_payment integer, p_method text, p_monthly_fee integer DEFAULT NULL::integer, p_proof_path text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_id bigint;
begin
  insert into public.enrollments (school_id, student_id, course_id, group_id, enrolled_on, status, total, notes, monthly_fee)
  values (p_school_id, p_student_id, p_course_id, p_group_id, coalesce(p_enrolled_on, private.today()), 'Inscrit',
          case when p_monthly_fee is null then p_total else 0 end, nullif(trim(p_notes), ''), p_monthly_fee)
  returning id into v_id;
  if p_group_id is not null then
    insert into public.group_students (school_id, group_id, student_id) values (p_school_id, p_group_id, p_student_id)
    on conflict do nothing;
  end if;
  if coalesce(p_first_payment, 0) > 0 then
    insert into public.payments (school_id, enrollment_id, amount, paid_on, method, month_no, proof_path)
    values (p_school_id, v_id, p_first_payment, coalesce(p_enrolled_on, private.today()), p_method,
            case when p_monthly_fee is not null then 1 end, p_proof_path);
  end if;
  return v_id;
end;
$function$;

-- due_school_deletions()
CREATE OR REPLACE FUNCTION public.due_school_deletions()
 RETURNS SETOF bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select id from public.schools where delete_after is not null and delete_after <= private.today();
$function$;

-- private.close_monthly_enrollment()
CREATE OR REPLACE FUNCTION private.close_monthly_enrollment()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.monthly_fee is not null and new.ends_on is null
     and new.status in ('Terminé', 'Abandonné') and old.status is distinct from new.status then
    new.ends_on := private.today();
  end if;
  return new;
end $function$;

-- private.is_frozen(bigint)
CREATE OR REPLACE FUNCTION private.is_frozen(p_school_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (select s.is_demo or s.delete_after is not null or (s.paid_until is not null
       and private.today() > s.paid_until + case when s.billing = 'trial' then 3 else 15 end)
     from public.schools s where s.id = p_school_id),
    false);
$function$;

-- purge_school(bigint)
CREATE OR REPLACE FUNCTION public.purge_school(p_school_id bigint)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_users uuid[];
begin
  if not exists (select 1 from public.schools where id = p_school_id and delete_after is not null and delete_after <= private.today()) then
    raise exception 'École % : aucune suppression due.', p_school_id;
  end if;
  select coalesce(array_agg(user_id), '{}') into v_users from public.school_members where school_id = p_school_id;
  -- Kept for the accounts: what was bought and when; erased: who.
  update public.orders set director_name = 'Supprimé', email = 'supprime-' || id || '@classtra.invalid',
         -- A placeholder unique per order: 0033 allows one trial per phone number.
         phone = '05' || lpad((id % 100000000)::text, 8, '0'), user_id = null, notes = null
   where school_id = p_school_id or renews_school_id = p_school_id or user_id = any (v_users);
  -- The school and all it holds, then the two tables that only name it (no foreign key). The
  -- activity log last: the deletions themselves are logged by its triggers on the way out.
  delete from public.schools where id = p_school_id;
  delete from public.invite_attempts where school_id = p_school_id;
  delete from public.activity_log where school_id = p_school_id;
  return query select u from unnest(v_users) u
    where not exists (select 1 from public.school_members m where m.user_id = u);
end $function$;

-- request_school_deletion(bigint,text)
CREATE OR REPLACE FUNCTION public.request_school_deletion(p_school_id bigint, p_confirm_name text)
 RETURNS date
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_name text; v_when date := private.today() + 30;
begin
  if not private.has_role(p_school_id, '{director}') then
    raise exception 'Seul le directeur peut supprimer l''école.' using errcode = '42501';
  end if;
  select name into v_name from public.schools where id = p_school_id and not is_demo;
  if v_name is null or lower(trim(p_confirm_name)) <> lower(trim(v_name)) then
    raise exception 'Le nom saisi ne correspond pas au nom de l''école.' using errcode = 'CL005';
  end if;
  update public.schools set delete_after = v_when, delete_requested_by = auth.uid() where id = p_school_id;
  return v_when;
end $function$;

-- start_trial(text,text,text,text,text)
CREATE OR REPLACE FUNCTION public.start_trial(p_school_name text, p_school_type text, p_wilaya text, p_director_name text, p_phone text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
  v_email text;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  new_order bigint;
  new_school bigint;
begin
  -- Only an address its owner has proved (0014): no trials on someone else's email.
  select lower(u.email) into v_email from auth.users u where u.id = uid and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Confirmez votre adresse email avant de démarrer l''essai.' using errcode = '42501';
  end if;
  if exists (select 1 from public.school_members m where m.user_id = uid) then
    raise exception 'Ce compte a déjà une école.' using errcode = 'CL004';
  end if;
  if exists (select 1 from public.orders o where o.billing = 'trial' and (o.email = v_email or o.phone = v_phone)) then
    raise exception 'Un essai gratuit a déjà été utilisé avec cet email ou ce téléphone.' using errcode = 'CL003';
  end if;
  -- Trials only: orders, however many, never block a trial.
  if (select count(*) from public.orders o where o.billing = 'trial' and o.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Trop de demandes en ce moment. Réessayez dans quelques minutes.' using errcode = '53400';
  end if;

  -- Recorded as an order already paid: the trigger that opens schools fires on a status update,
  -- not on this insert, so the school is opened here and only here.
  insert into public.orders (school_name, school_type, wilaya, director_name, email, phone, plan, billing, user_id, status, paid_at, ip_hash)
  values (trim(p_school_name), nullif(trim(p_school_type), ''), trim(p_wilaya), trim(p_director_name), v_email, v_phone,
          'standard', 'trial', uid, 'payé', now(), private.client_ip_hash())
  returning id into new_order;

  -- The director's mobile doubles as the school's phone until they change it in Settings.
  insert into public.schools (name, slug, currency, billing, paid_until, kind, student_limit, phone)
  values (trim(p_school_name), private.school_slug(trim(p_school_name)), 'DA', 'trial', private.today() + 14,
          case when p_school_type ilike '%soutien%' then 'soutien' else 'formation' end, 500, v_phone)
  returning id into new_school;

  insert into public.school_members (school_id, user_id, role, full_name, email)
  values (new_school, uid, 'director', trim(p_director_name), v_email);

  update public.orders set school_id = new_school where id = new_order;
  return new_school;
exception when unique_violation then
  -- Two requests at once with the same email or phone: the second one lands here.
  raise exception 'Un essai gratuit a déjà été utilisé avec cet email ou ce téléphone.' using errcode = 'CL003';
end $function$;

-- 0037's teacher register window computed the same Algiers date inline; it now uses the shared one.
create or replace function private.teacher_attendance_window()
returns trigger language plpgsql security definer set search_path = '' as $$
declare today date := private.today();
begin
  if auth.uid() is not null and not private.has_role(new.school_id, '{director,secretaire}')
     and new.session_date not between today - 7 and today then
    raise exception 'Un formateur fait l''appel du jour et des 7 derniers jours seulement.' using errcode = 'CL006';
  end if;
  return new;
end $$;
