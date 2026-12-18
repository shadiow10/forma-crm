-- Three rules added back on top of 0048 and 0049, at the school owner's request.
--
-- 1. A payment is edited or deleted only with a reason. The app sends it in payments.change_reason
--    with the change; the trigger below copies it into the payment's history and empties the column,
--    so every later change needs its own reason. Missing or shorter than 5 characters: CL017.
-- 2. An edit can't take a payment above what its enrolment owes (as 0043 did): CL010. For a monthly
--    enrolment, one month ahead is allowed, like a new payment.
-- 3. The director may enrol at a price of their own, with no discount picked. Everyone else still
--    gets the course price, or the price a discount from Settings gives (0049).
-- 0043's correct_payment() goes: the app edits a payment directly now, with its reason (1.).
-- The corrections already written stay readable in payment_corrections.
-- The platform (no signed-in user: seed, support scripts) is not restricted, as before.

alter table payments add column change_reason text
  check (change_reason is null or char_length(change_reason) <= 300);
grant update (change_reason) on payments to authenticated;

drop function public.correct_payment(bigint, integer, date, text, text);

create or replace function private.payment_history()
returns trigger language plpgsql set search_path = '' as $$
declare v_reason text := nullif(trim(new.change_reason), ''); b public.enrollment_balances; e public.enrollments; v_cap integer; v_others integer;
begin
  new.change_reason := null;  -- never stored on the row: each change brings its own
  if old.status = 'deleted' then
    raise exception 'Ce paiement est supprimé : il reste dans l''historique et ne peut plus changer.' using errcode = '42501';
  end if;
  new.history := old.history;
  new.changed_at := old.changed_at;
  if new.status = 'deleted' then
    if auth.uid() is not null and char_length(coalesce(v_reason, '')) < 5 then
      raise exception 'Donnez la raison de la suppression (5 caractères au moins).' using errcode = 'CL017';
    end if;
    -- Deleting changes nothing else: the row keeps what was paid, for the history.
    new.amount := old.amount; new.paid_on := old.paid_on; new.method := old.method;
    new.month_no := old.month_no; new.enrollment_id := old.enrollment_id;
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'deleted', 'at', now(), 'by', auth.uid(), 'reason', v_reason);
  elsif (new.amount, new.paid_on, new.method, new.month_no, new.enrollment_id)
        is distinct from (old.amount, old.paid_on, old.method, old.month_no, old.enrollment_id) then
    if auth.uid() is not null and char_length(coalesce(v_reason, '')) < 5 then
      raise exception 'Donnez la raison de la modification (5 caractères au moins).' using errcode = 'CL017';
    end if;
    if auth.uid() is not null and (new.amount > old.amount or new.enrollment_id <> old.enrollment_id) then
      select * into b from public.enrollment_balances where enrollment_id = new.enrollment_id;
      select * into e from public.enrollments where id = new.enrollment_id;
      v_cap := b.total + case when e.monthly_fee is not null and e.status in ('Inscrit', 'En cours') then e.monthly_fee else 0 end;
      v_others := b.paid - case when new.enrollment_id = old.enrollment_id then old.amount else 0 end;
      if v_others + new.amount > v_cap then
        raise exception 'Ce montant dépasse ce que doit l''inscription (% au plus).', greatest(v_cap - v_others, 0) using errcode = 'CL010';
      end if;
    end if;
    new.status := 'edited';
    new.changed_at := now();
    new.history := old.history || jsonb_build_object('action', 'edited', 'at', now(), 'by', auth.uid(),
      'amount', old.amount, 'paid_on', old.paid_on, 'method', old.method, 'reason', v_reason);
  else
    new.status := old.status;  -- the status only moves through the two branches above
  end if;
  return new;
end $$;

-- 0049's guard, plus: the director may set any price when no discount is picked.
create or replace function private.guard_enrollment_price()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_price integer; d public.discounts;
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'UPDATE' and new.discount_id is not distinct from old.discount_id
     and new.total is not distinct from old.total and new.monthly_fee is not distinct from old.monthly_fee
     and new.course_id = old.course_id then
    return new;
  end if;
  if new.discount_id is null and private.has_role(new.school_id, '{director}') then
    return new;  -- a price of the director's own (the price checks of 0038/0047 still apply)
  end if;
  select c.price into v_price from public.courses c where c.school_id = new.school_id and c.id = new.course_id;
  if new.discount_id is not null then
    select * into d from public.discounts x where x.school_id = new.school_id and x.id = new.discount_id;
    -- A hidden discount stays on the enrolments that already have it, but is not picked again.
    if not found or (not d.active and (tg_op = 'INSERT' or new.discount_id is distinct from old.discount_id)) then
      raise exception 'Cette réduction n''est plus proposée.' using errcode = '42501';
    end if;
  end if;
  if new.discount_id is not null then v_price := private.discounted(v_price, d.percent, d.amount); end if;
  if coalesce(new.monthly_fee, new.total) <> v_price then
    raise exception 'Le prix est celui de la formation, moins une réduction des Paramètres.' using errcode = '42501';
  end if;
  return new;
end $$;
