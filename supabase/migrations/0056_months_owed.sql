-- Each month owed is recorded (audit HI-01, HI-02, HI-03, ME-01, ME-07, HI-06; tasks 1, 3, 13, 16).
--
-- Until now private.months_due (0031) recounted everything at every read, from today's group, price
-- and sessions per month: a re-enrolment billed the old months again, a change of group erased the
-- debt, a new price or number of sessions rewrote the past. Now every monthly enrolment has its rows
-- in enrollment_months, built only from dated facts:
--   * private.enrollment_periods  which group it followed, from which day to which day;
--   * private.enrollment_fees     its price, from which day;
--   * private.course_sessions     how many sessions a month of the course buys, from which day.
-- A month takes the price and the sessions in force the day it started. Correcting a register still
-- moves the count (an absence excused later gives the session back, as in 0031).
--
-- Balances existing today do not move: they are compared at the end and the migration stops if one
-- does. Past re-enrolments therefore keep the total they show now; the new rules start from here.

-- ---------------------------------------------------------------------------- Tables
create table public.enrollment_months (
  enrollment_id bigint not null,
  school_id bigint not null,
  month_no integer not null check (month_no > 0),
  starts_on date not null,
  amount integer not null check (amount >= 0),
  sessions integer not null check (sessions > 0),   -- what the month buys
  used integer not null check (used >= 0),          -- of which already held
  primary key (enrollment_id, month_no),
  foreign key (school_id, enrollment_id) references public.enrollments (school_id, id) on delete cascade
);
alter table public.enrollment_months enable row level security;
-- Read through enrollment_balances (security_invoker). Written by the functions below only.
-- The list of schools is worked out once per query, not once per row.
create policy "office reads months" on public.enrollment_months for select to authenticated
  using (school_id in (select m.school_id from public.school_members m
                       where m.user_id = (select auth.uid()) and m.role in ('director', 'secretaire')));
revoke all on public.enrollment_months from anon, authenticated;
grant select on public.enrollment_months to authenticated;

create table private.enrollment_periods (
  id bigint generated always as identity primary key,
  enrollment_id bigint not null references public.enrollments (id) on delete cascade,
  group_id bigint not null references public.groups (id) on delete cascade, -- a group with attendance is never deleted (0044)
  from_on date not null,
  to_on date                                        -- last day counted; null while it runs
);
create index on private.enrollment_periods (enrollment_id);
create index on private.enrollment_periods (group_id);

create table private.enrollment_fees (
  enrollment_id bigint not null references public.enrollments (id) on delete cascade,
  from_on date not null,
  fee integer not null,
  primary key (enrollment_id, from_on)
);

create table private.course_sessions (
  course_id bigint not null references public.courses (id) on delete cascade,
  from_on date not null,
  sessions integer not null,
  primary key (course_id, from_on)
);

-- Who was in a group, from which day to which day (group_students only says who is there now).
create table private.group_periods (
  id bigint generated always as identity primary key,
  group_id bigint not null references public.groups (id) on delete cascade,
  student_id bigint not null references public.students (id) on delete cascade,
  joined_on date not null,
  left_on date                                      -- first day out; null while still in
);
create index on private.group_periods (group_id, student_id);
create index on private.group_periods (student_id);
revoke all on private.enrollment_periods, private.enrollment_fees, private.course_sessions, private.group_periods from public, anon, authenticated;

-- ---------------------------------------------------------------------------- Counting
-- Rebuilds the months of one enrolment from the dated facts. The lock keeps two registers saved at
-- once, or a register and a payment, from working on half of each other.
create function private.sync_enrollment(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare e record; v_days date[]; v_held integer; v_before integer := 0; v_month integer := 0; v_start date; v_fee integer; v_sessions integer;
begin
  select en.school_id, en.student_id, en.course_id, en.enrolled_on, en.monthly_fee into e
    from public.enrollments en where en.id = p_id for no key update;
  if not found or e.monthly_fee is null then return; end if;

  -- The sessions used: those of each group followed, from the later of the day it began and the
  -- student's first presence there, without the ones they were excused from.
  select coalesce(array_agg(distinct a.session_date order by a.session_date), '{}') into v_days
    from private.enrollment_periods p
    cross join lateral (
      select coalesce(min(f.session_date), 'infinity'::date) as day from public.attendance f
       where f.group_id = p.group_id and f.student_id = e.student_id and f.status in ('P', 'L')) first
    join public.attendance a on a.group_id = p.group_id
     and a.session_date >= greatest(p.from_on, first.day) and (p.to_on is null or a.session_date <= p.to_on)
   where p.enrollment_id = p_id
     and not exists (select 1 from public.attendance x
       where x.group_id = p.group_id and x.student_id = e.student_id and x.session_date = a.session_date and x.status = 'E');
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

-- The day a new price or number of sessions counts from: today, or the date given to
-- change_enrollment_fee / change_course_terms below.
create function private.terms_from()
returns date language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('private.terms_from', true), '')::date, private.today());
$$;

-- ---------------------------------------------------------------------------- What moves the count
create function private.track_enrollment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_from date := private.terms_from(); v_today date := private.today(); v_last private.enrollment_periods;
begin
  if new.monthly_fee is null then
    if tg_op = 'UPDATE' and old.monthly_fee is not null then
      delete from private.enrollment_periods where enrollment_id = new.id;
      delete from private.enrollment_fees where enrollment_id = new.id;
      delete from public.enrollment_months where enrollment_id = new.id;
    end if;
    return null;
  end if;

  if tg_op = 'INSERT' or old.monthly_fee is null then
    insert into private.enrollment_fees values (new.id, '-infinity', new.monthly_fee);
    if new.group_id is not null then
      insert into private.enrollment_periods (enrollment_id, group_id, from_on, to_on) values (new.id, new.group_id, new.enrolled_on, new.ends_on);
    end if;
    perform private.sync_enrollment(new.id);
    return null;
  end if;

  if new.monthly_fee <> old.monthly_fee then
    delete from private.enrollment_fees where enrollment_id = new.id and from_on >= v_from;
    insert into private.enrollment_fees values (new.id, v_from, new.monthly_fee);
  end if;
  if new.enrolled_on <> old.enrolled_on then
    -- The group followed since the enrolment moves with it; one joined later keeps its own day.
    update private.enrollment_periods set from_on = new.enrolled_on
     where enrollment_id = new.id and (from_on <= old.enrolled_on or from_on < new.enrolled_on);
  end if;

  select * into v_last from private.enrollment_periods p where p.enrollment_id = new.id order by p.id desc limit 1;
  if new.group_id is distinct from old.group_id then
    -- What was followed so far stays owed; the new group counts from today.
    update private.enrollment_periods set to_on = v_today where id = v_last.id and to_on is null;
    if new.group_id is not null and new.ends_on is null then
      insert into private.enrollment_periods (enrollment_id, group_id, from_on) values (new.id, new.group_id, greatest(v_today, new.enrolled_on));
    end if;
  elsif new.ends_on is distinct from old.ends_on then
    if new.ends_on is not null then
      update private.enrollment_periods set to_on = new.ends_on where id = v_last.id and to_on is not distinct from old.ends_on;
    elsif v_last.group_id = new.group_id and v_last.to_on >= v_today then
      update private.enrollment_periods set to_on = null where id = v_last.id;     -- closed by mistake today
    elsif new.group_id is not null then
      -- Reopened: the sessions held while it was closed are not owed.
      insert into private.enrollment_periods (enrollment_id, group_id, from_on) values (new.id, new.group_id, v_today);
    end if;
  end if;

  if (new.monthly_fee, new.enrolled_on, new.group_id, new.ends_on, new.course_id, new.student_id)
     is distinct from (old.monthly_fee, old.enrolled_on, old.group_id, old.ends_on, old.course_id, old.student_id) then
    perform private.sync_enrollment(new.id);
  end if;
  return null;
end $$;
create trigger track_enrollment after insert or update on public.enrollments
  for each row execute function private.track_enrollment();

-- One pass per saved register, not one per student in it.
create function private.track_attendance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_groups bigint[]; v_id bigint;
begin
  if tg_op = 'INSERT' then select array_agg(distinct group_id) into v_groups from new_rows;
  elsif tg_op = 'DELETE' then select array_agg(distinct group_id) into v_groups from old_rows;
  else select array_agg(distinct group_id) into v_groups from (select group_id from new_rows union select group_id from old_rows) g;
  end if;
  for v_id in select distinct p.enrollment_id from private.enrollment_periods p where p.group_id = any (v_groups) order by 1 loop
    perform private.sync_enrollment(v_id);
  end loop;
  return null;
end $$;
create trigger track_attendance_insert after insert on public.attendance
  referencing new table as new_rows for each statement execute function private.track_attendance();
create trigger track_attendance_update after update on public.attendance
  referencing old table as old_rows new table as new_rows for each statement execute function private.track_attendance();
create trigger track_attendance_delete after delete on public.attendance
  referencing old table as old_rows for each statement execute function private.track_attendance();

-- A new number of sessions per month, for the course or for the whole school (courses without their own).
create function private.set_course_sessions(p_course_id bigint, p_sessions integer)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_from date := private.terms_from();
begin
  delete from private.course_sessions where course_id = p_course_id and from_on >= v_from;
  insert into private.course_sessions values (p_course_id, v_from, p_sessions);
  for v_id in select e.id from public.enrollments e where e.course_id = p_course_id and e.monthly_fee is not null order by e.id loop
    perform private.sync_enrollment(v_id);
  end loop;
end $$;
create function private.track_course_sessions()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_default integer; v_course bigint;
begin
  if tg_table_name = 'schools' then
    if new.sessions_per_month <> old.sessions_per_month then
      for v_course in select c.id from public.courses c where c.school_id = new.id and c.sessions_per_month is null order by c.id loop
        perform private.set_course_sessions(v_course, new.sessions_per_month);
      end loop;
    end if;
    return null;
  end if;
  select s.sessions_per_month into v_default from public.schools s where s.id = new.school_id;
  if tg_op = 'INSERT' then
    insert into private.course_sessions values (new.id, '-infinity', coalesce(new.sessions_per_month, v_default));
  elsif coalesce(new.sessions_per_month, v_default) <> coalesce(old.sessions_per_month, v_default) then
    perform private.set_course_sessions(new.id, coalesce(new.sessions_per_month, v_default));
  end if;
  return null;
end $$;
create trigger track_course_sessions after insert or update on public.courses
  for each row execute function private.track_course_sessions();
create trigger track_course_sessions after update on public.schools
  for each row execute function private.track_course_sessions();
revoke all on function private.sync_enrollment(bigint), private.set_course_sessions(bigint, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------- Closing and reopening
-- 0046's trigger. Reopening clears the end date, whoever does it (ME-01); otherwise only the
-- director sets one by hand (ME-07): it decides how many months are owed.
create or replace function private.close_monthly_enrollment()
returns trigger language plpgsql set search_path = '' as $$
declare v_running boolean := new.status in ('Inscrit', 'En cours');
begin
  if tg_op = 'UPDATE' and v_running and old.status in ('Terminé', 'Abandonné') then
    new.ends_on := null;
  elsif new.ends_on is distinct from old.ends_on and auth.uid() is not null and not private.has_role(new.school_id, '{director}') then
    raise exception 'Seul le directeur peut changer la date de fin d''une inscription.' using errcode = '42501';
  end if;
  if new.monthly_fee is not null and new.ends_on is null and not v_running and old.status is distinct from new.status then
    new.ends_on := private.today();
  end if;
  return new;
end $$;
drop trigger close_monthly_enrollment on public.enrollments;
create trigger close_monthly_enrollment before insert or update on public.enrollments
  for each row execute function private.close_monthly_enrollment();

-- A monthly course is billed by the month, the others as a whole (ME-07).
create function private.guard_enrollment_billing()
returns trigger language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null
     and (tg_op = 'INSERT' or new.course_id <> old.course_id or (new.monthly_fee is null) <> (old.monthly_fee is null))
     and exists (select 1 from public.courses c where c.id = new.course_id and c.school_id = new.school_id
                 and (c.billing = 'monthly') <> (new.monthly_fee is not null)) then
    raise exception 'L''inscription se paie comme sa formation : au mois, ou en totalité.' using errcode = '42501';
  end if;
  -- The months owed are counted from these: once sessions were held, changing one would erase a debt.
  if tg_op = 'UPDATE' and auth.uid() is not null and old.monthly_fee is not null and not private.has_role(new.school_id, '{director}')
     and ((new.student_id, new.course_id) <> (old.student_id, old.course_id)
       or (new.enrolled_on <> old.enrolled_on
           and exists (select 1 from public.enrollment_months m where m.enrollment_id = old.id and m.used > 0))) then
    raise exception 'Seul le directeur peut changer la date, l''élève ou la formation d''une inscription déjà commencée.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard_enrollment_billing before insert or update on public.enrollments
  for each row execute function private.guard_enrollment_billing();

-- ---------------------------------------------------------------------------- Dated group membership
create function private.track_group_member()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_today date := private.today(); v_joined date;
begin
  if tg_op = 'UPDATE' and (new.group_id, new.student_id) = (old.group_id, old.student_id) then return null; end if;
  if tg_op <> 'INSERT' then
    update private.group_periods set left_on = v_today where group_id = old.group_id and student_id = old.student_id and left_on is null;
  end if;
  if tg_op <> 'DELETE' then
    -- Added by an enrolment saved just now: from its date, which may be earlier than today.
    select min(e.enrolled_on) into v_joined from public.enrollments e
     where e.group_id = new.group_id and e.student_id = new.student_id and e.created_at = now();
    insert into private.group_periods (group_id, student_id, joined_on)
    select new.group_id, new.student_id, greatest(coalesce(v_joined, v_today), max(p.left_on))
      from private.group_periods p where p.group_id = new.group_id and p.student_id = new.student_id;
  end if;
  return null;
end $$;
create trigger track_group_member after insert or update or delete on public.group_students
  for each row execute function private.track_group_member();

-- For the register of a past day. Same callers as group_roster (0024): the office and the group's teacher.
create function public.group_members_on(p_group_id bigint, p_day date)
returns table (student_id bigint) language sql stable security definer set search_path = '' as $$
  select distinct p.student_id
    from public.groups g join private.group_periods p on p.group_id = g.id
   where g.id = p_group_id
     and (g.teacher_id = private.my_teacher_id(g.school_id) or private.has_role(g.school_id, '{director,secretaire}'))
     and p.joined_on <= p_day and (p.left_on is null or p.left_on > p_day);
$$;
revoke execute on function public.group_members_on(bigint, date) from public, anon;
grant execute on function public.group_members_on(bigint, date) to authenticated;

-- ---------------------------------------------------------------------------- Existing data
create temp table balances_before as
  select enrollment_id, school_id, total, balance, payment_status, months_due from public.enrollment_balances;

insert into private.course_sessions
  select c.id, '-infinity', coalesce(c.sessions_per_month, s.sessions_per_month) from public.courses c join public.schools s on s.id = c.school_id;
insert into private.enrollment_fees select id, '-infinity', monthly_fee from public.enrollments where monthly_fee is not null;
-- From '-infinity', not from enrolled_on: today's count starts at the first presence, whenever it was.
insert into private.enrollment_periods (enrollment_id, group_id, from_on, to_on)
  select id, group_id, '-infinity', ends_on from public.enrollments where monthly_fee is not null and group_id is not null order by id;
select private.sync_enrollment(id) from public.enrollments where monthly_fee is not null order by id;

-- Members now: since their enrolment or their first mark, the earlier; without either, since always.
insert into private.group_periods (group_id, student_id, joined_on)
  select gs.group_id, gs.student_id, coalesce(least(
      (select min(e.enrolled_on) from public.enrollments e where e.group_id = gs.group_id and e.student_id = gs.student_id),
      (select min(a.session_date) from public.attendance a where a.group_id = gs.group_id and a.student_id = gs.student_id)), '-infinity')
    from public.group_students gs;
-- Gone before today: only their marks still say when they were there.
insert into private.group_periods (group_id, student_id, joined_on, left_on)
  select a.group_id, a.student_id, min(a.session_date), max(a.session_date) + 1 from public.attendance a
   where not exists (select 1 from public.group_students gs where gs.group_id = a.group_id and gs.student_id = a.student_id)
   group by a.group_id, a.student_id;

-- ---------------------------------------------------------------------------- Balances
-- months_paid: months fully paid, those paid ahead included, at today's price. sessions_paid: what
-- they buy. sessions_used: held so far. All three null for a course paid as a whole.
create or replace view public.enrollment_balances with (security_invoker = true) as
select e.id as enrollment_id, e.school_id, e.student_id, e.course_id,
  b.total, p.paid,
  greatest(b.total - p.paid, 0) as balance,
  case when p.paid >= b.total then 'Payé' else 'Partiel' end as payment_status,
  m.months_due,
  m.months_paid + a.ahead as months_paid,
  m.sessions_used,
  m.sessions_paid + a.ahead * coalesce(c.sessions_per_month, s.sessions_per_month) as sessions_paid
from public.enrollments e
join public.schools s on s.id = e.school_id
join public.courses c on c.id = e.course_id
cross join lateral (
  select coalesce(sum(pay.amount), 0)::integer as paid from public.payments pay
   where pay.enrollment_id = e.id and pay.status <> 'deleted') p
left join lateral (
  select count(*)::integer as months_due, sum(x.amount)::integer as total, sum(x.used)::integer as sessions_used,
         (count(*) filter (where x.upto <= p.paid))::integer as months_paid,
         coalesce(sum(x.sessions) filter (where x.upto <= p.paid), 0)::integer as sessions_paid
    from (select em.amount, em.sessions, em.used, sum(em.amount) over (order by em.month_no) as upto
            from public.enrollment_months em where em.enrollment_id = e.id) x
  having count(*) > 0) m on e.monthly_fee is not null
cross join lateral (select case when e.monthly_fee is null then e.total else m.total end as total) b
cross join lateral (select case when e.monthly_fee > 0 then greatest(p.paid - b.total, 0) / e.monthly_fee else 0 end as ahead) a;

do $$
declare v_wrong text;
begin
  select string_agg(format('école %s : %s inscription(s)', x.school_id, x.n), ', ') into v_wrong from (
    select b.school_id, count(*) n from balances_before b full join public.enrollment_balances a using (enrollment_id)
     where (b.total, b.balance, b.payment_status, b.months_due) is distinct from (a.total, a.balance, a.payment_status, a.months_due)
     group by b.school_id) x;
  if v_wrong is not null then raise exception 'Des soldes changeraient, rien n''est appliqué : %', v_wrong; end if;
end $$;
drop table balances_before;
drop function private.months_due(bigint, bigint, date, integer);

-- ---------------------------------------------------------------------------- Changing a price or a course's terms
-- Both run as the caller: the row security, the read-only rule and the price guard (0053) apply as to
-- any edit. p_dry does the whole change, reads the result and undoes it, so the effect announced is
-- the effect obtained.
create function public.change_enrollment_fee(p_enrollment_id bigint, p_fee integer, p_discount_id bigint, p_from date, p_dry boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare v_school bigint; v_old integer; v_new integer; v_from date := coalesce(p_from, private.today());
begin
  select b.school_id, b.total into v_school, v_old from public.enrollment_balances b where b.enrollment_id = p_enrollment_id and b.months_due is not null;
  if not found then raise exception 'Inscription mensuelle introuvable.' using errcode = '42501'; end if;
  if v_from not between date '2000-01-01' and date '2100-12-31' then raise exception 'Date impossible.' using errcode = '23514'; end if;
  if v_from < private.today() and not private.has_role(v_school, '{director}') then
    raise exception 'Seul le directeur peut changer le prix des mois déjà commencés.' using errcode = '42501';
  end if;
  begin
    perform set_config('private.terms_from', v_from::text, true);
    update public.enrollments set monthly_fee = p_fee, discount_id = p_discount_id where id = p_enrollment_id;
    if not found then raise exception 'Action non autorisée.' using errcode = '42501'; end if;
    select b.total into v_new from public.enrollment_balances b where b.enrollment_id = p_enrollment_id;
    if p_dry is not false then raise exception 'dry' using errcode = 'P0DRY'; end if;
  exception when sqlstate 'P0DRY' then null;
  end;
  perform set_config('private.terms_from', '', true);
  return jsonb_build_object('old_owed', v_old, 'new_owed', v_new);
end $$;

-- A new price is for the next enrolments; those already made keep theirs. The number of sessions
-- changes their months from p_from on.
create function public.change_course_terms(p_course_id bigint, p_price integer, p_sessions integer, p_from date, p_dry boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare v_school bigint; v_before jsonb; v_result jsonb; v_from date := coalesce(p_from, private.today());
begin
  select c.school_id into v_school from public.courses c where c.id = p_course_id;
  if not found or not private.has_role(v_school, '{director}') then
    raise exception 'Seul le directeur peut modifier le prix d''une formation.' using errcode = '42501';
  end if;
  if v_from not between date '2000-01-01' and date '2100-12-31' then raise exception 'Date impossible.' using errcode = '23514'; end if;
  select coalesce(jsonb_object_agg(b.enrollment_id, b.balance), '{}') into v_before
    from public.enrollment_balances b where b.course_id = p_course_id and b.months_due is not null;
  begin
    perform set_config('private.terms_from', v_from::text, true);
    update public.courses set price = p_price, sessions_per_month = coalesce(p_sessions, sessions_per_month) where id = p_course_id;
    if not found then raise exception 'Action non autorisée.' using errcode = '42501'; end if;
    select jsonb_build_object('students', count(distinct b.student_id),
             'old_owed', coalesce(sum((v_before ->> b.enrollment_id::text)::integer), 0), 'new_owed', coalesce(sum(b.balance), 0)) into v_result
      from public.enrollment_balances b
     where b.course_id = p_course_id and b.months_due is not null and b.balance <> (v_before ->> b.enrollment_id::text)::integer;
    if p_dry is not false then raise exception 'dry' using errcode = 'P0DRY'; end if;
  exception when sqlstate 'P0DRY' then null;
  end;
  perform set_config('private.terms_from', '', true);
  return v_result;
end $$;
revoke execute on function public.change_enrollment_fee(bigint, integer, bigint, date, boolean), public.change_course_terms(bigint, integer, integer, date, boolean) from public, anon;
grant execute on function public.change_enrollment_fee(bigint, integer, bigint, date, boolean), public.change_course_terms(bigint, integer, integer, date, boolean) to authenticated;
