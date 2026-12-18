-- (Written as 0036 on redesign-yanis; renumbered 0048 to come after 0036–0047.)
-- It replaces 0043's rule that a payment changes only through correct_payment() with a reason:
-- the director edits it directly and the trigger below keeps the earlier values. The
-- payment_corrections already written stay readable. Student notes can be edited and deleted
-- again by the office (0044 had made them append-only).
--
-- A payment never disappears. It stays in the history as Done ('ok'), Edited or Deleted:
-- the money a school says it received is a record, so a mistake is corrected, not erased.
--
-- * status: 'ok' when recorded, 'edited' once its amount, date, method, month or enrolment
--   changes, 'deleted' when the director removes it. A deleted payment no longer counts in any
--   balance, and it can no longer change.
-- * history: one entry per change, written by the trigger only (the app cannot write it):
--   {"action": "edited", "at", "by", "amount", "paid_on", "method"} with the values BEFORE the edit,
--   {"action": "deleted", "at", "by"}.
-- * Nobody deletes a payment row from the app any more (revoke delete); "delete" is
--   `update payments set status = 'deleted'`. Who may still do it is unchanged: the director
--   ("director manages payments", 0002), never a frozen school (0016).
-- * An enrolment that has payments cannot be deleted either, or its payments would go with it.
--   Deleting the whole student (personal-data erasure) and the 30-day purge of a closed school
--   still remove everything.
alter table payments
  add column status text not null default 'ok' check (status in ('ok', 'edited', 'deleted')),
  add column changed_at timestamptz,
  add column history jsonb not null default '[]'::jsonb;
grant update (status) on payments to authenticated;
revoke delete on payments from anon, authenticated;

create function private.payment_history()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status = 'deleted' then
    raise exception 'Ce paiement est supprimé : il reste dans l''historique et ne peut plus changer.' using errcode = '42501';
  end if;
  new.history := old.history;
  new.changed_at := old.changed_at;
  if new.status = 'deleted' then
    -- Deleting changes nothing else: the row keeps what was paid, for the history.
    new.amount := old.amount; new.paid_on := old.paid_on; new.method := old.method;
    new.month_no := old.month_no; new.enrollment_id := old.enrollment_id;
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'deleted', 'at', now(), 'by', auth.uid());
  elsif (new.amount, new.paid_on, new.method, new.month_no, new.enrollment_id)
        is distinct from (old.amount, old.paid_on, old.method, old.month_no, old.enrollment_id) then
    new.status := 'edited';
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'edited', 'at', now(), 'by', auth.uid(),
      'amount', old.amount, 'paid_on', old.paid_on, 'method', old.method);
  else
    new.status := old.status;  -- the status only moves through the two branches above
  end if;
  return new;
end $$;
create trigger payment_history before update on payments
  for each row execute function private.payment_history();

-- pg_trigger_depth() = 1: the enrolment itself is being deleted. Deeper: a cascade from the
-- student or the school, which must still go through.
create function private.keep_paid_enrollment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if pg_trigger_depth() = 1 and auth.uid() is not null
     and exists (select 1 from public.payments p where p.enrollment_id = old.id) then
    raise exception 'Cette inscription a des paiements : passez-la en « Abandonné » au lieu de la supprimer.' using errcode = '42501';
  end if;
  return old;
end $$;
create trigger keep_paid_enrollment before delete on enrollments
  for each row execute function private.keep_paid_enrollment();

-- Balances count only the payments that are not deleted. Same columns, same order as 0025.
create or replace view public.enrollment_balances with (security_invoker = true) as
select
  e.id as enrollment_id,
  e.school_id,
  e.student_id,
  e.course_id,
  b.total,
  coalesce(p.paid, 0)::integer as paid,
  greatest(b.total - coalesce(p.paid, 0), 0)::integer as balance,
  case when coalesce(p.paid, 0) >= b.total then 'Payé' else 'Partiel' end as payment_status,
  b.months_due
from public.enrollments e
join public.schools s on s.id = e.school_id
join public.courses c on c.id = e.course_id
cross join lateral (
  select m.months_due, coalesce(e.monthly_fee * m.months_due, e.total)::integer as total
  from (select case when e.monthly_fee is not null
                    then private.months_due(e.group_id, e.student_id, e.ends_on, coalesce(c.sessions_per_month, s.sessions_per_month)) end as months_due) m
) b
left join lateral (select sum(pay.amount) as paid from public.payments pay where pay.enrollment_id = e.id and pay.status <> 'deleted') p on true;

-- 0043's guard sent every change through correct_payment(); the history above now keeps them.
drop trigger guard_payment_change on payments;
drop function private.guard_payment_change();

-- Notes: the office adds, edits and deletes them (0044 had removed edit and delete).
create policy "office edits notes" on student_notes for update to authenticated
  using (private.has_role(school_id, '{director,secretaire}')) with check (private.has_role(school_id, '{director,secretaire}'));
create policy "office deletes notes" on student_notes for delete to authenticated
  using (private.has_role(school_id, '{director,secretaire}'));
