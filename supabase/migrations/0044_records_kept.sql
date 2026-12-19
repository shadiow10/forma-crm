-- Records are kept, and their changes traced (a CRUD and ISO 9001 review, 7.5 and 8.5.2):
--   1. A group with attendance is never deleted (it is cancelled): its registers decide what monthly
--      pupils owe and what teachers are paid. Only the director deletes a group.
--   2. A student with payments is archived, not deleted: payments and receipts stay.
--   3. Only the director deletes a student's document; the office cannot remove a file still in use.
--   4. Notes are append-only.
--   5. The activity log covers prices, pay, groups, attendance, discounts, rooms, documents and notes.
-- The platform (no auth.uid(): seed, school deletion job) is not restricted.

-- ---------------------------------------------------------------------------- 1. Groups
drop policy "office manages groups" on groups;
create policy "office reads groups" on groups for select to authenticated using (private.has_role(school_id, '{director,secretaire}'));
create policy "office adds groups" on groups for insert to authenticated with check (private.has_role(school_id, '{director,secretaire}'));
create policy "office edits groups" on groups for update to authenticated
  using (private.has_role(school_id, '{director,secretaire}')) with check (private.has_role(school_id, '{director,secretaire}'));
create policy "director deletes groups" on groups for delete to authenticated using (private.has_role(school_id, '{director}'));

create function private.guard_group_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and exists (select 1 from public.attendance a where a.group_id = old.id) then
    raise exception 'Ce groupe a des présences : annulez-le au lieu de le supprimer.' using errcode = 'CL011';
  end if;
  return old;
end $$;
create trigger guard_group_delete before delete on groups
  for each row execute function private.guard_group_delete();

-- ---------------------------------------------------------------------------- 2. Students
alter table students add column archived_at timestamptz, add column archived_by_name text;

create function private.guard_student_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and exists (
    select 1 from public.payments p join public.enrollments e on e.id = p.enrollment_id where e.student_id = old.id) then
    raise exception 'Cet étudiant a des paiements : archivez-le au lieu de le supprimer.' using errcode = 'CL012';
  end if;
  return old;
end $$;
create trigger guard_student_delete before delete on students
  for each row execute function private.guard_student_delete();

-- Archiving is the director's, through archive_student only.
create function private.guard_student_archive()
returns trigger language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and (new.archived_at, new.archived_by_name) is distinct from (old.archived_at, old.archived_by_name)
     and current_setting('private.archiving', true) is distinct from 'on' then
    raise exception 'Un étudiant s''archive avec « Archiver ».' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard_student_archive before update on students
  for each row execute function private.guard_student_archive();

-- Archive: the student leaves. Running enrollments are dropped (a monthly one stops being billed,
-- 0019) and the student leaves their groups; payments, attendance and documents stay. Restore
-- brings the record back; enrollments stay as they are and are reopened by hand if needed.
create function public.archive_student(p_student_id bigint, p_archive boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.students; v_name text;
begin
  select * into s from public.students where id = p_student_id for update;
  if not found or not private.has_role(s.school_id, '{director}') then
    raise exception 'Seul le directeur archive un étudiant.' using errcode = '42501';
  end if;
  if private.is_frozen(s.school_id) then raise exception 'École en lecture seule.' using errcode = '42501'; end if;
  select coalesce(nullif(trim(m.full_name), ''), m.email) into v_name from public.school_members m where m.school_id = s.school_id and m.user_id = auth.uid();
  perform set_config('private.archiving', 'on', true);
  if p_archive then
    update public.enrollments set status = 'Abandonné' where student_id = s.id and status in ('Inscrit', 'En cours');
    delete from public.group_students where student_id = s.id;
    update public.students set archived_at = now(), archived_by_name = v_name where id = s.id;
  else
    update public.students set archived_at = null, archived_by_name = null where id = s.id;
  end if;
  perform set_config('private.archiving', 'off', true);
end $$;
revoke execute on function public.archive_student(bigint, boolean) from public, anon;
grant execute on function public.archive_student(bigint, boolean) to authenticated;

-- ---------------------------------------------------------------------------- 3. Documents
drop policy "office manages student_documents" on student_documents;
create policy "office reads documents" on student_documents for select to authenticated using (private.has_role(school_id, '{director,secretaire}'));
create policy "office adds documents" on student_documents for insert to authenticated with check (private.has_role(school_id, '{director,secretaire}'));
create policy "office checks documents" on student_documents for update to authenticated
  using (private.has_role(school_id, '{director,secretaire}')) with check (private.has_role(school_id, '{director,secretaire}'));
create policy "director deletes documents" on student_documents for delete to authenticated using (private.has_role(school_id, '{director}'));

-- In storage, the office still removes files nothing points to (a replaced photo, an upload whose
-- record was refused), never one still in use: a document, a photo, a logo or a payment proof.
create function private.file_in_use(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.student_documents d where d.file_path = p_name)
      or exists (select 1 from public.students s where s.photo_path = p_name)
      or exists (select 1 from public.schools s where s.logo_path = p_name)
      or exists (select 1 from public.payments p where p.proof_path = p_name)
      or exists (select 1 from public.payment_proof_changes c where c.old_path = p_name or c.new_path = p_name);
$$;
grant execute on function private.file_in_use(text) to authenticated;
drop policy "office deletes student documents" on storage.objects;
create policy "office deletes unused files" on storage.objects for delete to authenticated
  using (bucket_id = 'student-documents' and (
    private.has_role(private.path_school_id(name), '{director}')
    or (private.has_role(private.path_school_id(name), '{secretaire}') and not private.file_in_use(name))));

-- ---------------------------------------------------------------------------- 4. Notes
drop policy "office manages student_notes" on student_notes;
create policy "office reads notes" on student_notes for select to authenticated using (private.has_role(school_id, '{director,secretaire}'));
create policy "office adds notes" on student_notes for insert to authenticated with check (private.has_role(school_id, '{director,secretaire}'));
-- No update or delete policy: a note, once written, stays (it goes only with its student).

-- ---------------------------------------------------------------------------- 5. Activity log
-- Same rule as 0012: a table holding personal details keeps only the values listed here; the
-- others name the fields that changed. Null keeps every column (no personal data).
create or replace function private.log_columns(p_table text)
returns text[] language sql immutable set search_path = '' as $$
  select case p_table
    when 'students'          then array['id','school_id','stage','staff','source','last_contact','created_at','level','filiere','archived_at']
    when 'school_members'    then array['school_id','user_id','role','teacher_id','created_at']
    when 'enrollments'       then array['id','school_id','student_id','course_id','group_id','enrolled_on','status','total','created_at','monthly_fee','ends_on']
    when 'teachers'          then array['id','school_id','subject','contract','hourly_rate','monthly_salary','pay_mode','per_student_rate','color','created_at']
    when 'student_documents' then array['id','school_id','student_id','type','status','created_at']
    when 'student_notes'     then array['id','school_id','student_id','created_at']
    else null
  end;
$$;

do $$
declare t text;
begin
  foreach t in array array['courses','teachers','groups','group_students','attendance','course_discounts','rooms','student_documents','student_notes'] loop
    execute format('create trigger log_activity after insert or update or delete on %I for each row execute function private.log_activity()', t);
  end loop;
end $$;
