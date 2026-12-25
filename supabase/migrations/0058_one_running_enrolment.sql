-- One running enrolment per student and course (audit LO-05, task 9): CL020 when enrolling, reopening,
-- or moving an enrolment to another course or student.
--
-- A trigger rather than a unique index: duplicates already saved stay as they are, for each school to
-- settle (supabase/duplicates.sql lists them), and nothing is deleted here. They still take payments
-- and edits; closing one of the two is all it needs.
create function private.guard_one_enrollment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status not in ('Inscrit', 'En cours') or not private.has_role(new.school_id, '{director,secretaire}') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('Inscrit', 'En cours')
     and (new.student_id, new.course_id) = (old.student_id, old.course_id) then return new; end if;
  -- Two desks enrolling the same student at once: the second waits, then sees the first.
  perform 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id for no key update;
  if exists (select 1 from public.enrollments e where e.school_id = new.school_id and e.student_id = new.student_id
             and e.course_id = new.course_id and e.id <> new.id and e.status in ('Inscrit', 'En cours')) then
    raise exception 'Cet étudiant suit déjà cette formation.' using errcode = 'CL020';
  end if;
  return new;
end $$;
create trigger guard_one_enrollment before insert or update on public.enrollments
  for each row execute function private.guard_one_enrollment();
