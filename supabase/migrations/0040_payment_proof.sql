-- A transfer or a cheque is recorded with its proof: a scan or photo of the cheque or the transfer
-- slip, uploaded to the school's private student-documents bucket (0003) under
-- <school>/<student>/proof-<…>, so the bucket's rules apply unchanged: office only, PDF/JPEG/PNG up
-- to 5 MB, simple names (0037), read-only when frozen, wiped with the school (0034).
-- Cash needs none. Payments recorded before this migration keep no proof.
-- The platform (service role, SQL editor, seed: no auth.uid()) is not restricted, as in 0005.

alter table payments add column proof_path text;

create function private.guard_payment_proof()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_student bigint;
begin
  if auth.uid() is null then return new; end if;
  if new.proof_path is null then
    if new.method in ('Virement', 'Chèque') then
      raise exception 'Un virement ou un chèque doit être accompagné de sa preuve de paiement.' using errcode = 'CL007';
    end if;
    return new;
  end if;
  -- The proof must be a file already uploaded for this payment's student, in this school.
  select e.student_id into v_student from public.enrollments e where e.id = new.enrollment_id and e.school_id = new.school_id;
  if v_student is null
     or new.proof_path !~ ('^' || new.school_id || '/' || v_student || '/proof-[A-Za-z0-9._-]+$')
     or not exists (select 1 from storage.objects o where o.bucket_id = 'student-documents' and o.name = new.proof_path) then
    raise exception 'Preuve de paiement introuvable : téléversez-la à nouveau.' using errcode = 'CL007';
  end if;
  return new;
end $$;
create trigger guard_payment_proof before insert on payments
  for each row execute function private.guard_payment_proof();
-- The proof is set when the payment is recorded; it is not swapped afterwards (no update grant).

-- ---------------------------------------------------------------------------
-- The enrollment's first payment carries its proof too. Same function as 0019, one more argument.
-- ---------------------------------------------------------------------------
drop function public.create_enrollment(bigint, bigint, bigint, bigint, date, integer, text, integer, text, integer);
create function public.create_enrollment(
  p_school_id bigint, p_student_id bigint, p_course_id bigint, p_group_id bigint,
  p_enrolled_on date, p_total integer, p_notes text, p_first_payment integer, p_method text,
  p_monthly_fee integer default null, p_proof_path text default null
) returns bigint language plpgsql security invoker set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.enrollments (school_id, student_id, course_id, group_id, enrolled_on, status, total, notes, monthly_fee)
  values (p_school_id, p_student_id, p_course_id, p_group_id, coalesce(p_enrolled_on, current_date), 'Inscrit',
          case when p_monthly_fee is null then p_total else 0 end, nullif(trim(p_notes), ''), p_monthly_fee)
  returning id into v_id;
  if p_group_id is not null then
    insert into public.group_students (school_id, group_id, student_id) values (p_school_id, p_group_id, p_student_id)
    on conflict do nothing;
  end if;
  if coalesce(p_first_payment, 0) > 0 then
    insert into public.payments (school_id, enrollment_id, amount, paid_on, method, month_no, proof_path)
    values (p_school_id, v_id, p_first_payment, coalesce(p_enrolled_on, current_date), p_method,
            case when p_monthly_fee is not null then 1 end, p_proof_path);
  end if;
  return v_id;
end;
$$;
revoke execute on function public.create_enrollment(bigint, bigint, bigint, bigint, date, integer, text, integer, text, integer, text) from public, anon;
grant execute on function public.create_enrollment(bigint, bigint, bigint, bigint, date, integer, text, integer, text, integer, text) to authenticated;
