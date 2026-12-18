-- A group runs between two dates. Without them every group came back on every week of the
-- timetable, before it started and long after it ended.
--
-- starts_on: the first day of classes. ends_on: the last one; empty means "no end yet" (an école
-- de soutien's year-long groups). Existing groups: they started on their first enrolment (or the
-- day they were created); a group of a course paid as a whole ends when the course's months are
-- over, a monthly one stays open.
alter table groups add column starts_on date, add column ends_on date,
  add constraint groups_date_order check (ends_on is null or starts_on is null or ends_on >= starts_on);
grant update (starts_on, ends_on) on groups to authenticated;

update groups g set starts_on = coalesce(
  (select min(e.enrolled_on) from enrollments e where e.school_id = g.school_id and e.group_id = g.id),
  g.created_at::date);
update groups g set ends_on = (g.starts_on + make_interval(months => greatest(1, coalesce(nullif(substring(c.duration from '^[0-9]+'), '')::int, 1))) - interval '1 day')::date
  from courses c
  where c.school_id = g.school_id and c.id = g.course_id and c.billing = 'total';
