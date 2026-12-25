-- The Classtra team's page (/equipe): orders, packs, requests and subscriptions without the SQL editor.
--
-- Who is in the team is a private table no one reads or writes from the app. To add someone:
--   insert into private.classtra_team (user_id) select id from auth.users where email = '...';
-- Hiding the page protects nothing: every function checks the caller first (42501), locks the row it
-- changes so two clicks count once, and leaves a line in private.team_actions.
-- Also here (RI-08): once a purge has begun removing a school's files, its deletion can no longer be cancelled.

create table private.classtra_team (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
create table private.team_actions (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid not null,          -- no foreign key: the line outlives the account
  actor_email text,
  action text not null,
  target_id bigint not null,
  detail jsonb not null default '{}'
);
revoke all on private.classtra_team, private.team_actions from public, anon, authenticated;

create function public.is_classtra_team()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.classtra_team t where t.user_id = (select auth.uid()));
$$;
create function private.require_team()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_classtra_team() then raise exception 'Réservé à l''équipe Classtra.' using errcode = '42501'; end if;
end $$;
create function private.log_team(p_action text, p_target bigint, p_detail jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into private.team_actions (actor, actor_email, action, target_id, detail)
  values (auth.uid(), (select u.email from auth.users u where u.id = auth.uid()), p_action, p_target, p_detail);
$$;
revoke all on function private.require_team(), private.log_team(text, bigint, jsonb) from public, anon, authenticated;

create function public.team_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_team();
  return jsonb_build_object(
    'orders', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc), '[]') from (
      select o.id, o.created_at, o.school_name, o.school_type, o.wilaya, o.director_name, o.email, o.phone, o.billing,
             o.extra_students, o.extra_on_quote, o.status, o.notes, o.school_id, o.renews_school_id
        from public.orders o
       where not exists (select 1 from public.schools s where s.id in (o.school_id, o.renews_school_id) and s.is_demo)) x),
    'packs', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc), '[]') from (
      select p.id, p.created_at, p.school_id, p.pack, p.on_quote, p.status
        from public.student_packs p join public.schools s on s.id = p.school_id where not s.is_demo) x),
    'requests', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc), '[]') from (
      select r.id, r.created_at, r.school_id, r.kind, r.status, r.note
        from public.school_requests r join public.schools s on s.id = r.school_id where not s.is_demo) x),
    'schools', (select coalesce(jsonb_agg(to_jsonb(x) order by x.paid_until nulls last, x.id), '[]') from (
      select s.id, s.name, s.billing, s.paid_until, s.delete_after, s.student_limit,
             (select count(*) from public.students st where st.school_id = s.id) as students, -- as enforce_student_limit counts
             d.full_name as director_name, d.email, o.phone
        from public.schools s
        left join lateral (select m.full_name, m.email from public.school_members m
          where m.school_id = s.id and m.role = 'director' order by m.created_at limit 1) d on true
        left join lateral (select o.phone from public.orders o where o.school_id = s.id order by o.id desc limit 1) o on true
       where not s.is_demo) x));
end $$;

-- 'payé' only changes the status: open_school_on_payment (0033) opens or renews, as from the dashboard.
create function public.team_set_order_status(p_order_id bigint, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  perform private.require_team();
  select o.status into v_old from public.orders o where o.id = p_order_id for update;
  if not found then raise exception 'Commande introuvable.' using errcode = '22023'; end if;
  if v_old not in ('nouveau', 'contacté') then raise exception 'Cette commande est déjà « % ».', v_old using errcode = '22023'; end if;
  if p_status is null or p_status not in ('contacté', 'payé', 'annulé') then raise exception 'Statut inconnu.' using errcode = '22023'; end if;
  update public.orders set status = p_status where id = p_order_id;
  perform private.log_team('order_status', p_order_id, jsonb_build_object('from', v_old, 'to', p_status));
end $$;

create function public.team_set_order_notes(p_order_id bigint, p_notes text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_team();
  update public.orders set notes = nullif(trim(p_notes), '') where id = p_order_id;
  if not found then raise exception 'Commande introuvable.' using errcode = '22023'; end if;
  perform private.log_team('order_notes', p_order_id, '{}');
end $$;

create function public.team_set_pack_status(p_pack_id bigint, p_status text, p_students integer)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.student_packs;
begin
  perform private.require_team();
  select * into p from public.student_packs where id = p_pack_id for update;
  if not found then raise exception 'Pack introuvable.' using errcode = '22023'; end if;
  if p.status <> 'nouveau' then raise exception 'Ce pack est déjà « % ».', p.status using errcode = '22023'; end if;
  if p_status is null or p_status not in ('payé', 'annulé') then raise exception 'Statut inconnu.' using errcode = '22023'; end if;
  if p_status = 'payé' and p.pack is null and (p_students is null or p_students not between 1 and 100000) then
    raise exception 'Pack sur devis : indiquez le nombre d''étudiants convenu.' using errcode = '22023';
  end if;
  if (p_status = 'annulé' or p.pack is not null) and p_students is not null then
    raise exception 'Le nombre d''étudiants ne s''indique que pour un pack sur devis payé.' using errcode = '22023';
  end if;
  update public.student_packs set status = p_status where id = p.id; -- 500 and 1000: grow_student_limit adds them
  if p_status = 'payé' and p.pack is null then
    update public.schools set student_limit = student_limit + p_students where id = p.school_id; -- no limit stays no limit
  end if;
  perform private.log_team('pack_status', p_pack_id, jsonb_build_object('school_id', p.school_id, 'to', p_status, 'students', coalesce(p.pack, p_students)));
end $$;

-- 0027 turned "no limit" into 500 + the pack: buying one made the school smaller.
create or replace function private.grow_student_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.pack is not null then
    update public.schools set student_limit = student_limit + new.pack where id = new.school_id;
  end if;
  return null;
end $$;

create function public.team_set_request_status(p_request_id bigint, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.school_requests;
begin
  perform private.require_team();
  select * into r from public.school_requests where id = p_request_id for update;
  if not found then raise exception 'Demande introuvable.' using errcode = '22023'; end if;
  if r.status <> 'nouveau' then raise exception 'Cette demande est déjà « % ».', r.status using errcode = '22023'; end if;
  if p_status is null or p_status not in ('fait', 'annulé') then raise exception 'Statut inconnu.' using errcode = '22023'; end if;
  update public.school_requests set status = p_status where id = r.id; -- closing: handle_school_request sets the date
  perform private.log_team('request_status', p_request_id, jsonb_build_object('school_id', r.school_id, 'kind', r.kind, 'to', p_status));
end $$;

-- ---------------------------------------------------------------------------- Deletion: cancelled, or begun
alter table public.schools add column purging_at timestamptz;
comment on column public.schools.purging_at is 'Set by purge-schools just before it removes the school''s files. From then on the deletion cannot be cancelled.';

-- purge-schools calls this before touching a file: true once the school is still due, and now locked in.
create function public.begin_school_purge(p_school_id bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.schools set purging_at = coalesce(purging_at, now())
   where id = p_school_id and delete_after is not null and delete_after <= private.today();
  return found;
end $$;

-- 0046's purge_school failed for every school that had an enrolment: its courses went first, and an
-- enrolment holds on to its course. The enrolments now go before the school (their payments with them).
create or replace function public.purge_school(p_school_id bigint)
returns setof uuid language plpgsql security definer set search_path = '' as $$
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
  delete from public.enrollments where school_id = p_school_id;
  -- The school and all it holds, then the two tables that only name it (no foreign key). The
  -- activity log last: the deletions themselves are logged by its triggers on the way out.
  delete from public.schools where id = p_school_id;
  delete from public.invite_attempts where school_id = p_school_id;
  delete from public.activity_log where school_id = p_school_id;
  return query select u from unnest(v_users) u
    where not exists (select 1 from public.school_members m where m.user_id = u);
end $$;

create function private.cancel_deletion(p_school_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare v_purging timestamptz;
begin
  select s.purging_at into v_purging from public.schools s where s.id = p_school_id for update;
  if not found then raise exception 'École introuvable.' using errcode = '22023'; end if;
  if v_purging is not null then raise exception 'La suppression a déjà commencé : elle ne peut plus être annulée.' using errcode = '22023'; end if;
  update public.schools set delete_after = null, delete_requested_by = null where id = p_school_id;
end $$;
revoke all on function private.cancel_deletion(bigint) from public, anon, authenticated;

create or replace function public.cancel_school_deletion(p_school_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(p_school_id, '{director}') then
    raise exception 'Seul le directeur peut annuler la suppression.' using errcode = '42501';
  end if;
  perform private.cancel_deletion(p_school_id);
end $$;

create function public.team_cancel_deletion(p_school_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_team();
  perform private.cancel_deletion(p_school_id);
  perform private.log_team('cancel_deletion', p_school_id, '{}');
end $$;

-- approve_order's dates (0033): from the end of the subscription, or from today once it has passed.
create function public.team_extend_school(p_school_id bigint, p_billing text)
returns date language plpgsql security definer set search_path = '' as $$
declare v_old date; v_new date;
begin
  perform private.require_team();
  if p_billing is null or p_billing not in ('monthly', 'semester', 'yearly') then raise exception 'Formule inconnue.' using errcode = '22023'; end if;
  select s.paid_until into v_old from public.schools s where s.id = p_school_id and not s.is_demo for update;
  if not found then raise exception 'École introuvable.' using errcode = '22023'; end if;
  update public.schools set billing = p_billing,
    paid_until = greatest(coalesce(paid_until, private.today()), private.today())
      + case p_billing when 'yearly' then interval '1 year' when 'semester' then interval '6 months' else interval '1 month' end
   where id = p_school_id returning paid_until into v_new;
  perform private.log_team('extend_school', p_school_id, jsonb_build_object('billing', p_billing, 'from', v_old, 'to', v_new));
  return v_new;
end $$;

revoke execute on function public.is_classtra_team(), public.team_overview(), public.team_set_order_status(bigint, text),
  public.team_set_order_notes(bigint, text), public.team_set_pack_status(bigint, text, integer), public.team_set_request_status(bigint, text),
  public.team_cancel_deletion(bigint), public.team_extend_school(bigint, text) from public, anon;
grant execute on function public.is_classtra_team(), public.team_overview(), public.team_set_order_status(bigint, text),
  public.team_set_order_notes(bigint, text), public.team_set_pack_status(bigint, text, integer), public.team_set_request_status(bigint, text),
  public.team_cancel_deletion(bigint), public.team_extend_school(bigint, text) to authenticated;

-- RI-02: what the purge calls, granted by name rather than by a project default.
revoke execute on function public.begin_school_purge(bigint) from public, anon, authenticated;
grant execute on function public.begin_school_purge(bigint), public.due_school_deletions(), public.school_files(bigint),
  public.school_teacher_files(bigint), public.purge_school(bigint) to service_role;
