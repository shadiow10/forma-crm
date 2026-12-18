-- The rest of the December security check.
--
-- 1. A teacher paid by the hour is paid for the days a register was taken (0020, 0030), and could
--    take one for any date: days with no class, even next month. A teacher now records the day's
--    register and the 7 days before it, Algiers time; older or future dates are the office's.
-- 2. File names: the app only ever uploads [A-Za-z0-9._-] names, but the storage rule accepted any
--    character, and a name with "?" or "#" sent straight to the API would break the weekly backup's
--    download of every file. Uploads now need the app's own shape.
-- 3. Pack requests (0027) ignored the read-only rule, so the public demo account could pile them up.

-- ---------------------------------------------------------------------------- 1. Teacher dates
create function private.teacher_attendance_window()
returns trigger language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Africa/Algiers')::date;
begin
  if auth.uid() is not null and not private.has_role(new.school_id, '{director,secretaire}')
     and new.session_date not between today - 7 and today then
    raise exception 'Un formateur fait l''appel du jour et des 7 derniers jours seulement.' using errcode = 'CL006';
  end if;
  return new;
end $$;
create trigger teacher_attendance_window before insert or update on attendance
  for each row execute function private.teacher_attendance_window();

-- ---------------------------------------------------------------------------- 2. File names
create policy "documents keep simple names" on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'student-documents' or name ~ '^[0-9]+/[0-9]+/[A-Za-z0-9._-]+$');

-- ---------------------------------------------------------------------------- 3. Packs
create policy "frozen school asks no pack" on student_packs as restrictive for insert to authenticated
  with check (not private.is_frozen(school_id));
