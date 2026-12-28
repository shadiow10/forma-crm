-- Payments: one limit for every payment, months ahead, refunds (audit ME-02, LO-07, LO-14, LO-15; tasks 2, 12).
--
--   * 0053 checked edits only. Now a new payment is checked too, with the enrolment locked: two desks
--     cannot both take the same debt. The limit is the screen's (paymentCap in lib/finance.ts).
--   * months_ahead says how many months ahead the payer chose; month_no to month_to, the months a
--     payment settles, are filled here.
--   * A refund is its own line, with a negative amount, linked by refund_of. The payment it gives back
--     does not change, and can no longer be deleted, moved, or lowered below what was given back.
--   * A payment is dated today or before. Its history keeps the old enrolment and month.

alter table public.payments
  add column months_ahead integer not null default 0 check (months_ahead between 0 and 120),
  add column month_to integer check (month_to > 0),
  add column refund_of bigint references public.payments (id) on delete cascade,
  add column refund_reason text check (char_length(refund_reason) <= 300);
create index on public.payments (refund_of) where refund_of is not null;
grant update (months_ahead) on public.payments to authenticated;

alter table public.payments drop constraint payments_amount_check;
alter table public.payments add constraint payments_amount_check check (case when refund_of is null then amount > 0 else amount < 0 end);
alter table public.payments drop constraint payments_status_check;
alter table public.payments add constraint payments_status_check check (status in ('ok', 'edited', 'deleted', 'refund') and (status <> 'refund' or refund_of is not null));

-- ---------------------------------------------------------------------------- The limit
-- The most a payment may be: what is left to pay, plus the months ahead chosen, for a running monthly
-- enrolment. A month already begun ahead only needs its rest. p_payment_id: the payment being edited,
-- left out of what is paid. Null for someone who is not the office: row security refuses them next.
create function private.payment_room(p_school_id bigint, p_enrollment_id bigint, p_payment_id bigint, p_ahead integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare e public.enrollments; v_owed integer; v_paid integer; v_room integer;
begin
  if not private.has_role(p_school_id, '{director,secretaire}') then return null; end if;
  select * into e from public.enrollments where id = p_enrollment_id and school_id = p_school_id for no key update;
  if not found then return null; end if;
  select b.total into v_owed from public.enrollment_balances b where b.enrollment_id = e.id;
  select coalesce(sum(p.amount), 0) into v_paid from public.payments p
   where p.enrollment_id = e.id and p.status <> 'deleted' and p.id is distinct from p_payment_id;
  v_room := greatest(0, v_owed - v_paid);
  if e.monthly_fee > 0 and e.status in ('Inscrit', 'En cours') and p_ahead > 0 then
    v_room := v_room + p_ahead * e.monthly_fee - greatest(0, v_paid - v_owed) % e.monthly_fee;
  end if;
  return v_room;
end $$;

-- The month in which the p_amount-th dinar paid falls. Past the months recorded, at today's price.
create function private.month_of_amount(p_enrollment_id bigint, p_amount bigint)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select min(x.month_no) from (select m.month_no, sum(m.amount) over (order by m.month_no) upto
       from public.enrollment_months m where m.enrollment_id = e.id) x where x.upto >= p_amount),
    (select count(*) + ceil((p_amount - sum(m.amount))::numeric / nullif(e.monthly_fee, 0))
       from public.enrollment_months m where m.enrollment_id = e.id))::integer
  from public.enrollments e where e.id = p_enrollment_id and e.monthly_fee is not null;
$$;

create function private.check_new_payment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_room integer; v_paid bigint;
begin
  if new.refund_of is not null then
    -- refund_payment is the only way in; the platform (backup, SQL editor) is not held to it.
    if auth.uid() is not null and coalesce(current_setting('private.refunding', true), '') <> 'on' then
      raise exception 'Un remboursement passe par « Rembourser ».' using errcode = '42501';
    end if;
    return new;
  end if;
  if auth.uid() is not null then
    new.status := 'ok'; new.history := '[]'; new.changed_at := null; new.change_reason := null; new.refund_reason := null;
    v_room := private.payment_room(new.school_id, new.enrollment_id, null, new.months_ahead);
    if new.amount > v_room then
      raise exception 'Ce montant dépasse ce que doit l''inscription (% au plus).', v_room using errcode = 'CL010';
    end if;
  end if;
  select coalesce(sum(p.amount), 0) into v_paid from public.payments p where p.enrollment_id = new.enrollment_id and p.status <> 'deleted';
  new.month_no := private.month_of_amount(new.enrollment_id, greatest(v_paid, 0) + 1);
  new.month_to := private.month_of_amount(new.enrollment_id, greatest(v_paid, 0) + new.amount);
  return new;
end $$;
create trigger check_new_payment before insert on public.payments
  for each row execute function private.check_new_payment();

-- 0040's rule is for money coming in.
drop trigger guard_payment_proof on public.payments;
create trigger guard_payment_proof before insert on public.payments
  for each row when (new.refund_of is null) execute function private.guard_payment_proof();

-- ---------------------------------------------------------------------------- Edits and deletions (0053)
create or replace function private.payment_history()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_reason text := nullif(trim(new.change_reason), ''); v_room integer; v_refunded integer; v_paid bigint;
begin
  new.change_reason := null;  -- never stored on the row: each change brings its own
  if old.status = 'deleted' then
    raise exception 'Ce paiement est supprimé : il reste dans l''historique et ne peut plus changer.' using errcode = '42501';
  end if;
  new.history := old.history;
  new.changed_at := old.changed_at;
  new.month_to := old.month_to;
  select coalesce(-sum(r.amount), 0) into v_refunded from public.payments r where r.refund_of = old.id and r.status <> 'deleted';
  if new.status = 'deleted' then
    if v_refunded > 0 then
      raise exception 'Ce paiement a un remboursement : supprimez d''abord le remboursement.' using errcode = 'CL019';
    end if;
    if auth.uid() is not null and char_length(coalesce(v_reason, '')) < 5 then
      raise exception 'Donnez la raison de la suppression (5 caractères au moins).' using errcode = 'CL017';
    end if;
    -- Deleting changes nothing else: the row keeps what was paid, for the history.
    new.amount := old.amount; new.paid_on := old.paid_on; new.method := old.method;
    new.month_no := old.month_no; new.enrollment_id := old.enrollment_id; new.months_ahead := old.months_ahead;
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'deleted', 'at', now(), 'by', auth.uid(), 'reason', v_reason);
  elsif (new.amount, new.paid_on, new.method, new.month_no, new.enrollment_id, new.months_ahead)
        is distinct from (old.amount, old.paid_on, old.method, old.month_no, old.enrollment_id, old.months_ahead) then
    if old.refund_of is not null then
      raise exception 'Un remboursement ne se modifie pas : supprimez-le et refaites-le.' using errcode = '42501';
    end if;
    if new.amount < v_refunded or (v_refunded > 0 and new.enrollment_id <> old.enrollment_id) then
      raise exception 'Ce paiement a un remboursement de % : il ne peut pas être déplacé ni descendre en dessous.', v_refunded using errcode = 'CL019';
    end if;
    if auth.uid() is not null and char_length(coalesce(v_reason, '')) < 5 then
      raise exception 'Donnez la raison de la modification (5 caractères au moins).' using errcode = 'CL017';
    end if;
    if auth.uid() is not null and (new.amount > old.amount or new.enrollment_id <> old.enrollment_id) then
      v_room := private.payment_room(new.school_id, new.enrollment_id, old.id, new.months_ahead);
      if new.amount > v_room then
        raise exception 'Ce montant dépasse ce que doit l''inscription (% au plus).', v_room using errcode = 'CL010';
      end if;
    end if;
    if (new.amount, new.enrollment_id) is distinct from (old.amount, old.enrollment_id) then
      -- Moved: after what the other enrolment already received. Edited in place: after the payments before it.
      select coalesce(sum(p.amount), 0) into v_paid from public.payments p
       where p.enrollment_id = new.enrollment_id and p.status <> 'deleted' and p.id <> old.id
         and (new.enrollment_id <> old.enrollment_id or p.id < old.id);
      new.month_no := private.month_of_amount(new.enrollment_id, greatest(v_paid, 0) + 1);
      new.month_to := private.month_of_amount(new.enrollment_id, greatest(v_paid, 0) + new.amount);
    end if;
    new.status := 'edited';
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'edited', 'at', now(), 'by', auth.uid(),
      'amount', old.amount, 'paid_on', old.paid_on, 'method', old.method, 'reason', v_reason,
      'enrollment_id', old.enrollment_id, 'month_no', old.month_no, 'month_to', old.month_to);
  else
    new.status := old.status;  -- the status only moves through the two branches above
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------- Refunds
create function public.refund_payment(p_payment_id bigint, p_amount integer, p_reason text, p_method text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare p public.payments; v_left integer; v_id bigint;
begin
  select * into p from public.payments where id = p_payment_id for update;
  if not found or not private.has_role(p.school_id, '{director}') then
    raise exception 'Seul le directeur rembourse un paiement.' using errcode = '42501';
  end if;
  if private.is_frozen(p.school_id) then raise exception 'École en lecture seule.' using errcode = '42501'; end if;
  if p.status = 'deleted' or p.refund_of is not null then
    raise exception 'Ce paiement ne peut pas être remboursé.' using errcode = '42501';
  end if;
  if char_length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Donnez la raison du remboursement (5 caractères au moins).' using errcode = 'CL017';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Montant invalide.' using errcode = '23514'; end if;
  perform 1 from public.enrollments e where e.id = p.enrollment_id for no key update; -- not while a payment is being checked
  select p.amount + coalesce(sum(r.amount), 0) into v_left from public.payments r where r.refund_of = p.id and r.status <> 'deleted';
  if p_amount > v_left then
    raise exception 'Il reste % à rembourser au plus sur ce paiement.', v_left using errcode = 'CL018';
  end if;
  perform set_config('private.refunding', 'on', true);
  insert into public.payments (school_id, enrollment_id, amount, paid_on, method, status, refund_of, refund_reason)
  values (p.school_id, p.enrollment_id, -p_amount, private.today(), p_method, 'refund', p.id, trim(p_reason))
  returning id into v_id;
  perform set_config('private.refunding', 'off', true);
  return v_id;
end $$;
revoke execute on function public.refund_payment(bigint, integer, text, text) from public, anon;
grant execute on function public.refund_payment(bigint, integer, text, text) to authenticated;
revoke all on function private.payment_room(bigint, bigint, bigint, integer), private.month_of_amount(bigint, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------- Dates (0055)
create or replace function private.check_dates()
returns trigger language plpgsql set search_path = '' as $$
declare v_col text; v_new date; v_old date; v_min date; v_max date;
begin
  foreach v_col in array tg_argv loop
    v_new := (to_jsonb(new) ->> v_col)::date;
    v_old := case when tg_op = 'UPDATE' then (to_jsonb(old) ->> v_col)::date end;
    continue when v_new is null or (tg_op = 'UPDATE' and v_new is not distinct from v_old);
    v_min := case when v_col = 'dob' then date '1900-01-01' else date '2000-01-01' end;
    v_max := case when v_col in ('dob', 'paid_on') then private.today() else date '2100-12-31' end; -- money is received by today
    if v_new < v_min or v_new > v_max then
      raise exception 'Date impossible (%) : elle doit être entre le % et le %.', to_char(v_new, 'DD/MM/YYYY'),
        to_char(v_min, 'DD/MM/YYYY'), to_char(v_max, 'DD/MM/YYYY') using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;

-- 0049's create_enrollment: an enrolment that starts later is still paid for today.
create or replace function public.create_enrollment(p_school_id bigint, p_student_id bigint, p_course_id bigint, p_group_id bigint,
  p_enrolled_on date, p_total integer, p_notes text, p_first_payment integer, p_method text, p_monthly_fee integer default null,
  p_proof_path text default null, p_discount_id bigint default null)
returns bigint language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.enrollments (school_id, student_id, course_id, group_id, enrolled_on, status, total, notes, monthly_fee, discount_id)
  values (p_school_id, p_student_id, p_course_id, p_group_id, coalesce(p_enrolled_on, private.today()), 'Inscrit',
          case when p_monthly_fee is null then p_total else 0 end, nullif(trim(p_notes), ''), p_monthly_fee, p_discount_id)
  returning id into v_id;
  if p_group_id is not null then
    insert into public.group_students (school_id, group_id, student_id) values (p_school_id, p_group_id, p_student_id)
    on conflict do nothing;
  end if;
  if coalesce(p_first_payment, 0) > 0 then
    insert into public.payments (school_id, enrollment_id, amount, paid_on, method, proof_path)
    values (p_school_id, v_id, p_first_payment, least(coalesce(p_enrolled_on, private.today()), private.today()), p_method, p_proof_path);
  end if;
  return v_id;
end $$;
