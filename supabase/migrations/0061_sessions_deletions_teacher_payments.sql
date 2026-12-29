-- Points 1, 4, 5, 7, 9, 10 and 11 of the owner's list of 29 December.
--
--   * public.sessions: one line for a session that differs from the timetable, or that is not in it.
--     extra = false: the timetable's session of that day, cancelled or moved to another hour, room or
--     teacher. extra = true: a session added by hand. A session without a line is the timetable's own.
--   * attendance.slot says which session of the day a mark belongs to: 0 for the timetable's, the
--     session's id for an added one. A group can therefore meet twice in a day.
--   * A cancelled session keeps its marks, but counts for nobody: not for the students' months, nor for
--     the teacher's pay. Restoring it brings everything back.
--   * Deleting a student, a group or an enrolment that has a history hides it (deleted_at) and keeps
--     what the past rests on: income, receipts, debts and pay do not move. Without history, it goes.
--   * public.teacher_payments: what the director paid each teacher, for which month.
--
-- Balances existing today do not move: they are compared at the end and the migration stops if one does.

create temp table balances_before as
  select enrollment_id, school_id, total, balance, payment_status, months_due, sessions_used from public.enrollment_balances;

-- ---------------------------------------------------------------------------- 1. Sessions
alter table public.groups add column deleted_at timestamptz;
alter table public.enrollments add column deleted_at timestamptz;
alter table public.students add column deleted_at timestamptz;

create table public.sessions (
  id bigint generated always as identity primary key,
  school_id bigint not null references public.schools (id) on delete cascade,
  group_id bigint not null,
  session_date date not null,
  extra boolean not null default false,
  slot bigint not null generated always as (case when extra then id else 0 end) stored,
  start_time time,                                  -- these four: null = as the group
  end_time time,
  room text check (private.ok_text(room, 120)),
  teacher_id bigint,
  cancelled boolean not null default false,
  reason text check (private.ok_text(reason, 300)),
  created_at timestamptz not null default now(),
  created_by_name text,
  updated_at timestamptz,
  updated_by_name text,
  unique (group_id, session_date, slot),
  foreign key (school_id, group_id) references public.groups (school_id, id) on delete cascade,
  foreign key (school_id, teacher_id) references public.teachers (school_id, id) on delete set null (teacher_id),
  check (not extra or (start_time is not null and end_time is not null)),
  check ((start_time is null) = (end_time is null) and end_time > start_time)
);
create index on public.sessions (school_id, session_date);
create index on public.sessions (teacher_id) where teacher_id is not null;

alter table public.attendance add column slot bigint not null default 0;
alter table public.attendance drop constraint attendance_pkey;
alter table public.attendance add primary key (group_id, student_id, session_date, slot);
-- The app's upsert sets every column it sends, and 0005 grants updates column by column.
grant update (slot) on public.attendance to authenticated;
-- 0024's covering index, with what tells a cancelled session.
drop index public.attendance_stats_cover_idx;
create index attendance_stats_cover_idx on public.attendance (school_id, group_id, student_id, status, session_date, slot);

-- A teacher who gives one session of someone else's group sees that group until a week after it.
create function private.stands_in(p_school_id bigint, p_group_id bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sessions s
    where s.group_id = p_group_id and s.school_id = p_school_id and s.session_date >= private.today() - 7
      and s.teacher_id = private.my_teacher_id(p_school_id));
$$;
grant execute on function private.stands_in(bigint, bigint) to authenticated;

alter table public.sessions enable row level security;
create policy "office manages sessions" on public.sessions for all to authenticated
  using (private.has_role(school_id, '{director,secretaire}')) with check (private.has_role(school_id, '{director,secretaire}'));
create policy "teacher reads own sessions" on public.sessions for select to authenticated
  using (teacher_id = private.my_teacher_id(school_id)
      or exists (select 1 from public.groups g where g.id = group_id and g.teacher_id = private.my_teacher_id(g.school_id)));
create policy "frozen read-only insert" on public.sessions as restrictive for insert to authenticated with check (not private.is_frozen(school_id));
create policy "frozen read-only update" on public.sessions as restrictive for update to authenticated using (not private.is_frozen(school_id));
create policy "frozen read-only delete" on public.sessions as restrictive for delete to authenticated using (not private.is_frozen(school_id));
revoke all on public.sessions from anon, authenticated;
grant select, delete on public.sessions to authenticated;
grant insert (school_id, group_id, session_date, extra, start_time, end_time, room, teacher_id, cancelled, reason) on public.sessions to authenticated;
grant update (session_date, start_time, end_time, room, teacher_id, cancelled, reason) on public.sessions to authenticated;

create policy "stand-in reads the group" on public.groups for select to authenticated using (private.stands_in(school_id, id));

create or replace function private.teaches(p_school_id bigint, p_group_id bigint, p_student_id bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.groups g
    join public.group_students gs on gs.group_id = g.id and gs.student_id = p_student_id
    where g.id = p_group_id and g.school_id = p_school_id
      and (g.teacher_id = private.my_teacher_id(p_school_id) or private.stands_in(p_school_id, p_group_id))
  );
$$;
create or replace function public.group_roster(p_group_id bigint)
returns table (student_id bigint, full_name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.full_name
  from public.groups g
  join public.group_students gs on gs.group_id = g.id
  join public.students s on s.id = gs.student_id and s.school_id = g.school_id
  where g.id = p_group_id
    and (g.teacher_id = private.my_teacher_id(g.school_id) or private.stands_in(g.school_id, g.id) or private.has_role(g.school_id, '{director,secretaire}'))
  order by s.full_name;
$$;
create or replace function public.group_members_on(p_group_id bigint, p_day date)
returns table (student_id bigint) language sql stable security definer set search_path = '' as $$
  select distinct p.student_id
    from public.groups g join private.group_periods p on p.group_id = g.id
   where g.id = p_group_id
     and (g.teacher_id = private.my_teacher_id(g.school_id) or private.stands_in(g.school_id, g.id) or private.has_role(g.school_id, '{director,secretaire}'))
     and p.joined_on <= p_day and (p.left_on is null or p.left_on > p_day);
$$;

create function private.guard_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and not new.extra and new.session_date <> old.session_date then
    raise exception 'Une séance du planning ne change pas de date : annulez-la et ajoutez une séance.' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and auth.uid() is not null
     and exists (select 1 from public.groups g where g.id = new.group_id and g.deleted_at is not null) then
    raise exception 'Ce groupe est supprimé.' using errcode = 'CL023';
  end if;
  return new;
end $$;
create trigger guard_session before insert or update on public.sessions for each row execute function private.guard_session();
create trigger check_dates before insert or update on public.sessions for each row execute function private.check_dates('session_date');
create trigger stamp_record before insert or update on public.sessions for each row execute function private.stamp_record();
create trigger log_activity after insert or update or delete on public.sessions for each row execute function private.log_activity();

-- The marks follow an added session (moved, or deleted), and the months owed are counted again.
create function private.track_session()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_group bigint;
begin
  if tg_op = 'DELETE' then
    v_group := old.group_id;
    if old.extra then delete from public.attendance where group_id = old.group_id and slot = old.id; end if;
    if not old.cancelled then return null; end if;
  elsif tg_op = 'UPDATE' then
    v_group := new.group_id;
    if new.extra and new.session_date <> old.session_date then
      update public.attendance set session_date = new.session_date where group_id = new.group_id and slot = new.id;
    end if;
    if new.cancelled = old.cancelled then return null; end if;
  else
    v_group := new.group_id;
    if not new.cancelled then return null; end if;
  end if;
  for v_id in select distinct p.enrollment_id from private.enrollment_periods p where p.group_id = v_group order by 1 loop
    perform private.sync_enrollment(v_id);
  end loop;
  return null;
end $$;
create trigger track_session after insert or update or delete on public.sessions for each row execute function private.track_session();

-- A mark belongs to a session that exists and is not cancelled. A teacher marks the sessions they give:
-- their own group's, or the one they stand in for, not the group's others.
create function private.guard_attendance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.sessions; g public.groups; v_teacher bigint;
begin
  select * into s from public.sessions x where x.group_id = new.group_id and x.session_date = new.session_date and x.slot = new.slot;
  if new.slot <> 0 and s.id is null then
    raise exception 'Cette séance n''existe pas ou plus.' using errcode = 'CL023';
  end if;
  if auth.uid() is null or pg_trigger_depth() > 1 then return new; end if; -- depth: the session itself was moved
  if s.cancelled then raise exception 'Cette séance est annulée.' using errcode = 'CL021'; end if;
  select * into g from public.groups x where x.id = new.group_id;
  if g.deleted_at is not null then raise exception 'Ce groupe est supprimé.' using errcode = 'CL023'; end if;
  if not private.has_role(new.school_id, '{director,secretaire}') then
    v_teacher := private.my_teacher_id(new.school_id);
    if v_teacher is distinct from g.teacher_id and v_teacher is distinct from s.teacher_id then
      raise exception 'Cette séance n''est pas la vôtre.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger guard_attendance before insert or update on public.attendance for each row execute function private.guard_attendance();

-- ---------------------------------------------------------------------------- 2. What counts as held
create view private.held_marks as
  select a.* from public.attendance a
   where not exists (select 1 from public.sessions s
                      where s.group_id = a.group_id and s.session_date = a.session_date and s.slot = a.slot and s.cancelled);
revoke all on private.held_marks from public, anon, authenticated;

create or replace view public.group_sessions with (security_invoker = true) as
  select distinct a.school_id, a.group_id, a.session_date, a.slot from public.attendance a
   where not exists (select 1 from public.sessions s
                      where s.group_id = a.group_id and s.session_date = a.session_date and s.slot = a.slot and s.cancelled);

create or replace view public.attendance_stats with (security_invoker = true) as
select
  a.school_id,
  a.group_id,
  a.student_id,
  count(*)::integer as sessions,
  (count(*) filter (where a.status = 'P'))::integer as present,
  (count(*) filter (where a.status = 'L'))::integer as late,
  (count(*) filter (where a.status = 'A'))::integer as absent,
  (count(*) filter (where a.status = 'E'))::integer as excused
from public.attendance a
where not exists (select 1 from public.sessions s
                   where s.group_id = a.group_id and s.session_date = a.session_date and s.slot = a.slot and s.cancelled)
group by a.school_id, a.group_id, a.student_id;

-- 0056's count, on the sessions that hold: two in one day are two, a cancelled one is none.
create or replace function private.sync_enrollment(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare e record; v_days date[]; v_held integer; v_before integer := 0; v_month integer := 0; v_start date; v_fee integer; v_sessions integer;
begin
  select en.school_id, en.student_id, en.course_id, en.enrolled_on, en.monthly_fee into e
    from public.enrollments en where en.id = p_id for no key update;
  if not found or e.monthly_fee is null then return; end if;

  -- The sessions used: those of each group followed, from the later of the day it began and the
  -- student's first presence there, without the ones they were excused from.
  select coalesce(array_agg(d.session_date order by d.session_date), '{}') into v_days from (
    select distinct a.session_date, a.slot
      from private.enrollment_periods p
      cross join lateral (
        select coalesce(min(f.session_date), 'infinity'::date) as day from private.held_marks f
         where f.group_id = p.group_id and f.student_id = e.student_id and f.status in ('P', 'L')) first
      join private.held_marks a on a.group_id = p.group_id
       and a.session_date >= greatest(p.from_on, first.day) and (p.to_on is null or a.session_date <= p.to_on)
     where p.enrollment_id = p_id
       and not exists (select 1 from public.attendance x
         where x.group_id = p.group_id and x.student_id = e.student_id and x.session_date = a.session_date and x.slot = a.slot and x.status = 'E')) d;
  v_held := cardinality(v_days);

  -- Month 1 is owed from the enrolment; each next one from the first session past the month before.
  loop
    v_month := v_month + 1;
    v_start := case when v_month = 1 then e.enrolled_on else v_days[v_before + 1] end;
    select f.fee into v_fee from private.enrollment_fees f
     where f.enrollment_id = p_id and f.from_on <= v_start order by f.from_on desc limit 1;
    select c.sessions into v_sessions from private.course_sessions c
     where c.course_id = e.course_id and c.from_on <= v_start order by c.from_on desc limit 1;
    insert into public.enrollment_months as m (enrollment_id, school_id, month_no, starts_on, amount, sessions, used)
    values (p_id, e.school_id, v_month, v_start, v_fee, v_sessions, greatest(0, least(v_held - v_before, v_sessions)))
    on conflict (enrollment_id, month_no) do update
      set starts_on = excluded.starts_on, amount = excluded.amount, sessions = excluded.sessions, used = excluded.used
      where (m.starts_on, m.amount, m.sessions, m.used) is distinct from (excluded.starts_on, excluded.amount, excluded.sessions, excluded.used);
    v_before := v_before + v_sessions;
    exit when v_before >= v_held;
  end loop;
  delete from public.enrollment_months where enrollment_id = p_id and month_no > v_month;
end $$;

create or replace function private.follow_room_name()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    update public.groups set room = new.name where school_id = new.school_id and room = old.name;
    update public.sessions set room = new.name where school_id = new.school_id and room = old.name;
    return new;
  end if;
  update public.groups set room = null where school_id = old.school_id and room = old.name;
  update public.sessions set room = null where school_id = old.school_id and room = old.name;
  return old;
end $$;

-- ---------------------------------------------------------------------------- 3. Deleting with a history
-- deleted_at is written by the three functions below only: no update right is given on it.

-- A student deleted for good keeps a name, for the receipts, and nothing else personal. An old name
-- saved before the rules of 0038 must not stop the deletion.
do $$
declare c record;
begin
  for c in select conname, pg_get_constraintdef(oid) as def from pg_constraint
            where conrelid = 'public.students'::regclass and conname in ('students_full_name_ok', 'students_last_name_ok', 'students_first_name_ok') loop
    execute format('alter table public.students drop constraint %I', c.conname);
    execute format('alter table public.students add constraint %I check (deleted_at is not null or %s) not valid', c.conname,
      regexp_replace(c.def, '^CHECK (.*?)( NOT VALID)?$', '\1'));
  end loop;
end $$;
alter table public.students alter column phone drop not null,
  add constraint students_phone_given check (phone is not null or deleted_at is not null);

create function private.require_director(p_school_id bigint)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_school_id is null or not private.has_role(p_school_id, '{director}') then
    raise exception 'Seul le directeur peut supprimer.' using errcode = '42501';
  end if;
  if private.is_frozen(p_school_id) then raise exception 'École en lecture seule.' using errcode = '42501'; end if;
end $$;
revoke all on function private.require_director(bigint) from public, anon, authenticated;

create function private.student_owes(p_student_id bigint)
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(b.balance), 0) from public.enrollments e join public.enrollment_balances b on b.enrollment_id = e.id
   where e.student_id = p_student_id and e.deleted_at is null;
$$;
revoke all on function private.student_owes(bigint) from public, anon, authenticated;

-- 'hidden': the payments or the registers need the line; 'deleted': nothing did.
create function public.delete_student(p_student_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare v_school bigint; v_owed bigint;
begin
  select s.school_id into v_school from public.students s where s.id = p_student_id and s.deleted_at is null for update;
  perform private.require_director(v_school);
  perform 1 from public.enrollments e where e.student_id = p_student_id order by e.id for no key update; -- not while a payment is being checked
  v_owed := private.student_owes(p_student_id);
  if v_owed > 0 then raise exception 'Cet étudiant doit encore %.', v_owed using errcode = 'CL022'; end if;
  if not exists (select 1 from public.payments p join public.enrollments e on e.id = p.enrollment_id where e.student_id = p_student_id)
     and not exists (select 1 from public.attendance a where a.student_id = p_student_id) then
    delete from public.students where id = p_student_id;
    return 'deleted';
  end if;
  -- "Terminé", not "Abandonné": all is paid, and a dropped course would leave the teacher's past pay.
  update public.enrollments set status = 'Terminé' where student_id = p_student_id and status in ('Inscrit', 'En cours');
  delete from public.group_students where student_id = p_student_id;
  delete from public.student_notes where student_id = p_student_id;
  delete from public.student_documents where student_id = p_student_id;
  update public.students set deleted_at = now(), phone = null, email = null, dob = null, address = null,
         parent_name = null, parent_phone = null, photo_path = null where id = p_student_id;
  return 'hidden';
end $$;

-- The group leaves every list; its members, registers and enrolments stay as they are, so what
-- students owe and what the teacher earned stay too.
create function public.delete_group(p_group_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare v_school bigint;
begin
  select g.school_id into v_school from public.groups g where g.id = p_group_id and g.deleted_at is null for update;
  perform private.require_director(v_school);
  if not exists (select 1 from public.attendance a where a.group_id = p_group_id)
     and not exists (select 1 from public.enrollments e where e.group_id = p_group_id) then
    delete from public.groups where id = p_group_id;
    return 'deleted';
  end if;
  update public.groups set deleted_at = now() where id = p_group_id;
  return 'hidden';
end $$;

-- Refund or delete the payments first. Their lines stay in the history, so the enrolment does too.
create function public.delete_enrollment(p_enrollment_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare e public.enrollments; v_result text := 'deleted';
begin
  select * into e from public.enrollments x where x.id = p_enrollment_id and x.deleted_at is null for update;
  perform private.require_director(e.school_id);
  if (select coalesce(sum(p.amount), 0) from public.payments p where p.enrollment_id = e.id and p.status <> 'deleted') <> 0 then
    raise exception 'Cette inscription a des paiements : remboursez-les ou supprimez-les d''abord.' using errcode = 'CL024';
  end if;
  if exists (select 1 from public.payments p where p.enrollment_id = e.id) then
    update public.enrollments set deleted_at = now(), status = case when status in ('Inscrit', 'En cours') then 'Abandonné' else status end where id = e.id;
    v_result := 'hidden';
  else
    delete from public.enrollments where id = e.id;
  end if;
  if e.group_id is not null and not exists (select 1 from public.enrollments o
       where o.student_id = e.student_id and o.group_id = e.group_id and o.id <> e.id and o.deleted_at is null) then
    delete from public.group_students where group_id = e.group_id and student_id = e.student_id;
  end if;
  return v_result;
end $$;
revoke execute on function public.delete_student(bigint), public.delete_group(bigint), public.delete_enrollment(bigint) from public, anon;
grant execute on function public.delete_student(bigint), public.delete_group(bigint), public.delete_enrollment(bigint) to authenticated;

-- The plain deletion of a student (0044) follows the same rule.
create or replace function private.guard_student_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return old; end if;
  if exists (select 1 from public.payments p join public.enrollments e on e.id = p.enrollment_id where e.student_id = old.id) then
    raise exception 'Cet étudiant a des paiements : archivez-le au lieu de le supprimer.' using errcode = 'CL012';
  end if;
  if private.student_owes(old.id) > 0 then raise exception 'Cet étudiant doit encore de l''argent.' using errcode = 'CL022'; end if;
  return old;
end $$;

-- A screen left open must not enrol into a deleted group, nor enrol a deleted student.
create function private.guard_deleted()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or (tg_op = 'UPDATE' and (new.student_id, new.group_id) is not distinct from (old.student_id, old.group_id)) then return new; end if;
  if exists (select 1 from public.students s where s.id = new.student_id and s.deleted_at is not null)
     or exists (select 1 from public.groups g where g.id = new.group_id and g.deleted_at is not null) then
    raise exception 'Cet étudiant ou ce groupe est supprimé.' using errcode = 'CL023';
  end if;
  return new;
end $$;
create trigger guard_deleted before insert or update of student_id, group_id on public.enrollments for each row execute function private.guard_deleted();
create trigger guard_deleted before insert on public.group_students for each row execute function private.guard_deleted();

-- A deleted student does not count in the limit: here, and in the team's page (0059).
do $$
declare v_old text; v_new text;
begin
  v_old := pg_get_functiondef('private.enforce_student_limit()'::regprocedure);
  v_new := replace(v_old, 'st.school_id = new.school_id)', 'st.school_id = new.school_id and st.deleted_at is null)');
  if v_new = v_old then raise exception 'enforce_student_limit: not found'; end if;
  execute v_new;
  v_old := pg_get_functiondef('public.team_overview()'::regprocedure);
  v_new := replace(v_old, 'st.school_id = s.id)', 'st.school_id = s.id and st.deleted_at is null)');
  if v_new = v_old then raise exception 'team_overview: not found'; end if;
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------- 4. Teachers' payments
create table public.teacher_payments (
  id bigint generated always as identity primary key,
  school_id bigint not null references public.schools (id) on delete cascade,
  teacher_id bigint not null,
  month text not null check (month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),   -- the month of work it pays
  amount integer not null check (amount between 1 and 100000000),
  paid_on date not null default private.today(),
  method text not null check (method in ('Espèces', 'Virement', 'Chèque')),
  note text check (private.ok_text(note, 300)),
  created_at timestamptz not null default now(),
  created_by_name text,
  updated_at timestamptz,
  updated_by_name text,
  foreign key (school_id, teacher_id) references public.teachers (school_id, id) on delete cascade
);
create index on public.teacher_payments (school_id, month);
create index on public.teacher_payments (teacher_id);
alter table public.teacher_payments enable row level security;
create policy "director manages teacher payments" on public.teacher_payments for all to authenticated
  using (private.has_role(school_id, '{director}')) with check (private.has_role(school_id, '{director}'));
create policy "frozen read-only insert" on public.teacher_payments as restrictive for insert to authenticated with check (not private.is_frozen(school_id));
create policy "frozen read-only update" on public.teacher_payments as restrictive for update to authenticated using (not private.is_frozen(school_id));
create policy "frozen read-only delete" on public.teacher_payments as restrictive for delete to authenticated using (not private.is_frozen(school_id));
revoke all on public.teacher_payments from anon, authenticated;
grant select, delete on public.teacher_payments to authenticated;
grant insert (school_id, teacher_id, month, amount, paid_on, method, note) on public.teacher_payments to authenticated;
grant update (month, amount, paid_on, method, note) on public.teacher_payments to authenticated;
create trigger check_dates before insert or update on public.teacher_payments for each row execute function private.check_dates('paid_on');
create trigger stamp_record before insert or update on public.teacher_payments for each row execute function private.stamp_record();
create trigger log_activity after insert or update or delete on public.teacher_payments for each row execute function private.log_activity();

-- Money paid is a record: a teacher who received some is not deleted.
create function private.guard_teacher_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and exists (select 1 from public.teacher_payments p where p.teacher_id = old.id) then
    raise exception 'Ce formateur a des paiements enregistrés.' using errcode = 'CL025';
  end if;
  return old;
end $$;
create trigger guard_teacher_delete before delete on public.teachers for each row execute function private.guard_teacher_delete();

-- ---------------------------------------------------------------------------- 5. Journal (0060's list, with deleted_at)
create or replace function private.log_columns(p_table text)
returns text[] language sql immutable set search_path = '' as $$
  select case p_table
    when 'students'          then array['id','school_id','stage','staff','source','last_contact','created_at','level','filiere','archived_at','deleted_at','created_by_name','updated_at','updated_by_name']
    when 'school_members'    then array['school_id','user_id','role','teacher_id','created_at']
    when 'enrollments'       then array['id','school_id','student_id','course_id','group_id','enrolled_on','status','total','created_at','monthly_fee','ends_on','deleted_at','created_by_name','updated_at','updated_by_name']
    when 'teachers'          then array['id','school_id','subject','contract','hourly_rate','monthly_salary','pay_mode','per_student_rate','revenue_share','color','created_at','created_by_name','updated_at','updated_by_name']
    when 'student_documents' then array['id','school_id','student_id','type','status','created_at']
    when 'student_notes'     then array['id','school_id','student_id','created_at','created_by_name','updated_at','updated_by_name']
    when 'complaints'        then array['id','school_id','student_id','source','category','status','created_at','closed_at']
    when 'sessions'          then array['id','school_id','group_id','session_date','extra','start_time','end_time','room','teacher_id','cancelled']
    when 'teacher_payments'  then array['id','school_id','teacher_id','month','amount','paid_on','method']
    else null
  end;
$$;

-- ---------------------------------------------------------------------------- 6. Nothing moved
select private.sync_enrollment(id) from public.enrollments where monthly_fee is not null order by id;
do $$
declare v_wrong text;
begin
  select string_agg(format('école %s : %s inscription(s)', x.school_id, x.n), ', ') into v_wrong from (
    select b.school_id, count(*) n from balances_before b full join public.enrollment_balances a using (enrollment_id)
     where (b.total, b.balance, b.payment_status, b.months_due, b.sessions_used) is distinct from (a.total, a.balance, a.payment_status, a.months_due, a.sessions_used)
     group by b.school_id) x;
  if v_wrong is not null then raise exception 'Des soldes changeraient, rien n''est appliqué : %', v_wrong; end if;
end $$;
drop table balances_before;
