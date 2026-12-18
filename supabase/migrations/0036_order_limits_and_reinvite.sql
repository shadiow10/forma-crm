-- Two fixes from the December security check.
--
-- 1. One cap of twenty orders an hour, shared by everyone and by the free trial (0015, 0033), let
--    a stranger lock the whole platform: twenty fake orders an hour from made-up addresses and no
--    real school could order or start a trial. Now each path has its own bound:
--      * per visitor: five orders an hour from one connection (Cloudflare's address for the caller,
--        stored only as a hash). Algerian mobile networks share addresses, hence five, not one;
--      * per account: ten a day for a signed-in caller;
--      * per address: five a day, as before;
--      * a platform ceiling only against floods, three hundred an hour;
--      * free trials no longer count with orders: they need a confirmed email and get their own
--        ceiling, thirty an hour.
-- 2. Re-inviting attached any login that had no school (someone who had just signed up, or was
--    waiting for their order) to whichever school invited it, without asking. Now only a login
--    that used to belong to that same school comes back (former_member_id); invite-user uses it.

-- ---------------------------------------------------------------------------- 1. Order limits
alter table orders add column ip_hash text;
create index orders_ip_hash_idx on orders (ip_hash, created_at) where ip_hash is not null;

-- The caller's address as Cloudflare saw it (a header the visitor cannot set), hashed. Null outside
-- the API (SQL editor, tests): the per-visitor bound then simply does not apply.
create function private.client_ip_hash()
returns text language sql stable set search_path = '' as $$
  select md5(nullif(trim(coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json ->> 'cf-connecting-ip'), ''));
$$;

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
  if (select count(*) from public.orders o
      where o.billing <> 'trial' and o.created_at > now() - interval '1 hour') >= 300 then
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

-- 0033's start_trial, with its own ceiling instead of the orders' one.
create or replace function public.start_trial(p_school_name text, p_school_type text, p_wilaya text, p_director_name text, p_phone text)
returns bigint language plpgsql security definer set search_path = '' as $$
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
  values (trim(p_school_name), private.school_slug(trim(p_school_name)), 'DA', 'trial', current_date + 14,
          case when p_school_type ilike '%soutien%' then 'soutien' else 'formation' end, 500, v_phone)
  returning id into new_school;

  insert into public.school_members (school_id, user_id, role, full_name, email)
  values (new_school, uid, 'director', trim(p_director_name), v_email);

  update public.orders set school_id = new_school where id = new_order;
  return new_school;
exception when unique_violation then
  -- Two requests at once with the same email or phone: the second one lands here.
  raise exception 'Un essai gratuit a déjà été utilisé avec cet email ou ce téléphone.' using errcode = 'CL003';
end $$;

-- The purge (0034) wipes an order's personal details; the connection hash goes with them.
create or replace function private.forget_order_ip()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.email like 'supprime-%@classtra.invalid' then new.ip_hash := null; end if;
  return new;
end $$;
create trigger forget_order_ip before update of email on orders
  for each row execute function private.forget_order_ip();

-- ---------------------------------------------------------------------------- 2. Re-inviting
-- A login with no school that this school removed itself: the activity log (0004, 0012) keeps the
-- user_id of every membership deleted. Anyone else with no school (a new sign-up, a client waiting
-- for their order) is not this school's to take. Service role only, like orphan_user_id.
create function public.former_member_id(p_school_id bigint, p_email text)
returns uuid language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
  where lower(u.email) = lower(trim(p_email))
    and not exists (select 1 from public.school_members m where m.user_id = u.id)
    and exists (select 1 from public.activity_log l
                where l.school_id = p_school_id and l.table_name = 'school_members' and l.action = 'DELETE'
                  and l.old_row ->> 'user_id' = u.id::text);
$$;
revoke execute on function public.former_member_id(bigint, text) from public, anon, authenticated;
grant execute on function public.former_member_id(bigint, text) to service_role;
