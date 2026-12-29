// The audit's rules (0056-0060) and the owner's list (0061): months owed, payment limits, refunds, double enrolments, the Classtra
// team, members by invitation. Starts from a database of 0055 with awkward data, to check that the
// upgrade itself changes no balance.
// Run: node supabase/tests/audit.test.mjs
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import assert from "assert/strict";
const db = new PGlite();
await db.exec(`create role authenticated nologin; create role anon nologin; create role service_role nologin; create schema auth; create table auth.users (id uuid primary key, email text, encrypted_password text, email_confirmed_at timestamptz default now());
create schema storage; grant usage on schema storage to authenticated;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id bigint generated always as identity primary key, bucket_id text, name text);
alter table storage.objects enable row level security; grant all on storage.objects to authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
alter default privileges in schema public grant all on tables to authenticated; alter default privileges in schema public grant usage, select on sequences to authenticated;
set timezone = 'Africa/Algiers';`);
const dir = new URL("../migrations/", import.meta.url);
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
const run = async (keep) => { for (const file of files.filter(keep)) await db.exec(fs.readFileSync(new URL(file, dir), "utf8")); };
await run((file) => file < "0056");

const uid = (n) => `00000000-0000-0000-0000-0000000000${n}`;
const U = { D: uid("d1"), S: uid("51"), T: uid("e1"), T2: uid("e2"), D2: uid("d2"), C: uid("c1"), V: uid("f1") }; // C: Classtra team, V: signed in, no school
const as = async (who, sql) => { await db.exec(`reset role; set test.uid = '${U[who] ?? ""}'; set role ${who === "anon" ? "anon" : "authenticated"};`); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role; set test.uid = ''"); } };
const code = async (who, sql) => { try { await as(who, sql); return null; } catch (error) { return error.code; } };
const sql = async (text) => (await db.query(text)).rows;
const one = async (who, text) => (await as(who, text))[0];
const section = (name) => console.log(`${name}: ok`);

// ---------------------------------------------------------------- Old data, then the upgrade
await db.exec(`insert into auth.users (id, email) values ${Object.entries(U).map(([k, id]) => `('${id}', '${k.toLowerCase()}@ecole.dz')`).join(",")};
insert into schools (id, name, slug, sessions_per_month) values (1, 'École Une', 'une', 4), (2, 'École Deux', 'deux', 4);
insert into teachers (id, school_id, full_name) values (1, 1, 'Prof Un'), (2, 1, 'Prof Deux');
insert into school_members (school_id, user_id, role, teacher_id, full_name, email) values (1, '${U.D}', 'director', null, 'Dir Un', 'd@ecole.dz'), (1, '${U.S}', 'secretaire', null, 'Sec', null), (1, '${U.T}', 'teacher', 1, 'T', null), (1, '${U.T2}', 'teacher', 2, 'T', null), (2, '${U.D2}', 'director', null, 'Dir Deux', null);
insert into courses (id, school_id, name, short_name, duration, price, billing, sessions_per_month) values
 (1, 1, 'Maths', 'M', '', 3000, 'monthly', null), (2, 1, 'Physique', 'P', '', 2500, 'monthly', 8), (3, 1, 'Compta', 'C', '3 mois', 20000, 'total', null), (4, 1, 'Anglais', 'A', '', 2000, 'monthly', 4), (5, 2, 'Maths', 'M', '', 3000, 'monthly', null);
insert into groups (id, school_id, name, course_id, teacher_id, capacity) values (1, 1, 'M-A', 1, 1, 30), (2, 1, 'M-B', 1, 2, 30), (3, 1, 'P-A', 2, 1, 30), (5, 2, 'X', 5, null, 30);
insert into students (id, school_id, full_name, phone) select g, 1, 'Élève ' || chr(64 + g), '0555 00 00 01' from generate_series(1, 20) g;
insert into students (id, school_id, full_name, phone) values (50, 2, 'Élève Autre', '0555 00 00 01');
insert into enrollments (id, school_id, student_id, course_id, group_id, enrolled_on, status, total, monthly_fee, ends_on) values
 (1, 1, 1, 1, 1, current_date - 90, 'En cours', 0, 3000, null),
 (2, 1, 2, 1, 1, current_date - 30, 'En cours', 0, 3000, null),              -- present long before its date
 (3, 1, 3, 1, 1, current_date - 90, 'Abandonné', 0, 2500, current_date - 60), -- closed
 (4, 1, 3, 1, 1, current_date - 20, 'En cours', 0, 3000, null),               -- the re-enrolment the audit found overbilled
 (5, 1, 4, 1, null, current_date - 90, 'En cours', 0, 3000, null),            -- out of its group
 (6, 1, 5, 2, 3, current_date - 90, 'Inscrit', 0, 2500, null),                -- eight sessions a month
 (7, 1, 6, 1, 1, current_date - 90, 'Inscrit', 0, 3000, null),                -- never came
 (8, 1, 7, 3, null, current_date - 90, 'En cours', 20000, null, null),
 (9, 1, 1, 1, 1, current_date - 5, 'Inscrit', 0, 3000, null),                 -- a double
 (10, 1, 8, 1, 1, current_date - 90, 'En cours', 0, 0, null);                 -- free
insert into group_students (school_id, group_id, student_id) values (1,1,1),(1,1,2),(1,1,3),(1,1,6),(1,3,5),(1,1,8);
insert into payments (school_id, enrollment_id, amount, method, month_no) values (1, 1, 3000, 'Espèces', 1), (1, 1, 1000, 'Espèces', 2), (1, 2, 20000, 'Espèces', 1), (1, 8, 5000, 'Espèces', null);
insert into attendance select 1, 1, s, current_date - 80 + d * 5, case when s = 2 and d in (3, 7) then 'E' when s = 1 and d < 2 then 'A' else 'P' end from unnest(array[1,2,3,8]) s, generate_series(0, 13) d;
insert into attendance select 1, 3, 5, current_date - 80 + d * 5, 'P' from generate_series(0, 9) d;
insert into attendance select 1, 2, 9, current_date - 50, 'P';
select setval(pg_get_serial_sequence('enrollments', 'id'), 100), setval(pg_get_serial_sequence('payments', 'id'), 100), setval(pg_get_serial_sequence('students', 'id'), 100), setval(pg_get_serial_sequence('groups', 'id'), 100), setval(pg_get_serial_sequence('courses', 'id'), 100), setval(pg_get_serial_sequence('schools', 'id'), 100);`);
const balances = "select enrollment_id, total, paid, balance, payment_status, months_due from enrollment_balances order by 1";
const before = await sql(balances);
assert.ok(new Set(before.map((row) => row.months_due)).size >= 4, "the old data is varied enough to prove something");
await run((file) => file >= "0056");
assert.deepEqual(await sql(balances), before, "the upgrade moves no balance");
await db.exec("select private.sync_enrollment(id) from enrollments");
assert.deepEqual(await sql(balances), before, "nor does the next recount");
assert.equal((await sql("select count(*)::int n from pg_proc where proname = 'months_due'"))[0].n, 0);
section("upgrade");

// ---------------------------------------------------------------- Helpers for the scenarios
await db.exec("alter table students disable trigger stamp_record"); // only to give names quickly below
let nextStudent = 200;
const student = async () => { const id = nextStudent++; await sql(`insert into students (id, school_id, full_name, phone) overriding system value values (${id}, 1, 'Élève Nouveau', '0555 00 00 01')`); return id; };
const enrol = async (studentId, { course = 1, group = 1, days = 0, fee = 3000, first = 0, who = "S" } = {}) =>
  Number((await one(who, `select create_enrollment(1, ${studentId}, ${course}, ${group ?? "null"}, private.today() - ${days}, 0, '', ${first}, 'Espèces', ${fee}) id`)).id);
// A register: the group's session `day` days from today, with this student's mark.
const session = (group, day, studentId, mark = "P") => sql(`insert into attendance values (1, ${group}, ${studentId}, private.today() + (${day}), '${mark}')`);
const bal = async (id) => (await sql(`select total, paid, balance, months_due, months_paid, sessions_used, sessions_paid from enrollment_balances where enrollment_id = ${id}`))[0];
const pay = (who, id, amount, ahead = 0) => `insert into payments (school_id, enrollment_id, amount, method, months_ahead) values (1, ${id}, ${amount}, 'Espèces', ${ahead}) returning id, month_no, month_to`;
// Groups of their own, so one scenario's sessions never count in another's.
const newGroup = async (course = 1, teacher = 1) => (await sql(`insert into groups (school_id, name, course_id, teacher_id, capacity) values (1, 'G' || nextval('groups_id_seq'), ${course}, ${teacher}, 30) returning id`))[0].id;

// ---------------------------------------------------------------- Months owed (0056)
{ // Re-enrolled in the same group: the old sessions are not billed again (HI-01).
  const [s, g] = [await student(), await newGroup()];
  const first = await enrol(s, { group: g, days: 60 });
  for (const d of [-59, -57, -55, -53, -51]) await session(g, d, s);
  assert.deepEqual([(await bal(first)).months_due, (await bal(first)).total], [2, 6000]);
  await as("S", `update enrollments set status = 'Abandonné' where id = ${first}`);
  const again = await enrol(s, { group: g, days: 10 });
  await session(g, -9, s); await session(g, -8, s);
  const now = await bal(again);
  assert.deepEqual([now.months_due, now.total, now.sessions_used], [1, 3000, 2], "only what came after the new enrolment");
  assert.equal((await bal(first)).total, 6000, "the old one keeps its debt");
}
{ // Change of group, then removal: the debt and the sessions already used stay (HI-02).
  const [s, a, b] = [await student(), await newGroup(), await newGroup()];
  const id = await enrol(s, { group: a, days: 30 });
  for (const d of [-29, -27, -25, -23, -21]) await session(a, d, s);
  await as("S", `update enrollments set group_id = ${b} where id = ${id}`);
  assert.deepEqual([(await bal(id)).total, (await bal(id)).sessions_used], [6000, 5], "nothing is forgotten");
  const other = await student();
  await session(a, 1, other);
  assert.equal((await bal(id)).sessions_used, 5, "the old group's next sessions do not count");
  for (const d of [1, 2, 3]) await session(b, d, s);
  assert.deepEqual([(await bal(id)).months_due, (await bal(id)).sessions_used], [2, 8], "month 2 is finished in the new group");
  await session(b, 4, s);
  assert.equal((await bal(id)).total, 9000, "then month 3 starts");
  await as("S", `update enrollments set group_id = null where id = ${id}`);
  await sql(`delete from group_students where student_id = ${s}`);
  assert.equal((await bal(id)).balance, 6000, "leaving every group keeps the debt; the sessions planned after today no longer count");
}
{ // A new price in the middle of a month counts from its date (HI-03).
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 40, who: "D" });
  for (const d of [-39, -37, -35, -33, -20, -18]) await session(g, d, s);       // month 2 since day -20
  const change = (who, from, dry, fee = 2000) => one(who, `select change_enrollment_fee(${id}, ${fee}, null, private.today() + (${from}), ${dry}) r`).then((row) => row.r);
  assert.deepEqual(await change("D", 0, true), { old_owed: 6000, new_owed: 6000 }, "both months had started");
  assert.deepEqual(await change("D", -25, true), { old_owed: 6000, new_owed: 5000 }, "month 2 started after that date");
  assert.deepEqual([(await bal(id)).total, (await sql(`select monthly_fee from enrollments where id = ${id}`))[0].monthly_fee], [6000, 3000], "asking changes nothing");
  assert.equal(await code("S", `select change_enrollment_fee(${id}, 3000, null, private.today() - 25, false)`), "42501", "the secretary cannot go back in time");
  assert.equal(await code("S", `select change_enrollment_fee(${id}, 100, null, private.today(), false)`), "42501", "nor set her own price");
  assert.equal(await code("T", `select change_enrollment_fee(${id}, 100, null, private.today(), true)`), "42501");
  assert.equal(await code("D2", `select change_enrollment_fee(${id}, 100, null, private.today(), true)`), "42501");
  assert.deepEqual(await change("D", 0, false), { old_owed: 6000, new_owed: 6000 });
  for (const d of [1, 2, 3]) await session(g, d, s);
  assert.equal((await bal(id)).total, 8000, "the next month is at the new price: 3000 + 3000 + 2000");
  assert.deepEqual(await change("D", -25, false, 2500), { old_owed: 8000, new_owed: 8000 }, "3000 + 2500 + 2500");
}
{ // A new number of sessions, by course.
  const course = Number((await one("D", "insert into courses (school_id, name, short_name, duration, price, billing, sessions_per_month) values (1, 'Chimie', 'Ch', '', 3000, 'monthly', 4) returning id")).id);
  const [s, g] = [await student(), await newGroup(course)];
  const id = await enrol(s, { course, group: g, days: 40 });
  for (const d of [-39, -37, -35, -33, -20, -18]) await session(g, d, s);
  const change = (who, from, dry, price = 3000, sessions = 2) => one(who, `select change_course_terms(${course}, ${price}, ${sessions}, private.today() + (${from}), ${dry}) r`).then((row) => row.r);
  assert.deepEqual(await change("D", 0, true), { students: 0, old_owed: 0, new_owed: 0 }, "from today: nobody's debt moves");
  assert.deepEqual(await change("D", -60, true), { students: 1, old_owed: 6000, new_owed: 9000 }, "from before: three months of two");
  assert.equal((await bal(id)).total, 6000, "asking changes nothing");
  assert.equal(await code("S", `select change_course_terms(${course}, 3000, 2, private.today(), true)`), "42501");
  assert.deepEqual(await change("D", 0, false, 4000), { students: 0, old_owed: 0, new_owed: 0 });
  for (const d of [1, 2, 3]) await session(g, d, s);
  const now = await bal(id);
  assert.deepEqual([now.months_due, now.total], [3, 9000], "4 + 4, then 2 a month, at the student's own price");
  await as("D", `update courses set sessions_per_month = null where id = ${course}`);
  await as("D", "update schools set sessions_per_month = 5 where id = 1");
  assert.equal((await sql(`select sessions from private.course_sessions where course_id = ${course} order by from_on desc limit 1`))[0].sessions, 5, "the school's own number follows too");
  assert.deepEqual((await sql(balances)).filter((row) => row.enrollment_id <= 10), before, "and rewrites no past month");
  await as("D", "update schools set sessions_per_month = 4 where id = 1");
}
{ // Closing and reopening (ME-01), and who may set the end date (ME-07).
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 40 });
  for (const d of [-39, -37]) await session(g, d, s);
  assert.equal(await code("S", `update enrollments set ends_on = private.today() - 30 where id = ${id}`), "42501", "not the secretary");
  await as("S", `update enrollments set status = 'Abandonné' where id = ${id}`);
  assert.ok((await sql(`select ends_on = private.today() ok from enrollments where id = ${id}`))[0].ok, "closing dates it");
  await as("D", `update enrollments set ends_on = private.today() - 30 where id = ${id}`);
  const other = await student();
  for (const d of [-20, -18, -16, -14, -12]) await session(g, d, other);
  assert.equal((await bal(id)).sessions_used, 2, "closed: nothing more counts");
  await as("S", `update enrollments set status = 'En cours' where id = ${id}`);
  assert.equal((await sql(`select ends_on from enrollments where id = ${id}`))[0].ends_on, null, "reopening clears the date");
  assert.deepEqual([(await bal(id)).sessions_used, (await bal(id)).months_due], [2, 1], "without the sessions held meanwhile");
  await session(g, 0, s);
  assert.equal((await bal(id)).sessions_used, 3, "and counts again from today");
  await as("S", `update enrollments set status = 'Terminé' where id = ${id}`);
  await as("S", `update enrollments set status = 'En cours' where id = ${id}`);
  assert.equal((await bal(id)).sessions_used, 3, "closed and reopened by mistake: nothing lost");
  assert.equal(await code("S", `insert into enrollments (school_id, student_id, course_id, total, monthly_fee, ends_on) values (1, ${other}, 1, 0, 3000, private.today())`), "42501");
  assert.equal(await code("D", `insert into enrollments (school_id, student_id, course_id, total) values (1, ${other}, 1, 5000)`), "42501", "a monthly course is not sold as a whole");
  assert.equal(await code("D", `insert into enrollments (school_id, student_id, course_id, total, monthly_fee) values (1, ${other}, 3, 0, 5000)`), "42501", "nor the other way");
}
{ // The enrolment date, the student and the course decide what is owed: not the secretary's to change.
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 40 });
  await as("S", `update enrollments set enrolled_on = private.today() - 41 where id = ${id}`); // a typing mistake, before any session
  for (const d of [-39, -37, -35, -33, -20]) await session(g, d, s);
  assert.equal((await bal(id)).total, 6000);
  assert.equal(await code("S", `update enrollments set enrolled_on = private.today() where id = ${id}`), "42501", "a debt is not erased by moving the date");
  assert.equal(await code("S", `update enrollments set student_id = ${await student()} where id = ${id}`), "42501", "nor by changing the student");
  assert.equal(await code("S", `update enrollments set course_id = 2, monthly_fee = 2500 where id = ${id}`), "42501", "nor the course");
  await as("S", `update enrollments set enrolled_on = private.today() - 41, notes = 'vu' where id = ${id}`); // the form sends the same date back
  await as("D", `update enrollments set enrolled_on = private.today() - 25 where id = ${id}`);
  assert.deepEqual([(await bal(id)).total, (await bal(id)).sessions_used], [3000, 1], "the director may correct it");
  // A group joined later keeps its own first day.
  const [late, h] = [await student(), await newGroup()];
  const loose = await enrol(late, { group: null, days: 40 });
  await session(h, -10, late);
  await as("S", `update enrollments set group_id = ${h} where id = ${loose}`);
  await as("D", `update enrollments set enrolled_on = private.today() - 41 where id = ${loose}`);
  assert.equal((await bal(loose)).sessions_used, 0, "a corrected date does not bill what was held before joining");
}
{ // Corrected registers, and what each role reads.
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 40 });
  await as("T", `insert into attendance values ${[0, 1, 2, 3, 4].map((d) => `(1, ${g}, ${s}, private.today() - ${d}, 'P')`).join(",")}`);
  assert.equal((await bal(id)).months_due, 2, "a teacher's register opens the month");
  await as("T", `update attendance set status = 'E' where student_id = ${s} and session_date = private.today() - 1`);
  assert.equal((await bal(id)).months_due, 1, "an excused session is given back");
  await as("D", `delete from attendance where student_id = ${s}`);
  assert.deepEqual([(await bal(id)).months_due, (await bal(id)).sessions_used], [1, 0]);
  assert.ok((await as("S", "select * from enrollment_months")).length > 0, "the office reads the months");
  for (const who of ["T", "D2", "V", "C"]) assert.equal((await as(who, "select * from enrollment_months")).length, 0, `${who} does not`);
  for (const text of ["insert into enrollment_months values (1, 1, 99, current_date, 0, 4, 0)", "update enrollment_months set amount = 0", "delete from enrollment_months"]) assert.equal(await code("D", text), "42501", "nobody writes them");
  for (const table of ["enrollment_periods", "enrollment_fees", "course_sessions", "group_periods", "classtra_team", "team_actions", "app_settings"]) assert.equal(await code("D", `select * from private.${table}`), "42501", `private.${table} is closed`);
  assert.equal(await code("D", "select private.sync_enrollment(1)"), "42501");
}
section("months owed");

// ---------------------------------------------------------------- Who was in the group that day
{
  const [here, late, gone, g] = [await student(), await student(), await student(), await newGroup()];
  const on = async (who, day) => (await as(who, `select student_id from group_members_on(${g}, private.today() + (${day})) order by 1`)).map((row) => Number(row.student_id));
  await enrol(here, { group: g, days: 20 }); await enrol(late, { group: g, days: 3 }); await enrol(gone, { group: g, days: 20 });
  await sql(`delete from group_students where student_id = ${gone}`);
  assert.deepEqual(await on("D", -10), [here, gone], "ten days ago: not yet the late one");
  assert.deepEqual(await on("T", -3), [here, late, gone], "the group's teacher asks too");
  assert.deepEqual(await on("S", 0), [here, late], "today: not the one who left");
  assert.deepEqual([await on("T2", 0), await on("D2", 0), await on("V", 0)], [[], [], []], "nobody else");
  assert.deepEqual((await as("D", "select student_id from group_members_on(1, private.today() - 85) order by 1")).map((row) => Number(row.student_id)), [1, 6, 8].concat(3).sort((a, b) => a - b), "members from before the upgrade, since their enrolment or first mark");
}
section("group members on a day");

// ---------------------------------------------------------------- Payments (0057)
{
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 40 });
  for (const d of [-39, -37, -35, -33, -31]) await session(g, d, s);            // 6000 owed
  assert.equal(await code("S", pay("S", id, 6001)), "CL010", "never above the debt");
  assert.deepEqual(await one("S", pay("S", id, 4000)).then(({ month_no, month_to }) => [month_no, month_to]), [1, 2], "4000 settles month 1 and starts month 2");
  assert.equal(await code("D", pay("D", id, 4000)), "CL010", "a second desk cannot take the same debt, not even the director");
  assert.deepEqual(await one("S", pay("S", id, 2000)).then(({ month_no, month_to }) => [month_no, month_to]), [2, 2]);
  assert.equal(await code("S", pay("S", id, 1)), "CL010", "all paid");
  assert.equal(await code("S", pay("S", id, 6001, 2)), "CL010");
  const ahead = await one("S", pay("S", id, 4000, 2));
  assert.deepEqual([ahead.month_no, ahead.month_to], [3, 4], "months ahead are numbered on");
  assert.equal(await code("S", pay("S", id, 2001, 1)), "CL010", "a month begun ahead only needs its rest");
  const now = await bal(id);
  assert.deepEqual([now.months_paid, now.sessions_paid, now.sessions_used], [3, 12, 5], "three months fully paid, twelve sessions, five used");
  assert.equal(await code("D", `update payments set amount = 6001, months_ahead = 2, change_reason = 'Erreur de saisie' where id = ${ahead.id}`), "CL010", "an edit has the same limit");
  await as("D", `update payments set amount = 6000, change_reason = 'Erreur de saisie' where id = ${ahead.id}`);
  assert.deepEqual(await one("D", `select month_no, month_to, status, history -> 0 ->> 'enrollment_id' was, history -> 0 ->> 'month_no' was_month from payments where id = ${ahead.id}`), { month_no: 3, month_to: 4, status: "edited", was: String(id), was_month: "3" }, "the history keeps the old enrolment and month (LO-07)");
  assert.equal(await code("S", `insert into payments (school_id, enrollment_id, amount, method, paid_on) values (1, 8, 100, 'Espèces', private.today() + 1)`), "23514", "not dated tomorrow (LO-15)");
  await as("S", `update enrollments set status = 'Terminé' where id = ${id}`);
  assert.equal(await code("S", pay("S", id, 100, 1)), "CL010", "no month ahead once closed (LO-14)");
  // A course paid as a whole: what is left, months ahead or not.
  assert.equal(await code("S", pay("S", 8, 15001, 5)), "CL010");
  assert.deepEqual(await one("S", pay("S", 8, 14000)).then(({ month_no, month_to }) => [month_no, month_to]), [null, null]);
  // Two payments in one request count one after the other.
  const [s2, id2] = await student().then(async (n) => [n, await enrol(n, { group: g })]);
  assert.equal(await code("S", `insert into payments (school_id, enrollment_id, amount, method) values (1, ${id2}, 2000, 'Espèces'), (1, ${id2}, 2000, 'Espèces')`), "CL010");
  assert.equal((await bal(id2)).paid, 0, "and nothing is kept");
  await as("S", `insert into payments (school_id, enrollment_id, amount, method, months_ahead) values (1, ${id2}, 3000, 'Espèces', 0), (1, ${id2}, 3000, 'Espèces', 1)`);
  assert.equal((await bal(id2)).paid, 6000, "one due and one ahead, as the multiple payment form sends them");
  // The first payment of an enrolment.
  assert.equal(await code("S", `select create_enrollment(1, ${await student()}, 1, ${g}, private.today(), 0, '', 3001, 'Espèces', 3000)`), "CL010");
  const future = await enrol(await student(), { group: g, days: -10, first: 3000 });
  assert.ok((await sql(`select paid_on = private.today() ok from payments where enrollment_id = ${future}`))[0].ok, "an enrolment starting later is paid today");
  // Another school learns nothing, not even the amount owed.
  await assert.rejects(as("D2", pay("D2", id2, 999999)), (error) => error.code === "42501" && !/\d{3}/.test(error.message));
  // What the browser may not send.
  const forged = await one("S", `insert into payments (school_id, enrollment_id, amount, method, status, history, months_ahead) values (1, ${id2}, 3000, 'Espèces', 'deleted', '[{"action":"x"}]', 1) returning status, history`);
  assert.deepEqual(forged, { status: "ok", history: [] }, "status and history are the database's");
}
section("payment limits");

// ---------------------------------------------------------------- Refunds
{
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g });
  const payment = (await one("S", pay("S", id, 3000))).id;
  const refund = (who, amount, reason = "Annulation du cours", of = payment, method = "Virement") => `select refund_payment(${of}, ${amount}, '${reason}', '${method}') id`;
  for (const who of ["S", "T", "D2", "V"]) assert.equal(await code(who, refund(who, 100)), "42501", `${who} cannot refund`);
  assert.equal(await code("D", refund("D", 100, "non")), "CL017", "a reason");
  assert.equal(await code("D", refund("D", 0)), "23514");
  assert.equal(await code("D", refund("D", -500)), "23514");
  assert.equal(await code("D", refund("D", 3001)), "CL018", "never more than the payment");
  const part = (await one("D", refund("D", 1000))).id;
  const line = await one("D", `select amount, status, refund_of, refund_reason, paid_on = private.today() today, recorded_by_name from payments where id = ${part}`);
  assert.deepEqual(line, { amount: -1000, status: "refund", refund_of: payment, refund_reason: "Annulation du cours", today: true, recorded_by_name: "Dir Un" });
  assert.deepEqual(await one("D", `select amount, status from payments where id = ${payment}`), { amount: 3000, status: "ok" }, "the payment does not change");
  assert.deepEqual([(await bal(id)).paid, (await bal(id)).balance, (await bal(id)).months_paid], [2000, 1000, 0], "the balance does");
  assert.equal(await code("D", refund("D", 2001)), "CL018", "a second refund: only the rest");
  const why = "change_reason = 'Erreur de saisie'";
  assert.equal(await code("D", `update payments set status = 'deleted', ${why} where id = ${payment}`), "CL019");
  assert.equal(await code("D", `update payments set amount = 999, ${why} where id = ${payment}`), "CL019");
  assert.equal(await code("D", `update payments set enrollment_id = 8, ${why} where id = ${payment}`), "CL019", "nor moved away from its refund");
  await as("D", `update payments set amount = 1000, ${why} where id = ${payment}`);
  assert.equal(await code("D", `update payments set amount = -1, ${why} where id = ${part}`), "42501", "a refund is not edited");
  assert.equal(await code("D", refund("D", 100, "Encore une fois", part)), "42501", "nor refunded");
  assert.equal(await code("D", `update payments set status = 'deleted' where id = ${part}`), "CL017", "deleting it needs a reason");
  await as("D", `update payments set status = 'deleted', ${why} where id = ${part}`);
  assert.equal((await bal(id)).paid, 1000, "and gives the money back to the balance");
  await one("D", refund("D", 1000));
  assert.equal((await bal(id)).paid, 0, "a full refund");
  assert.equal(await code("D", refund("D", 1)), "CL018");
  for (const row of [`-500, 'refund', ${payment}`, `-500, 'ok', ${payment}`]) assert.equal(await code("D", `insert into payments (school_id, enrollment_id, method, amount, status, refund_of) values (1, ${id}, 'Espèces', ${row})`), "42501", "only through refund_payment");
  assert.notEqual(await code("D", `insert into payments (school_id, enrollment_id, method, amount) values (1, ${id}, 'Espèces', -500)`), null, "no negative payment");
  assert.ok((await as("D", `select 1 from activity_log where table_name = 'payments' and new_row ->> 'refund_of' = '${payment}'`)).length >= 2, "the journal has them");
}
section("refunds");

// ---------------------------------------------------------------- One running enrolment per course (0058)
{
  const [s, g] = [await student(), await newGroup()];
  const first = await enrol(s, { group: g });
  const again = `select create_enrollment(1, ${s}, 1, ${g}, private.today(), 0, '', 0, 'Espèces', 3000)`;
  assert.equal(await code("S", again), "CL020");
  assert.equal(await code("D", again), "CL020");
  await enrol(s, { course: 4, group: null, fee: 2000 }); // another course is fine
  await as("S", `update enrollments set status = 'Terminé' where id = ${first}`);
  const second = await enrol(s, { group: g });
  assert.equal(await code("S", `update enrollments set status = 'En cours' where id = ${first}`), "CL020", "not reopened beside the new one");
  await as("S", `update enrollments set status = 'En cours' where id = ${second}`);
  // Doubles from before (1 and 9) stay, still work, and are listed.
  await as("S", "update enrollments set notes = 'vu' where id = 9");
  await as("S", "insert into payments (school_id, enrollment_id, amount, method) values (1, 9, 100, 'Espèces')");
  const listed = await sql(fs.readFileSync(new URL("../duplicates.sql", import.meta.url), "utf8"));
  assert.deepEqual(listed.map((row) => [Number(row.ecole_id), row.etudiant, Number(row.inscriptions)]), [[1, "Élève A", 2]]);
}
section("one enrolment per course");

// ---------------------------------------------------------------- The Classtra team (0059)
{
  const calls = { team_overview: "", team_set_order_status: "1, 'payé'", team_set_order_notes: "1, 'x'", team_set_pack_status: "1, 'payé', null", team_set_request_status: "1, 'fait'", team_cancel_deletion: "1", team_extend_school: "1, 'monthly'" };
  for (const who of ["D", "S", "T", "V", "C"]) {
    assert.equal((await one(who, "select is_classtra_team() r")).r, false, `${who} is not in the team`);
    for (const [name, args] of Object.entries(calls)) assert.equal(await code(who, `select ${name}(${args})`), "42501", `${who}: ${name}`);
    assert.equal(await code(who, `insert into private.classtra_team (user_id) values ('${U[who]}')`), "42501", "nobody adds themselves");
  }
  for (const name of ["is_classtra_team", ...Object.keys(calls)]) assert.equal(await code("anon", `select ${name}(${calls[name] ?? ""})`), "42501", `visitor: ${name}`);

  await sql(`insert into private.classtra_team (user_id) values ('${U.C}')`); // the only way in: the SQL editor
  assert.equal((await one("C", "select is_classtra_team() r")).r, true);
  await db.exec(`insert into schools (id, name, slug, is_demo) values (3, 'Démo', 'demo', true);
   insert into orders (school_name, wilaya, director_name, email, phone, plan, billing, user_id) values ('Nouvelle', 'Oran', 'Nadia', 'v@ecole.dz', '0555000009', 'standard', 'monthly', '${U.V}');
   update schools set student_limit = 500, billing = 'trial', paid_until = private.today() - 2 where id = 1;
   insert into student_packs (school_id, pack) values (1, 500), (2, 1000); insert into student_packs (school_id, on_quote) values (1, true), (3, true);`);
  await as("D", "insert into school_requests (school_id, kind) values (1, 'close_school')");
  const view = (await one("C", "select team_overview() r")).r;
  assert.deepEqual([view.orders.length, view.packs.length, view.requests.length, view.schools.map((x) => x.id)], [1, 3, 1, [1, 2]], "without the demo; the soonest end first");
  assert.deepEqual(Object.keys(view.orders[0]).sort(), "billing created_at director_name email extra_on_quote extra_students id notes phone renews_school_id school_id school_name school_type status wilaya".split(" "), "no user_id, no address hash");
  assert.deepEqual(Object.keys(view.schools[0]).sort(), "billing delete_after director_name email id name paid_until phone student_limit students".split(" "));
  assert.deepEqual([view.schools[0].director_name, view.schools[0].students], ["Dir Un", (await sql("select count(*)::int n from students where school_id = 1"))[0].n]);

  const order = view.orders[0].id;
  await as("C", `select team_set_order_notes(${order}, ' Rappeler lundi ')`);
  await as("C", `select team_set_order_status(${order}, 'contacté')`);
  assert.equal(await code("C", `select team_set_order_status(${order}, 'nouveau')`), "22023");
  await as("C", `select team_set_order_status(${order}, 'payé')`);
  assert.equal(await code("C", `select team_set_order_status(${order}, 'payé')`), "22023", "a second click does nothing");
  assert.equal((await sql("select count(*)::int n from schools where name = 'Nouvelle'"))[0].n, 1, "one school opened");
  const opened = (await sql("select id from schools where name = 'Nouvelle'"))[0].id;
  await db.exec(`insert into orders (school_name, wilaya, director_name, email, phone, plan, billing, renews_school_id) values ('Nouvelle', 'Oran', 'Nadia', 'v@ecole.dz', '0555000009', 'standard', 'monthly', ${opened})`);
  const renewal = (await sql("select max(id) id from orders"))[0].id;
  await as("C", `select team_set_order_status(${renewal}, 'payé')`);
  await code("C", `select team_set_order_status(${renewal}, 'payé')`);
  assert.ok((await sql(`select paid_until = (private.today() + interval '1 month')::date + interval '1 month' ok from schools where id = ${opened}`))[0].ok, "one month added, once");

  const packs = Object.fromEntries((await sql("select id, school_id || '-' || coalesce(pack::text, 'devis') k from student_packs")).map((row) => [row.k, row.id]));
  const limit = async (id) => (await sql(`select student_limit from schools where id = ${id}`))[0].student_limit;
  await as("C", `select team_set_pack_status(${packs["1-500"]}, 'payé', null)`);
  assert.equal(await limit(1), 1000);
  assert.equal(await code("C", `select team_set_pack_status(${packs["1-500"]}, 'payé', null)`), "22023", "counted once");
  assert.equal(await code("C", `select team_set_pack_status(${packs["1-devis"]}, 'payé', null)`), "22023", "a quote needs its number of students");
  assert.equal(await code("C", `select team_set_pack_status(${packs["1-devis"]}, 'payé', -5)`), "22023");
  await as("C", `select team_set_pack_status(${packs["1-devis"]}, 'payé', 2500)`);
  assert.equal(await limit(1), 3500);
  await as("C", `select team_set_pack_status(${packs["2-1000"]}, 'payé', null)`);
  assert.equal(await limit(2), null, "a school without a limit stays without one");

  assert.equal(await code("C", "select team_extend_school(1, 'trial')"), "22023");
  assert.equal(await code("C", "select team_extend_school(3, 'monthly')"), "22023", "not the demo");
  await as("C", "select team_extend_school(1, 'semester')");
  assert.deepEqual((await sql("select billing, paid_until = private.today() + interval '6 months' ok from schools where id = 1"))[0], { billing: "semester", ok: true }, "a lapsed school pays from today");

  const writes = () => code("S", "update students set phone = '0555 00 00 02' where id = 1").then(async () => (await as("S", "update students set phone = '0555 00 00 03' where id = 1 returning id")).length === 1);
  await as("C", `select team_set_request_status(${view.requests[0].id}, 'fait')`);
  assert.equal(await writes(), false, "closing makes the school read-only");
  assert.equal(await code("D", refundOfAny()), "42501", "refunds included");
  await as("C", "select team_cancel_deletion(1)");
  assert.equal(await writes(), true, "cancelling lets it write again");
  // RI-08: the purge asks again, and once begun nobody cancels.
  const begin = async () => { await db.exec("set role service_role"); try { return (await sql("select begin_school_purge(2) r"))[0].r; } finally { await db.exec("reset role"); } };
  assert.equal(await begin(), false, "not due: not begun");
  await sql("update schools set delete_after = private.today() where id = 2");
  assert.equal(await begin(), true);
  assert.equal(await code("C", "select team_cancel_deletion(2)"), "22023", "too late");
  assert.equal(await code("D", "select begin_school_purge(1)"), "42501");
  const trace = await sql("select actor_email, action, count(*)::int n from private.team_actions group by 1, 2 order by 2");
  assert.deepEqual(trace.map((row) => `${row.action} ${row.n}`), ["cancel_deletion 1", "extend_school 1", "order_notes 1", "order_status 3", "pack_status 3", "request_status 1"], "one line per action done, none for those refused");
  assert.ok(trace.every((row) => row.actor_email === "c@ecole.dz"));
}
function refundOfAny() { return "select refund_payment((select min(id) from payments where status = 'ok'), 1, 'Raison valable', 'Espèces')"; }
section("classtra team");

// ---------------------------------------------------------------- Smaller points (0060)
{
  // Members only by invitation (LO-09).
  assert.equal(await code("D", `insert into school_members (school_id, user_id, role) values (1, '${U.V}', 'secretaire')`), "42501");
  assert.equal(await code("D", `update school_members set user_id = '${U.C}' where user_id = '${U.S}'`), "42501", "nor by swapping a login");
  await as("D", `update school_members set full_name = 'Sec Renommée' where user_id = '${U.S}'`);
  const service = async (text) => { await db.exec("set role service_role"); try { return (await db.query(text)).rows; } finally { await db.exec("reset role"); } };
  const add = (actor) => `select add_invited_member('${U[actor]}', 1, '${U.C}', 'secretaire', 'c@ecole.dz', ' Chafik ', null)`;
  assert.equal(await code("D", add("D")), "42501", "not from the app");
  for (const actor of ["S", "D2"]) await assert.rejects(service(add(actor)), (error) => error.code === "42501", `invited by ${actor}`);
  await service(add("D"));
  assert.deepEqual(await one("D", `select full_name, role from school_members where user_id = '${U.C}'`), { full_name: "Chafik", role: "secretaire" });
  assert.equal((await as("D", "select actor_name from activity_log where table_name = 'school_members' and action = 'INSERT' order by id desc limit 1"))[0].actor_name, "Dir Un", "the journal says who invited");
  assert.equal((await as("D", `delete from school_members where user_id = '${U.C}' returning 1`)).length, 1, "the director still removes");
  const claims = []; for (let i = 0; i < 4; i++) claims.push((await service(`select claim_invite(1, '${U.D}', 3) r`))[0].r);
  assert.deepEqual(claims, [true, true, true, false], "the invitation cap");
  await assert.rejects(service("select 1 from private.classtra_team"), (error) => error.code === "42501");
  // A note's author (LO-08), the journal of a teacher's share (LO-06), "Ajouté par" on teachers.
  const note = await one("S", `insert into student_notes (school_id, student_id, body, author_id) values (1, 1, 'Appel', '${U.D}') returning id, author_id`);
  assert.equal(note.author_id, U.S, "the one who writes it, whatever is sent");
  await as("D", "update teachers set pay_mode = 'percent', revenue_share = 40 where id = 1");
  assert.equal((await as("D", "select new_row ->> 'revenue_share' v from activity_log where table_name = 'teachers' order by id desc limit 1"))[0].v, "40");
  await as("D", "select created_by_name, updated_at, updated_by_name from teachers");
  assert.equal(await code("S", "select revenue_share from teachers"), "42501", "pay stays hidden");
  assert.equal(await code("D", "insert into storage.objects (bucket_id, name) values ('teacher-documents', '1/1/a?b.pdf')"), "42501", "a name that would break the backup");
  assert.equal(await code("D", "insert into storage.objects (bucket_id, name) values ('teacher-documents', '1/1/cv.pdf')"), null);
  // Orders: the address is keyed, and forgotten after a day (LO-16).
  const order = (email) => `select place_order('École Test', 'Centre', 'Alger', 'Ahmed', '${email}', '0555112233', 'standard', 'monthly') id`;
  await db.exec(`set request.headers = '{"cf-connecting-ip": "41.100.1.2"}'`);
  const placed = (await one("anon", order("ip@ecole.dz"))).id;
  await db.exec("reset request.headers");
  const hash = async () => (await sql(`select ip_hash, ip_hash = md5('41.100.1.2') or ip_hash = encode(sha256('41.100.1.2'), 'hex') guessable from orders where id = ${placed}`))[0];
  assert.match((await hash()).ip_hash, /^[0-9a-f]{64}$/); assert.equal((await hash()).guessable, false);
  await db.exec("select private.forget_old_ips()"); assert.ok((await hash()).ip_hash, "kept for the day");
  await db.exec(`update orders set created_at = now() - interval '25 hours' where id = ${placed}; select private.forget_old_ips()`);
  assert.equal((await hash()).ip_hash, null, "then erased");
  // A flood of anonymous orders stops the anonymous only (RI-06).
  await db.exec("insert into orders (school_name, wilaya, director_name, email, phone, plan, billing) select 'Flood', 'Alger', 'Flood', 'f' || g || '@x.dz', '0555000000', 'standard', 'monthly' from generate_series(1, 300) g");
  assert.equal(await code("anon", order("vrai@ecole.dz")), "53400");
  assert.equal(await code("D", order("vrai@ecole.dz")), null, "someone signed in still orders");
}
section("small points");

// ---------------------------------------------------------------- Sessions (0061)
await db.exec("update schools set delete_after = null where id = 2");
const addSession = (who, group, day, extra = "") => one(who, `insert into sessions (school_id, group_id, session_date, extra, start_time, end_time${extra ? ", " + extra.split("=")[0] : ""}) values (1, ${group}, private.today() + (${day}), true, '18:00', '19:30'${extra ? ", " + extra.split("=")[1] : ""}) returning id`).then((row) => Number(row.id));
const markSlot = (who, group, day, studentId, slot) => `insert into attendance (school_id, group_id, student_id, session_date, status, slot) values (1, ${group}, ${studentId}, private.today() + (${day}), 'P', ${slot})`;
const held = async (group) => (await as("D", `select count(*)::int n from group_sessions where group_id = ${group}`))[0].n;
{ // Cancelled: nobody uses it up, the teacher is not paid for it; restored: everything is back.
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 20 });
  for (const d of [-10, -8, -6, -4, -2]) await session(g, d, s);
  assert.equal((await bal(id)).total, 6000);
  const cancel = Number((await one("S", `insert into sessions (school_id, group_id, session_date, cancelled, reason) values (1, ${g}, private.today() - 2, true, 'Prof malade') returning id`)).id);
  assert.deepEqual([(await bal(id)).total, (await bal(id)).sessions_used, await held(g)], [3000, 4, 4]);
  assert.equal((await as("D", `select sessions from attendance_stats where student_id = ${s}`))[0].sessions, 4);
  assert.equal(await code("S", `update attendance set status = 'A' where group_id = ${g} and session_date = private.today() - 2`), "CL021");
  assert.equal(await code("S", `update sessions set session_date = private.today() where id = ${cancel}`), "23514", "the timetable's own session keeps its date");
  await as("S", `update sessions set cancelled = false where id = ${cancel}`);
  assert.deepEqual([(await bal(id)).total, await held(g)], [6000, 5], "restored with its marks");
  // Two sessions in one day are two.
  const extra = await addSession("S", g, -2);
  assert.equal(await code("S", markSlot("S", g, -2, s, extra)), null);
  assert.deepEqual([(await bal(id)).sessions_used, await held(g)], [6, 6]);
  assert.equal(await code("S", markSlot("S", g, -1, s, extra)), "CL023", "not on another day");
  await as("S", `update sessions set session_date = private.today() - 1 where id = ${extra}`);
  assert.equal((await sql(`select session_date = private.today() - 1 ok from attendance where slot = ${extra}`))[0].ok, true, "the marks follow");
  await as("S", `delete from sessions where id = ${extra}`);
  assert.deepEqual([(await bal(id)).sessions_used, await held(g)], [5, 5], "deleted with its marks");
  // Who may.
  for (const who of ["T", "D2", "V"]) assert.equal(await code(who, `insert into sessions (school_id, group_id, session_date, cancelled) values (1, ${g}, private.today(), true)`), "42501", who);
  assert.equal(await code("D2", `insert into sessions (school_id, group_id, session_date, cancelled) values (2, ${g}, private.today(), true)`), "23503", "another school's group");
}
{ // A stand-in marks the session they give, not the group's others.
  const [s, g] = [await student(), await newGroup(1, 1)];
  await enrol(s, { group: g, days: 5 });
  assert.equal(await code("T2", markSlot("T2", g, 0, s, 0)), "42501");
  const extra = await addSession("S", g, 0, "teacher_id=2");
  assert.equal((await as("T2", `select id from groups where id = ${g}`)).length, 1);
  assert.equal((await as("T2", `select * from group_roster(${g})`)).length, 1);
  assert.equal(await code("T2", markSlot("T2", g, 0, s, 0)), "42501", "the group's own session is not theirs");
  assert.equal(await code("T2", markSlot("T2", g, 0, s, extra)), null);
  assert.equal((await as("T", "select id from sessions where id = " + extra)).length, 1, "the group's teacher sees it");
  await sql(`update sessions set session_date = private.today() - 9 where id = ${extra}`);
  assert.equal((await as("T2", `select id from groups where id = ${g}`)).length, 0, "and no longer after a week");
}
section("sessions");

// ---------------------------------------------------------------- Deletions (0061)
{
  const income = async () => Number((await sql("select sum(amount) n from payments where status <> 'deleted' and school_id = 1"))[0].n);
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 20 });
  await session(g, -3, s);
  assert.equal(await code("D", `select delete_student(${s})`), "CL022", "still owes");
  await as("S", `update enrollments set status = 'Abandonné' where id = ${id}`);
  assert.equal(await code("D", `select delete_student(${s})`), "CL022", "dropping out does not erase the debt");
  await as("S", pay("S", id, 3000));
  for (const who of ["S", "T", "D2", "V"]) assert.equal(await code(who, `select delete_student(${s})`), "42501", who);
  assert.equal(await code("anon", `select delete_student(${s})`), "42501");
  await as("S", `insert into student_notes (school_id, student_id, body) values (1, ${s}, 'privé')`);
  const before = await income();
  assert.equal((await one("D", `select delete_student(${s}) r`)).r, "hidden");
  assert.equal(await income(), before, "the income stays");
  const row = (await sql(`select full_name, phone, deleted_at from students where id = ${s}`))[0];
  assert.deepEqual([row.full_name, row.phone, row.deleted_at !== null], ["Élève Nouveau", null, true], "the name stays for the receipts, nothing else");
  assert.equal((await sql(`select count(*)::int n from student_notes where student_id = ${s}`))[0].n, 0);
  assert.equal(await code("S", `select create_enrollment(1, ${s}, 1, null, private.today(), 0, '', 0, 'Espèces', 3000)`), "CL023");
  assert.equal(await code("D", `select delete_student(${s})`), "42501", "only once");
  const empty = await student();
  assert.equal((await one("D", `select delete_student(${empty}) r`)).r, "deleted");
  assert.equal(await code("D", `update students set deleted_at = now() where id = 1`), "42501", "no direct way");
}
{ // A group.
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 20 });
  for (const d of [-9, -7, -5]) await session(g, d, s);
  const owed = await bal(id);
  assert.equal(await code("S", `select delete_group(${g})`), "42501");
  assert.equal(await code("D2", `select delete_group(${g})`), "42501");
  assert.equal((await one("D", `select delete_group(${g}) r`)).r, "hidden");
  assert.deepEqual([await bal(id), await held(g)], [owed, 3], "debts and sessions given do not move");
  const other = await student();
  assert.equal(await code("S", `select create_enrollment(1, ${other}, 1, ${g}, private.today(), 0, '', 0, 'Espèces', 3000)`), "CL023");
  assert.equal(await code("S", `insert into sessions (school_id, group_id, session_date, cancelled) values (1, ${g}, private.today(), true)`), "CL023");
  assert.equal(await code("S", markSlot("S", g, 0, s, 0)), "CL023");
  assert.equal((await one("D", `select delete_group(${await newGroup()}) r`)).r, "deleted");
}
{ // An enrolment.
  const [s, g] = [await student(), await newGroup()];
  const id = await enrol(s, { group: g, days: 5, first: 1000 });
  assert.equal(await code("S", `select delete_enrollment(${id})`), "42501");
  assert.equal(await code("D", `select delete_enrollment(${id})`), "CL024", "the money first");
  const paid = (await sql(`select id from payments where enrollment_id = ${id}`))[0].id;
  await db.exec(`update payments set status = 'deleted' where id = ${paid}`);
  assert.equal((await one("D", `select delete_enrollment(${id}) r`)).r, "hidden", "its payments stay in the history");
  assert.equal((await sql(`select count(*)::int n from group_students where student_id = ${s}`))[0].n, 0, "the seat is free");
  const again = await enrol(s, { group: g });
  assert.equal((await one("D", `select delete_enrollment(${again}) r`)).r, "deleted");
}
section("deletions");

// ---------------------------------------------------------------- Teachers' payments (0061)
{
  const paid = (who, amount = 5000, on = "private.today()", school = 1) => `insert into teacher_payments (school_id, teacher_id, month, amount, paid_on, method, note) values (${school}, 1, '2026-12', ${amount}, ${on}, 'Espèces', 'avance') returning id`;
  assert.equal(await code("D", paid("D")), null);
  for (const who of ["S", "T", "D2", "V"]) assert.equal(await code(who, paid(who)), "42501", who);
  assert.equal((await as("S", "select * from teacher_payments")).length + (await as("T", "select * from teacher_payments")).length + (await as("D2", "select * from teacher_payments")).length, 0, "the director only");
  assert.equal(await code("D", paid("D", 0)), "23514"); assert.equal(await code("D", paid("D", 1, "private.today() + 1")), "23514");
  assert.equal(await code("D2", paid("D2", 1, "private.today()", 2)), "23503", "another school's teacher");
  assert.equal(await code("D", "update teacher_payments set amount = 6000"), null);
  assert.equal(await code("D", "delete from teachers where id = 1"), "CL025");
  assert.equal((await as("D", "select changed from activity_log where table_name = 'teacher_payments' and action = 'UPDATE'")).length, 1);
}
section("teacher payments");

// ---------------------------------------------------------------- A school goes whole
await db.exec("update schools set delete_after = private.today() where id = 1");
await sql("select * from purge_school(1)");
for (const table of ["public.enrollment_months", "private.enrollment_periods", "private.enrollment_fees", "private.course_sessions", "private.group_periods", "public.payments", "public.sessions", "public.teacher_payments"]) {
  const left = (await sql(`select count(*)::int n from ${table} ${table.endsWith("course_sessions") ? "where course_id <> 5" : ""}`))[0].n;
  assert.equal(left, 0, `${table} is emptied with the school`);
}
section("purge");
await sql(fs.readFileSync(new URL("../renewals.sql", import.meta.url), "utf8")); // still runs
const live = await sql(fs.readFileSync(new URL("verify_live.sql", import.meta.url), "utf8"));
assert.deepEqual(live.filter((row) => row.status !== "OK"), [], "verify_live.sql: every row OK");
section("sql files");
