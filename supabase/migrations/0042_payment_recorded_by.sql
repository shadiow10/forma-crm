-- Who recorded a payment, and exactly when: shown on the receipt and in the payment history.
-- paid_on stays the date the money was received (it may be typed for an earlier day); created_at
-- is the moment it was recorded. Both stamps are set here, from the signed-in member, never from
-- what the browser sends, and cannot be changed afterwards. The name and role are kept as they were
-- that day, so they still read right after the member leaves or changes role.

alter table payments
  add column recorded_by uuid,
  add column recorded_by_name text,
  add column recorded_by_role text check (recorded_by_role in ('director', 'secretaire', 'teacher'));

create function private.stamp_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if; -- the platform (seed, SQL editor) sets its own
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.recorded_by := auth.uid();
    select coalesce(nullif(trim(m.full_name), ''), m.email), m.role into new.recorded_by_name, new.recorded_by_role
      from public.school_members m where m.school_id = new.school_id and m.user_id = auth.uid();
  elsif (new.created_at, new.recorded_by, new.recorded_by_name, new.recorded_by_role)
        is distinct from (old.created_at, old.recorded_by, old.recorded_by_name, old.recorded_by_role) then
    raise exception 'L''auteur et l''heure d''un paiement ne se modifient pas.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger stamp_payment before insert or update on payments
  for each row execute function private.stamp_payment();

-- Payments recorded before today: their author is in the activity log (0004), which kept every
-- payment column and the actor's name at the time.
update payments p set recorded_by = a.actor, recorded_by_name = a.actor_name,
       recorded_by_role = (select m.role from school_members m where m.school_id = p.school_id and m.user_id = a.actor)
  from activity_log a
 where a.table_name = 'payments' and a.action = 'INSERT' and a.actor is not null
   and (a.new_row ->> 'id')::bigint = p.id and p.recorded_by is null;
