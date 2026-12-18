// Access-rule checks: runs the migration + seed in an in-memory Postgres and verifies what each role can see and do.
// Run: pnpm test:db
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
grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`);
// Supabase grants table privileges to authenticated as each table is created; RLS does the filtering.
// Default privileges (not a grant after the fact) so the column revokes in the migrations still count.
await db.exec(`alter default privileges in schema public grant all on tables to authenticated; alter default privileges in schema public grant usage, select on sequences to authenticated;`);
const migrations = new URL("../migrations/", import.meta.url);
for (const file of fs.readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) await db.exec(fs.readFileSync(new URL(file, migrations), "utf8"));
await db.exec(fs.readFileSync(new URL("../seed.sql", import.meta.url), "utf8"));
const U = { D: "00000000-0000-0000-0000-00000000000d", S: "00000000-0000-0000-0000-00000000000s".replace("s","5"), T: "00000000-0000-0000-0000-00000000000e", D2: "00000000-0000-0000-0000-0000000000d2", X: "00000000-0000-0000-0000-0000000000de", O: "00000000-0000-0000-0000-0000000000a0" , N: "00000000-0000-0000-0000-0000000000a1" , L: "00000000-0000-0000-0000-0000000000a2" , U: "00000000-0000-0000-0000-0000000000a3", Y: "00000000-0000-0000-0000-0000000000a4", TR: "00000000-0000-0000-0000-0000000000b1", TU: "00000000-0000-0000-0000-0000000000b2", TP: "00000000-0000-0000-0000-0000000000b3", TQ: "00000000-0000-0000-0000-0000000000b4" };
await db.exec(`insert into auth.users values ('${U.D}'),('${U.S}'),('${U.T}'),('${U.D2}');
insert into schools (id, name, slug) values (2, 'Autre École', 'autre-ecole');
insert into courses (school_id, name, short_name, duration, price) values (2, 'Anglais', 'Anglais', '3 mois', 30000);
insert into students (school_id, full_name, phone) values (2, 'Élève Autre', '0000');
insert into school_members (school_id, user_id, role, teacher_id) values
 (1, '${U.D}', 'director', null), (1, '${U.S}', 'secretaire', null), (1, '${U.T}', 'teacher', 2), (2, '${U.D2}', 'director', null);`);
const as = async (who, sql) => { await db.exec(`reset role; set test.uid = '${U[who]}'; set role authenticated;`); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
const count = async (who, t) => Number((await as(who, `select count(*)::int n from ${t}`))[0].n);
const fails = async (who, sql) => { try { await as(who, sql); return false; } catch { return true; } };
const tables = ["schools","school_members","teachers","courses","groups","students","enrollments","payments","attendance","enrollment_balances"];

assert.equal(await count("D", "students"), 18);
assert.equal(await count("S", "payments"), 15);
assert.equal(await count("S", "teachers"), 5);
assert.equal(await count("T", "students"), 0, "teacher must not see students");
assert.equal(await count("T", "payments"), 0, "teacher must not see payments");
assert.equal(await count("T", "courses"), 5);
assert.deepEqual((await as("T", "select name from groups")).map(r => r.name), ["Web Frontend — Soir"], "teacher sees only own group");
assert.equal(await count("T", "teachers"), 1, "teacher sees only self");
assert.equal(await count("D2", "students"), 1, "other school sees only its own student");
assert.equal(await count("S", "school_members"), 1, "secretaire sees only own membership");
assert.equal(await count("D", "school_members"), 3);

assert.ok(!(await fails("S", "insert into students (school_id, full_name, phone) values (1, 'Nouveau', '0555')")), "secretaire can add student");
assert.ok(await fails("S", "insert into students (school_id, full_name, phone) values (2, 'Intrus', '0555')"), "secretaire cannot write to another school");
assert.ok(await fails("S", `insert into school_members (school_id, user_id, role) values (1, '${U.S}', 'director')`), "secretaire cannot promote self");
assert.ok(await fails("S", "insert into teachers (school_id, full_name) values (1, 'X')"), "secretaire cannot add teachers");
assert.ok(await fails("T", "insert into students (school_id, full_name, phone) values (1, 'X', '0')"), "teacher cannot add students");
assert.equal((await as("T", "update groups set room = 'hack' returning id")).length, 0, "teacher cannot edit groups");
assert.equal((await as("D2", "delete from students where school_id = 1 returning id")).length, 0, "other director cannot delete school 1 data");
const otherCourse = (await db.query("select id from courses where school_id = 2")).rows[0].id;
assert.ok(await fails("D", `insert into groups (school_id, name, course_id) values (1, 'cross', ${otherCourse})`), "cannot link to another school's course");
assert.ok(await fails("D", `insert into school_members (school_id, user_id, role) values (1, '${U.D2}', 'teacher')`), "teacher role requires teacher_id");

// Payments: secretaire records, only director changes or deletes.
assert.ok(!(await fails("S", "insert into payments (school_id, enrollment_id, amount, method) values (1, 3, 1000, 'Espèces')")), "secretaire can record payment");
assert.ok(await fails("S", "delete from payments"), "secretaire cannot delete payments");
assert.equal((await as("S", "update payments set amount = 1 returning id")).length, 0, "secretaire cannot edit payments");
// A payment is never erased (0036): the director marks it deleted and it stays in the history.
assert.ok(await fails("D", "delete from payments where amount = 1000"), "nobody erases a payment, not even the director");
const before1000 = (await as("D", "select paid from enrollment_balances where enrollment_id = 3"))[0].paid;
await as("D", "update payments set amount = 1200, method = 'Chèque' where amount = 1000");
const edited = (await as("D", "select status, changed_at, history from payments where amount = 1200"))[0];
assert.equal(edited.status, "edited", "an edit marks the payment edited");
assert.ok(edited.changed_at, "and dates it");
assert.deepEqual([edited.history.length, edited.history[0].action, edited.history[0].amount, edited.history[0].method], [1, "edited", 1000, "Espèces"], "the old values are kept");
assert.ok(await fails("D", "update payments set history = '[]' where amount = 1200"), "nobody rewrites the history");
await as("D", "update payments set status = 'ok' where amount = 1200");
assert.equal((await as("D", "select status from payments where amount = 1200"))[0].status, "edited", "the status cannot be reset by hand");
await as("D", "update payments set status = 'deleted', amount = 5 where amount = 1200");
const gone = (await as("D", "select status, amount, history from payments where history @> '[{\"action\": \"deleted\"}]'"))[0];
assert.deepEqual([gone.status, gone.amount, gone.history.length], ["deleted", 1200, 2], "deleting keeps the row and its amount");
assert.equal((await as("D", "select paid from enrollment_balances where enrollment_id = 3"))[0].paid, before1000 - 1000, "a deleted payment no longer counts");
assert.ok(await fails("D", "update payments set amount = 900 where status = 'deleted'"), "a deleted payment cannot change");
assert.ok(await fails("D", "delete from enrollments where id = 3"), "an enrolment with payments is not deleted");

// Teacher (Omar, group 5 "Web Frontend — Soir") takes attendance and sees only names in own groups.
assert.deepEqual((await as("T", "select full_name from group_roster(5)")).map((r) => r.full_name), ["Amine Khelifi", "Ilyes Saouli", "Walid Hamza", "Yacine Merabet"]);
assert.equal((await as("T", "select * from group_roster(1)")).length, 0, "teacher cannot list another teacher's group");
assert.equal((await as("D2", "select * from group_roster(5)")).length, 0, "other school cannot list roster");
assert.ok(await count("T", "attendance") > 0, "teacher sees own group attendance");
assert.ok(!(await fails("T", "insert into attendance values (1, 5, 7, '2026-09-14', 'P')")), "teacher records attendance in own group");
assert.equal((await as("T", "update attendance set status = 'A' where group_id = 5 and student_id = 7 returning 1")).length, 1, "teacher corrects own attendance");
assert.ok(await fails("T", "insert into attendance values (1, 1, 1, '2026-09-14', 'P')"), "teacher cannot record another group");
assert.ok(await fails("T", "insert into attendance values (1, 5, 1, '2026-09-14', 'P')"), "teacher cannot record a student outside the group");
assert.equal((await as("T", "delete from attendance returning 1")).length, 0, "teacher cannot delete attendance");

// Attendance totals follow attendance rules; documents storage is limited to the office of the school in the path.
assert.equal(await count("D", "attendance_stats") > 0, true);
assert.equal((await as("T", "select distinct group_id from attendance_stats")).map((r) => r.group_id).join(), "5", "teacher stats only for own group");
assert.equal(await count("D2", "attendance_stats"), 0);
assert.ok(!(await fails("S", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/3/cni.pdf')")), "secretaire uploads to own school");
assert.ok(await fails("D2", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/3/x.pdf')"), "other school cannot upload into school 1");
assert.ok(await fails("T", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/3/x.pdf')"), "teacher cannot upload documents");
assert.ok(await fails("S", "insert into storage.objects (bucket_id, name) values ('student-documents', 'abc/x.pdf')"), "malformed path rejected");
// The whole shape is checked now, not just the first segment: '1/../2/x.pdf' used to answer
// "school 1" and be accepted, storing a key that claims to sit under another school (0018).
for (const bad of ["1/../2/evil.pdf", "1/2", "1/2/sub/deep.pdf", "1//x.pdf", "1/2/"])
  assert.ok(await fails("S", `insert into storage.objects (bucket_id, name) values ('student-documents', '${bad}')`), `malformed path rejected: ${bad}`);
assert.ok(!(await fails("S", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/7/1700000000-carte.pdf')")), "a real upload path still works");

// Every new table in public gets row security automatically, so one forgotten line cannot leave a
// table open to the internet. The guard is in a migration now, not only on the live project (0018).
await db.exec("reset role; create table public.audit_probe (id bigint primary key, school_id bigint)");
assert.equal((await db.query(`select relrowsecurity from pg_class where oid = 'public.audit_probe'::regclass`)).rows[0].relrowsecurity, true,
  "a newly created table must have row security switched on by the ensure_rls trigger");
await db.exec("drop table public.audit_probe");

assert.equal(await count("D2", "storage.objects"), 0, "other school cannot list documents");
assert.ok(await fails("D", "update groups set end_time = '08:00' where id = 1"), "end time must be after start");

// Deleting students/enrollments would cascade to payments: director only.
assert.equal((await as("S", "delete from enrollments where id = 2 returning id")).length, 0, "secretaire cannot delete enrollments");
assert.equal((await as("S", "delete from students where id = 2 returning id")).length, 0, "secretaire cannot delete students");
assert.equal(await count("S", "payments where enrollment_id = 2"), 1, "payment survived");
// create_enrollment is all-or-nothing and follows the caller rights.
const newId = (await as("S", "select create_enrollment(1, 7, 1, 1, '2026-09-20', 45000, '', 10000, 'Espèces') as id"))[0].id;
assert.equal(await count("S", `payments where enrollment_id = ${newId}`), 1);
assert.equal(await count("S", "group_students where group_id = 1 and student_id = 7"), 1);
assert.equal((await as("S", `select balance from enrollment_balances where enrollment_id = ${newId}`))[0].balance, 35000);
// Discounts (0037): the director writes them, the secretary only picks one.
assert.ok(await fails("S", "insert into discounts (school_id, name, percent) values (1, 'Moi', 90)"), "secretary cannot create a discount");
const half = (await as("D", "insert into discounts (school_id, name, percent) values (1, 'Orphelins', 50) returning id"))[0].id;
assert.equal(await count("S", "discounts"), 1, "secretary sees the discounts");
assert.equal(await count("T", "discounts"), 0, "teacher does not");
assert.ok(await fails("S", "select create_enrollment(1, 6, 1, null, '2026-09-20', 30000, '', 0, 'Espèces')"), "secretary cannot type her own price");
const discounted = (await as("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 22500, '', 0, 'Espèces', null, ${half}) as id`))[0].id;
assert.equal((await as("S", `select total, discount_id from enrollments where id = ${discounted}`))[0].discount_id, half, "the chosen discount is kept");
assert.ok(await fails("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 10000, '', 0, 'Espèces', null, ${half})`), "the discount must match the price");
assert.ok(await fails("S", `update enrollments set discount_id = null where id = ${discounted}`), "dropping the discount without the full price is refused");
assert.equal((await as("S", `update enrollments set status = 'En cours' where id = ${discounted} returning id`)).length, 1, "a status change still works");
assert.equal((await as("S", `update enrollments set discount_id = null, total = 45000 where id = ${discounted} returning id`)).length, 1, "secretary may switch back to the full price");
await as("D", `update discounts set active = false where id = ${half}`);
assert.ok(await fails("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 22500, '', 0, 'Espèces', null, ${half})`), "an inactive discount is no longer offered");
assert.ok(!(await fails("D", "select create_enrollment(1, 6, 1, null, '2026-09-20', 12345, '', 0, 'Espèces')")), "the director sets any price");
const before = await count("D", "enrollments");
assert.ok(await fails("S", "select create_enrollment(1, 7, 1, 1, null, 45000, null, 5000, 'Bitcoin')"), "bad payment method rejected");
assert.equal(await count("D", "enrollments"), before, "nothing saved when the payment fails");
assert.ok(await fails("T", "select create_enrollment(1, 7, 1, 5, null, 1, null, 0, 'Espèces')"), "teacher cannot enroll");
assert.ok(await fails("D2", "select create_enrollment(1, 7, 1, 1, null, 1, null, 0, 'Espèces')"), "other school cannot enroll");
// Demo school: a copy of school 1 that its members can read but never change.
await db.exec(`insert into auth.users (id, email) values ('${U.X}', 'demo@formaplus.test');
select setval(pg_get_serial_sequence('schools', 'id'), 10);`);
await db.exec("set test.uid = ''"); // demo.sql runs from the SQL editor: no signed-in user
await db.exec(fs.readFileSync(new URL("../demo.sql", import.meta.url), "utf8"));
await db.exec(fs.readFileSync(new URL("../demo.sql", import.meta.url), "utf8")); // running it twice is harmless
assert.equal(await count("X", "students"), await count("D", "students"), "demo sees the copied students");
assert.ok(await count("X", "payments") > 0 && await count("X", "attendance_stats") > 0);
assert.equal(await count("X", "students where school_id = 1"), 0, "demo cannot see the real school");
const demo = (await db.query("select id from schools where slug = 'demo'")).rows[0].id;
assert.ok(await fails("X", `insert into students (school_id, full_name, phone) values (${demo}, 'X', '0')`), "demo cannot add");
assert.equal((await as("X", "update students set full_name = 'X' returning id")).length, 0, "demo cannot edit");
assert.ok(await fails("X", "delete from payments"), "demo cannot delete");
assert.equal((await as("X", "update schools set name = 'X' returning id")).length, 0, "demo cannot rename school");
assert.ok(await fails("X", `select create_enrollment(${demo}, 1000001, 1000001, null, null, 1, null, 0, 'Espèces')`), "demo cannot enroll");
assert.ok(await fails("X", `insert into school_members (school_id, user_id, role) values (${demo}, '${U.D}', 'director')`), "demo cannot invite");
assert.ok(await fails("X", `insert into storage.objects (bucket_id, name) values ('student-documents', '${demo}/1/x.pdf')`), "demo cannot upload");
assert.ok(await fails("D", "update auth.users set encrypted_password = 'x' where email = 'demo@formaplus.test'"), "demo password is locked");

// Activity log: written by triggers only, read by the director only.
await db.exec(`update school_members set full_name = 'Sara Secrétaire' where user_id = '${U.S}'`);
await as("S", "insert into payments (school_id, enrollment_id, amount, method) values (1, 3, 2500, 'Espèces')");
await as("D", "update payments set status = 'deleted' where amount = 2500");
const log = await as("D", "select actor_name, action, new_row->>'amount' amount from activity_log where actor is not null and table_name = 'payments' order by id");
assert.deepEqual(log.slice(-2).map((r) => [r.action, r.actor_name]), [["INSERT", "Sara Secrétaire"], ["UPDATE", null]]);
assert.equal(log.at(-2).amount, "2500");
// Personal details never reach the log, but money keeps its before and after.
await as("D", "update students set phone = '0555 99 88 77', address = 'Nouvelle adresse', stage = 'encours' where id = 1");
const studentLog = (await as("D", "select old_row, new_row, changed from activity_log where table_name = 'students' order by id desc limit 1"))[0];
for (const column of ["full_name", "phone", "email", "address", "dob"]) {
  assert.equal(studentLog.old_row[column], undefined, `${column} must not be stored in the log`);
  assert.equal(studentLog.new_row[column], undefined, `${column} must not be stored in the log`);
}
assert.deepEqual(studentLog.changed, ["address", "phone"], "the log still names which details changed");
assert.equal(studentLog.new_row.stage, "encours", "non-identifying columns keep their value");

await as("D", "delete from students where id = 1");
const deletedLog = (await as("D", "select old_row, changed from activity_log where table_name = 'students' and action = 'DELETE' order by id desc limit 1"))[0];
assert.equal(deletedLog.old_row.full_name, undefined, "a deleted student leaves no name behind");
assert.equal(Number(deletedLog.old_row.id), 1, "the log still says which student it was");
assert.equal(Number((await as("D", `select count(*)::int n from activity_log
  where jsonb_exists(coalesce(old_row, '{}'), 'phone') or jsonb_exists(coalesce(new_row, '{}'), 'phone')
     or jsonb_exists(coalesce(old_row, '{}'), 'address') or jsonb_exists(coalesce(new_row, '{}'), 'address')`))[0].n), 0,
  "no log entry anywhere holds a phone or an address");

// Payments and enrollments are financial records: they keep everything except free-text notes.
await as("D", "update enrollments set total = total + 5, notes = 'situation familiale' where id = 3");
const enrollLog = (await as("D", "select old_row, new_row, changed from activity_log where table_name = 'enrollments' order by id desc limit 1"))[0];
assert.ok(enrollLog.new_row.total && enrollLog.old_row.total, "enrollment amounts are kept");
assert.equal(enrollLog.new_row.notes, undefined, "free-text notes are not kept");
assert.deepEqual(enrollLog.changed, ["notes"]);
const payLog = (await as("D", "select new_row from activity_log where table_name = 'payments' and action = 'INSERT' order by id desc limit 1"))[0];
assert.ok(payLog.new_row.amount && payLog.new_row.method, "payments keep amount and method in full");

// Access changes stay auditable by role, without storing the person's name or email.
await as("D", `update school_members set role = 'teacher', teacher_id = 2, full_name = 'Renommée' where user_id = '${U.S}'`);
const accessLog = (await as("D", "select old_row, new_row, changed from activity_log where table_name = 'school_members' order by id desc limit 1"))[0];
assert.equal(accessLog.new_row.role, "teacher", "role changes remain visible");
assert.equal(accessLog.new_row.email, undefined, "staff email is not stored in the log");
assert.ok(accessLog.changed.includes("full_name"));
await as("D", `update school_members set role = 'secretaire', teacher_id = null, full_name = 'Sara Secrétaire' where user_id = '${U.S}'`);

// The invite counter is metered per attempt, so it must be out of reach of the app: a director who
// could delete from it could send unlimited mail from our domain. Denied by the grants outright.
assert.ok(await fails("D", "select * from invite_attempts"), "director cannot read the invite counter");
assert.ok(await fails("D", "delete from invite_attempts"), "director cannot clear the invite counter");
assert.ok(await fails("D", "insert into invite_attempts (school_id) values (1)"), "nobody writes the invite counter by hand");

assert.equal(await count("S", "activity_log"), 0, "secretaire cannot read the log");
assert.equal(await count("D2", "activity_log where school_id = 1"), 0, "other school cannot read school 1's log");
assert.ok(await fails("D", "insert into activity_log (school_id, table_name, action) values (1, 'payments', 'DELETE')"), "nobody writes the log by hand");
assert.equal((await as("D", "delete from activity_log returning id")).length, 0, "nobody erases the log");
// Hardening: school address and demo flag, row ids and creation times, what a student owes.
assert.equal((await as("D", "update schools set phone = '0555' where id = 1 returning id")).length, 1, "director edits contact details");
// 0035: the school's colours.
const COLOURS = "#1d4ed8,#f59e0b,#f1f5fb";
assert.equal((await as("D", `update schools set colors = '${COLOURS}' where id = 1 returning id`)).length, 1, "director picks the school's colours");
assert.equal((await as("S", "update schools set colors = null where id = 1 returning id")).length, 0, "the office cannot change them");
assert.equal((await as("T", "update schools set colors = null where id = 1 returning id")).length, 0, "nor a teacher");
assert.equal((await as("D2", "update schools set colors = null where id = 1 returning id")).length, 0, "nor another school's director");
for (const who of ["S", "T"]) assert.equal((await as(who, "select colors from schools where id = 1"))[0].colors, COLOURS, "the whole team sees them");
for (const bad of ["red", "#fff,#000,#fff", `${COLOURS};background:url(//x)`]) assert.ok(await fails("D", `update schools set colors = '${bad}' where id = 1`), `refused as colours: ${bad}`);
assert.equal((await as("D", "update schools set colors = null where id = 1 returning id")).length, 1, "and can go back to Classtra's");
assert.ok(await fails("D", "update schools set slug = 'hijack' where id = 1"), "director cannot change the subdomain");
assert.ok(await fails("D", "update schools set custom_domain = 'x.dz' where id = 1"), "director cannot claim a domain");
assert.ok(await fails("D", "update schools set is_demo = true where id = 1"), "director cannot flip the demo flag");
assert.ok(await fails("D", "update payments set created_at = now() - interval '1 year'"), "creation time is fixed");
assert.ok(await fails("D", "update students set id = 999 where id = 1"), "ids are fixed");
assert.ok(await fails("S", "update enrollments set total = 0 where id = 3"), "secretaire cannot lower what a student owes");
assert.equal((await as("S", "update enrollments set status = 'En cours' where id = 3 returning id")).length, 1, "secretaire still updates status");
assert.equal((await as("D", "update enrollments set total = total + 1 where id = 3 returning id")).length, 1, "director can change the total");
assert.ok(!(await fails("T", `insert into attendance values (1, 5, 7, '2026-09-14', 'L') on conflict (group_id, student_id, session_date)
  do update set school_id = excluded.school_id, group_id = excluded.group_id, student_id = excluded.student_id, session_date = excluded.session_date, status = excluded.status`)), "attendance upsert (as the app sends it) still works");
// A school keeps at least one director; swapping directors within one transaction is allowed.
assert.ok(await fails("D", `delete from school_members where user_id = '${U.D}'`), "the last director cannot be removed");
assert.ok(await fails("D", `update school_members set role = 'secretaire' where user_id = '${U.D}'`), "the last director cannot be demoted");
await db.exec(`reset role; set test.uid = '${U.D}'; set role authenticated; begin;
  update school_members set role = 'director' where user_id = '${U.S}';
  update school_members set role = 'secretaire' where user_id = '${U.D}';
commit; reset role;`); // handover in one transaction: allowed
assert.equal((await db.query("select count(*)::int n from school_members where school_id = 1 and role = 'director'")).rows[0].n, 1, "handover kept exactly one director");
await db.exec(`update school_members set role = 'director' where user_id = '${U.D}'; update school_members set role = 'secretaire' where user_id = '${U.S}';`);

// Teacher pay: the director and the teacher themselves, nobody else.
assert.ok(await fails("S", "select hourly_rate from teachers"), "secretaire cannot read the pay column");
assert.equal(await count("S", "teacher_pay"), 0, "secretaire sees no pay rows");
assert.ok(await fails("S", "select per_student_rate from teachers"), "nor the per-student rate (0030)");
assert.equal(await count("D", "teacher_pay"), 5, "director sees every rate");
assert.deepEqual((await as("T", "select teacher_id from teacher_pay")).map((r) => r.teacher_id), [2], "teacher sees only their own rate");

// Re-inviting: orphan_user_id finds a login attached to no school, and only the service role may call it.
await db.exec(`insert into auth.users (id, email) values ('${U.O}', 'parti@ecole.dz');`);
assert.equal((await db.query(`select public.orphan_user_id('PARTI@ecole.dz') as id`)).rows[0].id, U.O, "finds the removed login, ignoring case");
assert.equal((await db.query(`select public.orphan_user_id('demo@formaplus.test') as id`)).rows[0].id, null, "a login that still belongs to a school is not orphan");
assert.ok(await fails("D", "select public.orphan_user_id('parti@ecole.dz')"), "a director cannot look up logins");

// Default deny: every table keeps row security on, and a signed-out visitor reads nothing anywhere.
// Supabase grants anon the same table rights as authenticated; only the policies keep it out.
assert.deepEqual((await db.query(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`)).rows, [], "a table without row security");
assert.deepEqual((await db.query(`select tablename, policyname from pg_policies where schemaname = 'public' and 'anon' = any(roles)`)).rows, [], "a policy open to signed-out visitors");
await db.exec(`grant all on all tables in schema public to anon;`); // worst case: anon has every table right Supabase could grant
for (const table of [...tables, "activity_log", "teacher_pay", "student_notes", "student_documents", "teacher_documents", "discounts", "school_requests", "group_students", "invite_attempts", "orders"]) {
  const rows = await (async () => {
    await db.exec(`reset role; set test.uid = ''; set role anon;`);
    try { return (await db.query(`select * from ${table}`)).rows.length; } catch { return 0; } finally { await db.exec("reset role"); }
  })();
  assert.equal(rows, 0, `signed-out visitor can read ${table}`);
}

// Orders from the landing page: anyone may send one, nobody may read or change one.
const anon = async (sql) => { await db.exec(`reset role; set test.uid = ''; set role anon;`); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
const anonFails = async (sql) => { try { await anon(sql); return false; } catch { return true; } };
await db.exec("grant all on all tables in schema public to anon; grant usage, select on all sequences in schema public to anon;");
const order = (phone = "0555 11 22 33", plan = "pro") => `select place_order('École Test', 'Centre de formation', 'Alger', 'Ahmed B', ' A@B.dz ', '${phone}', '${plan}', 'monthly', null)`;
assert.ok(!(await anonFails(order())), "a visitor can send an order");
assert.ok(await anonFails(order("123")), "a bad phone number is refused");
assert.ok(await anonFails(order("0555112233", "gratuit")), "an unknown plan is refused");
assert.deepEqual((await db.query("select email, phone from orders")).rows, [{ email: "a@b.dz", phone: "0555112233" }], "email and phone are cleaned up");
assert.ok(await anonFails("insert into orders (school_name, wilaya, director_name, email, phone, plan, billing) values ('X', 'X', 'X', 'a@b.dz', '0555112233', 'pro', 'monthly')"), "a visitor cannot write the table directly");
assert.equal((await anon("select * from orders")).length, 0, "a visitor cannot read orders");
assert.equal((await anon("update orders set status = 'payé' returning id")).length, 0, "a visitor cannot change an order");
assert.equal((await anon("delete from orders returning id")).length, 0, "a visitor cannot delete an order");
assert.equal(await count("D", "orders"), 0, "a director cannot read orders either");
assert.equal(Number((await db.query("select count(*)::int n from orders")).rows[0].n), 1, "the order is there for the dashboard");

// Self-service signup: the director orders, you mark the order paid, his school opens.
await db.exec(`insert into auth.users (id, email) values ('${U.N}', 'nouveau@ecole.dz')`);
const orderId = Number((await as("N", `select place_order('École de la Paix', 'École privée', 'Oran', 'Nassim K', 'nassim@ecole.dz', '0555998877', 'pro', 'yearly', null) as id`))[0].id);
assert.deepEqual((await as("N", "select status, school_name from my_order_status()"))[0], { status: "nouveau", school_name: "École de la Paix" }, "he can follow his own order");
assert.equal((await as("N", "select * from my_order_status()")).length, 1, "and only his own");
assert.equal(await count("N", "schools"), 0, "no school before payment");
assert.ok(await fails("N", `select approve_order(${orderId})`), "a director cannot open his own school");

await db.exec(`update orders set status = 'payé' where id = ${orderId}`); // what you do in the dashboard
assert.equal(await count("N", "schools"), 1, "his school is open");
assert.deepEqual((await as("N", "select name, slug from schools"))[0], { name: "École de la Paix", slug: "ecole-de-la-paix" }, "named and addressed from the order");
assert.deepEqual((await as("N", "select role, full_name from school_members where user_id = auth.uid()"))[0], { role: "director", full_name: "Nassim K" }, "he is its director");
const school = Number((await db.query(`select school_id from orders where id = ${orderId}`)).rows[0].school_id);
await db.exec(`update orders set status = 'payé' where id = ${orderId}`);
assert.equal(Number((await db.query(`select school_id from orders where id = ${orderId}`)).rows[0].school_id), school, "marking it paid twice opens nothing twice");

// Same school name twice: the web address gets a number, never a clash.
const second = Number((await as("N", `select place_order('École de la Paix', null, 'Oran', 'Nassim K', 'nassim@ecole.dz', '0555998877', 'essentiel', 'monthly', null) as id`))[0].id);
await db.exec(`update orders set status = 'payé' where id = ${second}`);
assert.equal((await db.query("select slug from schools where name = 'École de la Paix' order by id")).rows.map((r) => r.slug).join(), "ecole-de-la-paix,ecole-de-la-paix-2");
// An order sent before creating an account cannot be approved by mistake.
await db.exec(`insert into orders (school_name, wilaya, director_name, email, phone, plan, billing) values ('Sans compte', 'Alger', 'Directeur X', 'x@y.dz', '0555000000', 'pro', 'monthly')`);
await assert.rejects(db.query(`update orders set status = 'payé' where school_name = 'Sans compte'`), /compte/, "an order with no account is refused, with an explanation");
// An account created after the order (or on a browser that was not signed in yet) is matched by email.
await db.exec(`insert into auth.users (id, email) values ('${U.L}', 'tardif@ecole.dz');
insert into orders (school_name, wilaya, director_name, email, phone, plan, billing) values ('École Tardive', 'Blida', 'Directeur Tardif', 'tardif@ecole.dz', '0555000001', 'pro', 'monthly');
update orders set status = 'payé' where school_name = 'École Tardive';`);
assert.equal(await count("L", "schools"), 1, "his school opens even though the order had no account at the time");

// The email fallback only trusts a CONFIRMED account. Supabase writes the auth.users row at signup,
// before the link is clicked, so without this an attacker could register a director's address,
// never confirm it, and be handed the school on payment.
await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ('${U.U}', 'jamais@ecole.dz', null);
insert into orders (school_name, wilaya, director_name, email, phone, plan, billing) values ('École Non Confirmée', 'Sétif', 'Directeur NC', 'jamais@ecole.dz', '0555000002', 'pro', 'monthly');`);
await assert.rejects(db.query(`update orders set status = 'payé' where school_name = 'École Non Confirmée'`), /confirmé/,
  "an unconfirmed account cannot claim an order");
assert.equal(Number((await db.query(`select count(*)::int n from schools where name = 'École Non Confirmée'`)).rows[0].n), 0,
  "and no school was opened for it");

// Orders are bounded: the sixth from one address in a day is refused.
for (let i = 0; i < 4; i++) await as("N", order("0555 99 88 77"));   // 5 in total with the one above
assert.ok(await fails("N", order("0555 99 88 77")), "the sixth order from one address is refused");
assert.ok(!(await fails("N", "select place_order('École Test', null, 'Alger', 'Ahmed B', 'autre@ecole.dz', '0555998877', 'pro', 'monthly', null)")), "another address still gets through");

// Subscription: covered, then 15 days of grace, then read-only. School 1 belongs to D and S.
const setPaid = (expr) => db.query(`update schools set paid_until = ${expr} where id = 1`);
const canWrite = async () => !(await fails("S", "insert into students (school_id, full_name, phone) values (1, 'Test Abo', '0555')"));

await setPaid("current_date + 3");                       // paid up
assert.ok(await canWrite(), "a school in its paid period writes normally");
await setPaid("current_date - 14");                      // overdue, inside the 15-day grace
assert.ok(await canWrite(), "the grace period keeps the school working");
await setPaid("current_date - 16");                      // past grace
assert.ok(!(await canWrite()), "past the grace period the school stops writing");
assert.ok(await count("D", "students") > 0, "a frozen school still reads its data (export must work)");
assert.equal((await as("D", "update students set full_name = 'X' returning id")).length, 0, "and cannot edit");
assert.equal((await as("D", "update payments set status = 'deleted' returning id")).length, 0, "and cannot delete payments");
assert.ok(await fails("D", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/3/x.pdf')"), "and cannot upload documents");
assert.ok(await fails("S", "insert into payments (school_id, enrollment_id, amount, method) values (1, 3, 500, 'Espèces')"), "and cannot record payments");
await setPaid("null");                                   // never billed: not a subscription, not frozen
assert.ok(await canWrite(), "a school with no subscription date is not frozen");

// The demo stays frozen whatever its dates say, and paying dates are not writable from the app.
const demoId = (await db.query("select id from schools where slug = 'demo'")).rows[0].id;
await db.query(`update schools set paid_until = current_date + 365 where id = ${demoId}`);
assert.equal((await as("X", "update students set full_name = 'X' returning id")).length, 0, "the demo ignores paid_until");
assert.ok(await fails("D", "update schools set paid_until = current_date + 365 where id = 1"), "a director cannot extend his own subscription");

// A paid order opens a school with its period already covered.
await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ('${U.Y}', 'annuel@ecole.dz', now());
insert into orders (school_name, wilaya, director_name, email, phone, plan, billing, user_id)
values ('École Annuelle', 'Oran', 'Directeur A', 'annuel@ecole.dz', '0555000003', 'pro', 'yearly', '${U.Y}');
update orders set status = 'payé' where school_name = 'École Annuelle';`);
const opened = (await db.query(`select billing, paid_until, paid_until = current_date + interval '1 year' as covers_a_year from schools where name = 'École Annuelle'`)).rows[0];
assert.equal(opened.billing, "yearly");
assert.ok(opened.covers_a_year, "a yearly order is paid up for a year");

// Écoles de soutien (0019): monthly billing counted in 4-session months, from the pupil's first session.
await db.exec(`insert into courses (school_id, name, short_name, duration, price, billing, level) values (2, 'Maths', 'Maths', '', 3000, 'monthly', '3AS');
insert into groups (school_id, name, course_id, days, start_time, end_time) select 2, 'Maths 3AS — A', id, '{Sam,Mar}', '17:00', '18:30' from courses where school_id = 2 and name = 'Maths';
insert into students (school_id, full_name, phone) values (2, 'Élève Maths', '0661000000');`);
const ids = (await db.query(`select (select id from courses where school_id = 2 and name = 'Maths') course, (select id from groups where school_id = 2 and name = 'Maths 3AS — A') grp, (select id from students where school_id = 2 and full_name = 'Élève Maths') pupil, (select id from students where school_id = 2 and full_name = 'Élève Autre') other`)).rows[0];
const monthly = Number((await as("D2", `select public.create_enrollment(2, ${ids.pupil}, ${ids.course}, ${ids.grp}, '2026-09-01', 0, '', 3000, 'Espèces', 3000) id`))[0].id);
const balanceOf = async () => (await as("D2", `select total, paid, balance, months_due from enrollment_balances where enrollment_id = ${monthly}`))[0];
assert.deepEqual(await balanceOf(), { total: 3000, paid: 3000, balance: 0, months_due: 1 }, "month 1 is owed and paid at enrollment");
assert.equal((await as("D2", `select month_no from payments where enrollment_id = ${monthly}`))[0].month_no, 1, "the first payment settles month 1");
// Six sessions held; the pupil is first present at the second, so five count: months 1 and 2.
await db.exec(`insert into attendance (school_id, group_id, student_id, session_date, status) values
 (2, ${ids.grp}, ${ids.other}, '2026-09-05', 'P'),
 (2, ${ids.grp}, ${ids.pupil}, '2026-09-08', 'P'), (2, ${ids.grp}, ${ids.pupil}, '2026-09-12', 'A'),
 (2, ${ids.grp}, ${ids.pupil}, '2026-09-15', 'L'), (2, ${ids.grp}, ${ids.pupil}, '2026-09-19', 'P'),
 (2, ${ids.grp}, ${ids.pupil}, '2026-09-22', 'P');`);
assert.deepEqual(await balanceOf(), { total: 6000, paid: 3000, balance: 3000, months_due: 2 }, "the fifth session opens month 2");
await as("D2", `update enrollments set status = 'Abandonné' where id = ${monthly}`);
await db.exec(`insert into attendance (school_id, group_id, student_id, session_date, status) values (2, ${ids.grp}, ${ids.other}, current_date + 30, 'P'), (2, ${ids.grp}, ${ids.other}, current_date + 31, 'P'), (2, ${ids.grp}, ${ids.other}, current_date + 32, 'P'), (2, ${ids.grp}, ${ids.other}, current_date + 33, 'P')`);
assert.equal((await balanceOf()).months_due, 2, "a dropped pupil stops owing new months");
await db.exec("set test.uid = ''; update enrollments set monthly_fee = 2500 where id = 3");
assert.ok(await fails("S", "update enrollments set monthly_fee = 1 where id = 3"), "secretaire cannot lower a monthly fee");
assert.ok(await fails("S", "select monthly_salary from teachers"), "secretaire cannot read teacher salaries");
assert.equal(await count("S", "teacher_pay"), 0, "secretaire sees no pay at all");
assert.ok(!(await fails("D", "update teachers set monthly_salary = 40000 where id = 1")), "director sets a monthly salary");
assert.ok(await fails("D", "update schools set kind = 'soutien' where id = 1"), "the kind of school comes from the order, not the director");
assert.equal(Number(await count("D", "enrollment_balances where months_due is not null")), 1, "formation enrollments keep their total");

await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000a5', 'cours@ecole.dz', now());
insert into orders (school_name, school_type, wilaya, director_name, email, phone, plan, billing, user_id)
values ('Cours El Nadjah', 'École de soutien scolaire', 'Blida', 'Directeur C', 'cours@ecole.dz', '0555000004', 'pro', 'monthly', '00000000-0000-0000-0000-0000000000a5');
update orders set status = 'payé' where school_name = 'Cours El Nadjah';`);
assert.equal((await db.query("select kind from schools where name = 'Cours El Nadjah'")).rows[0].kind, "soutien", "a soutien order opens a soutien school");
assert.equal((await db.query("select kind from schools where name = 'École Annuelle'")).rows[0].kind, "formation");

// 0025: a course decides how many sessions make its month. The dropped Maths pupil above had five
// counted sessions: two months at 4 per month, one month at 8.
await db.exec(`set test.uid = ''; update courses set sessions_per_month = 8 where id = ${ids.course}`);
assert.equal((await balanceOf()).months_due, 1, "eight sessions per month: five sessions are still month 1");
await db.exec(`set test.uid = ''; update courses set sessions_per_month = 4 where id = ${ids.course}`);
assert.equal((await balanceOf()).months_due, 2);

// 0031: an excused absence keeps the session for the pupil. Five counted sessions at 4 a month made
// month 2; excusing the absence of 12/09 leaves four, still month 1. The group still held it.
await as("D2", `update attendance set status = 'E' where student_id = ${ids.pupil} and session_date = '2026-09-12'`);
assert.equal((await balanceOf()).months_due, 1, "an excused session is carried over");
assert.equal((await as("D2", `select count(*)::int n from group_sessions where group_id = ${ids.grp} and session_date = '2026-09-12'`))[0].n, 1, "the teacher still held it");
assert.equal((await as("D2", `select excused from attendance_stats where student_id = ${ids.pupil}`))[0].excused, 1);
await as("D2", `update attendance set status = 'A' where student_id = ${ids.pupil} and session_date = '2026-09-12'`);
assert.equal((await balanceOf()).months_due, 2, "an unexcused absence still counts");

// 0027: the student limit holds for one student and for an import, whatever the role.
await db.exec("set test.uid = ''; update schools set student_limit = 3 where id = 2");   // two students in school 2
assert.ok(!(await fails("D2", "insert into students (school_id, full_name, phone) values (2, 'Troisième', '0550000003')")), "up to the limit");
await assert.rejects(as("D2", "insert into students (school_id, full_name, phone) values (2, 'Quatrième', '0550000004')"), /Limite de 3/, "past the limit, with the reason");
await db.exec("set test.uid = ''; update schools set student_limit = 4 where id = 2");
await assert.rejects(as("D2", "insert into students (school_id, full_name, phone) values (2, 'A', '1'), (2, 'B', '2')"), /Limite/, "an import that crosses the limit is refused whole");
assert.equal(await count("D2", "students"), 3, "and adds nobody");

// Packs: the director asks, nobody in the school can mark one paid, payment raises the limit.
assert.ok(await fails("S", "insert into student_packs (school_id, pack) values (1, 500)"), "a secretaire cannot order a pack");
assert.ok(!(await fails("D", "insert into student_packs (school_id, pack) values (1, 500)")), "the director can");
assert.ok(await fails("D", "update student_packs set status = 'payé'"), "and cannot mark it paid");
assert.ok(await fails("D", "update schools set student_limit = 99999 where id = 1"), "nor raise the limit by hand");
await db.exec("set test.uid = ''; update student_packs set status = 'payé' where school_id = 1");
assert.equal((await db.query("select student_limit from schools where id = 1")).rows[0].student_limit, 1000, "a paid pack adds 500 to the 500 of the plan");

// 0028: rooms. (The backfill from existing group rooms runs before the seed here, so it has nothing to copy.)
assert.ok(!(await fails("D", "insert into rooms (school_id, name, capacity) values (1, 'Salle Neuve', 20)")), "the director adds a room");
assert.ok(await fails("S", "insert into rooms (school_id, name) values (1, 'Salle S')"), "the secretaire cannot");
assert.ok(await count("S", "rooms") > 0 && await count("T", "rooms") > 0, "but the office and teachers read them");
assert.equal(await count("D2", "rooms where school_id = 1"), 0, "another school sees none");
await db.exec("set test.uid = ''; update groups set room = 'Salle Neuve' where id = 1");
await as("D", "update rooms set name = 'Renommée' where school_id = 1 and name = 'Salle Neuve'");
assert.equal((await db.query("select room from groups where id = 1")).rows[0].room, "Renommée", "a renamed room takes its groups along");
await as("D", "delete from rooms where school_id = 1 and name = 'Renommée'");
assert.equal((await db.query("select room from groups where id = 1")).rows[0].room, null, "a deleted room leaves its groups with no room");

// 0029: a full group takes no one else, but a student already in it is no error.
await db.exec("set test.uid = ''; update groups set capacity = (select count(*) from group_students where group_id = 1) where id = 1");
const outsider = (await db.query("select id from students where school_id = 1 and id not in (select student_id from group_students where group_id = 1) limit 1")).rows[0].id;
assert.ok(await fails("D", `insert into group_students (school_id, group_id, student_id) values (1, 1, ${outsider})`), "a full group refuses a new student");
assert.ok(!(await fails("D", "insert into group_students (school_id, group_id, student_id) select 1, 1, student_id from group_students where group_id = 1 limit 1 on conflict do nothing")), "re-adding a member is not refused");
await db.exec("set test.uid = ''; update groups set capacity = capacity + 1 where id = 1");
assert.ok(!(await fails("D", `insert into group_students (school_id, group_id, student_id) values (1, 1, ${outsider})`)), "a free seat takes the student");

// 0030: the pay mode is stored; salaried teachers kept their salary.
assert.ok(!(await fails("D", "update teachers set pay_mode = 'student', per_student_rate = 800 where school_id = 1 and id = 2")), "the director sets per-student pay");
assert.ok(await fails("D", "update teachers set pay_mode = 'piece' where school_id = 1 and id = 2"), "only the three modes exist");
assert.deepEqual((await as("T", "select pay_mode, per_student_rate from teacher_pay")).map((r) => [r.pay_mode, r.per_student_rate]), [["student", 800]], "the teacher reads their own mode");
// 0038: share of the fees, and teacher documents (director only).
assert.ok(!(await fails("D", "update teachers set pay_mode = 'percent', revenue_share = 40 where school_id = 1 and id = 2")), "the director sets a share of the fees");
assert.ok(await fails("D", "update teachers set revenue_share = 120 where school_id = 1 and id = 2"), "a share is at most 100 %");
assert.ok(await fails("S", "select revenue_share from teachers"), "secretary cannot read the share");
assert.deepEqual((await as("T", "select pay_mode, revenue_share from teacher_pay")).map((r) => [r.pay_mode, r.revenue_share]), [["percent", 40]], "the teacher reads their own share");
await as("D", "update teachers set pay_mode = 'student' where school_id = 1 and id = 2");
assert.equal((await as("D", "insert into teacher_documents (school_id, teacher_id, kind, name, file_path) values (1, 2, 'cv', 'CV', '1/2/cv.pdf') returning id")).length, 1, "director files a teacher document");
assert.ok(await fails("S", "insert into teacher_documents (school_id, teacher_id, kind, name, file_path) values (1, 2, 'cv', 'CV', '1/2/x.pdf')"), "secretary cannot");
assert.equal(await count("S", "teacher_documents"), 0, "secretary sees no teacher document");
assert.equal(await count("T", "teacher_documents"), 0, "nor does the teacher");
assert.equal(await count("D2", "teacher_documents"), 0, "nor another school");
assert.ok(!(await fails("D", "insert into storage.objects (bucket_id, name) values ('teacher-documents', '1/2/cv.pdf')")), "director uploads the file");
assert.ok(await fails("S", "insert into storage.objects (bucket_id, name) values ('teacher-documents', '1/2/x.pdf')"), "secretary cannot upload teacher files");
assert.equal((await as("S", "select name from storage.objects where bucket_id = 'teacher-documents'")).length, 0, "nor read them");
assert.ok(await fails("D2", "insert into storage.objects (bucket_id, name) values ('teacher-documents', '1/2/x.pdf')"), "another school cannot upload into school 1");
// 0039: a group runs between two dates, in order.
assert.ok(!(await fails("S", "update groups set starts_on = '2026-09-01', ends_on = '2027-02-28' where school_id = 1 and id = 1")), "the office dates a group");
assert.ok(await fails("S", "update groups set ends_on = '2026-08-01' where school_id = 1 and id = 1"), "a group cannot end before it starts");

// Plans by duration: 6 months covered, 500 students + the pack.
await db.exec(`insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000a6', 'semestre@ecole.dz', now());
select place_order('École Semestre', 'Centre de formation', 'Oran', 'Directeur S', 'semestre@ecole.dz', '0555000006', 'standard', 'semester', null, 500, false);
update orders set status = 'payé' where school_name = 'École Semestre';`);
const semester = (await db.query(`select paid_until = current_date + interval '6 months' as six_months, student_limit, billing from schools where name = 'École Semestre'`)).rows[0];
assert.deepEqual(semester, { six_months: true, student_limit: 1000, billing: "semester" });

// 0033: the free trial. Only a confirmed address, once per email and per phone, 15 days, 500 students.
await db.exec(`insert into auth.users (id, email, email_confirmed_at) values
  ('${U.TR}', 'essai@ecole.dz', now()), ('${U.TU}', 'pasconfirme@ecole.dz', null), ('${U.TP}', 'autre@ecole.dz', now()), ('${U.TQ}', 'troisieme@ecole.dz', now())`);
const trial = (who, phone) => `select public.start_trial('École Essai', 'École de soutien scolaire', 'Blida', 'Directeur Essai', '${phone}') id`;
assert.ok(await fails("TU", trial("TU", "0555000101")), "an unconfirmed email cannot start a trial");
const trialSchool = Number((await as("TR", trial("TR", "0555 00 01 02")))[0].id);
const trialOpened = (await db.query(`select billing, paid_until = current_date + 14 as fifteen_days, student_limit, kind from schools where id = ${trialSchool}`)).rows[0];
assert.deepEqual(trialOpened, { billing: "trial", fifteen_days: true, student_limit: 500, kind: "soutien" }, "a trial opens at once for 15 days");
assert.equal((await as("TR", `select role from school_members where school_id = ${trialSchool}`))[0].role, "director");
assert.equal((await db.query(`select count(*)::int n from orders where billing = 'trial' and school_id = ${trialSchool} and status = 'payé'`)).rows[0].n, 1, "and shows up as an order");
assert.ok(await fails("TR", trial("TR", "0555000103")), "an account with a school cannot start another trial");
await assert.rejects(as("TP", trial("TP", "0555000102")), /déjà été utilisé/, "nor can a second account with the same phone");
assert.ok(!(await fails("TQ", trial("TQ", "0555000104"))), "a different email and phone can");

// After the 15 days: 3 days of grace, then read-only.
await db.exec(`set test.uid = ''; update schools set paid_until = current_date - 3 where id = ${trialSchool}`);
assert.ok(!(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Élève Essai', '0661000001')`)), "still writable on the 3rd day of grace");
await db.exec(`set test.uid = ''; update schools set paid_until = current_date - 4 where id = ${trialSchool}`);
assert.ok(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Élève Essai 2', '0661000002')`), "read-only after it");
assert.equal(await count("TR", `students where school_id = ${trialSchool}`), 1, "with its data still there");

// Choosing a plan from Settings: only the director, one pending request, and payment extends the same school.
assert.ok(await fails("D", `select public.request_renewal(${trialSchool}, 'yearly', '0555000102')`), "another school's director cannot renew it");
const asked = Number((await as("TR", `select public.request_renewal(${trialSchool}, 'yearly', '0555000102') id`))[0].id);
assert.equal(Number((await as("TR", `select public.request_renewal(${trialSchool}, 'semester', '0555000102', 500) id`))[0].id), asked, "a second request changes the pending one");
assert.deepEqual((await as("TR", `select billing, extra_students from public.pending_renewal(${trialSchool})`))[0], { billing: "semester", extra_students: 500 });
assert.equal((await as("D", `select count(*)::int n from public.pending_renewal(${trialSchool})`))[0].n, 0, "another director sees nothing");
const schoolsBefore = (await db.query("select count(*)::int n from schools")).rows[0].n;
await db.exec(`set test.uid = ''; update orders set status = 'payé' where id = ${asked}`);
const renewed = (await db.query(`select billing, paid_until = current_date + interval '6 months' as six_months, student_limit from schools where id = ${trialSchool}`)).rows[0];
assert.deepEqual(renewed, { billing: "semester", six_months: true, student_limit: 1000 }, "paying extends the trial school from today, with its pack");
assert.equal((await db.query("select count(*)::int n from schools")).rows[0].n, schoolsBefore, "no new school is opened");
assert.equal(await count("TR", `students where school_id = ${trialSchool}`), 1, "and its students are still there");
assert.ok(!(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Élève Payé', '0661000003')`)), "writable again");

// 0034 + 0040: closing a school is a request to the Classtra team. The director asks; only the
// team (dashboard, no signed-in user) schedules it, which makes the school read-only for 30 days.
assert.ok(await fails("TR", `select public.request_school_deletion(${trialSchool}, 'École Essai')`), "the director can no longer delete the school");
assert.ok(await fails("D", `insert into school_requests (school_id, kind) values (${trialSchool}, 'close_school')`), "another school's director cannot ask");
const closing = (await as("TR", `insert into school_requests (school_id, kind) values (${trialSchool}, 'close_school') returning id`))[0].id;
await as("TR", `insert into school_requests (school_id, kind) values (${trialSchool}, 'data_copy')`);
assert.equal(await count("TR", "school_requests"), 2, "the director sees their requests");
assert.equal(await count("D", "school_requests"), 0, "another director does not");
assert.ok(await fails("TR", `update school_requests set status = 'fait' where id = ${closing}`), "the director cannot mark it done");
assert.ok(!(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Pendant la demande', '0661000004')`)), "asking changes nothing yet");
await db.exec(`set test.uid = ''; update school_requests set status = 'fait' where id = ${closing}`);
assert.equal((await db.query(`select delete_after = current_date + 30 as in30 from schools where id = ${trialSchool}`)).rows[0].in30, true, "the team's yes sets the deletion 30 days ahead");
assert.ok(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Pendant', '0661000005')`), "the school is read-only meanwhile");
assert.equal(await count("TR", `students where school_id = ${trialSchool}`), 3, "but still readable");
assert.ok(await fails("TR", `select public.cancel_school_deletion(${trialSchool})`), "only the team can cancel");
for (const fn of ["due_school_deletions()", `school_files(${trialSchool})`, `purge_school(${trialSchool})`])
  assert.ok(await fails("TR", `select * from public.${fn}`), `the app cannot call ${fn}`);

// Day 30: purge-schools (service role) erases the school and keeps its orders without the person.
await db.exec(`set test.uid = ''; update schools set delete_after = current_date where id = ${trialSchool};
  insert into activity_log (school_id, table_name, action) values (${trialSchool}, 'students', 'INSERT');`);
const service = async (sql) => { await db.exec("reset role; set role service_role;"); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
assert.deepEqual((await service("select * from public.due_school_deletions() id")).map((row) => Number(row.id)), [trialSchool]);
const freed = (await service(`select * from public.purge_school(${trialSchool}) u`)).map((row) => row.u);
assert.deepEqual(freed, [U.TR], "its director's login is handed back for deletion");
const left = (await db.query(`select (select count(*)::int from schools where id = ${trialSchool}) schools, (select count(*)::int from students where school_id = ${trialSchool}) students,
  (select count(*)::int from school_members where school_id = ${trialSchool}) members, (select count(*)::int from activity_log where school_id = ${trialSchool}) log`)).rows[0];
assert.deepEqual(left, { schools: 0, students: 0, members: 0, log: 0 }, "nothing of the school is left");
const kept = (await db.query(`select count(*)::int n, bool_and(email like 'supprime-%' and director_name = 'Supprimé' and user_id is null) wiped from orders where email like 'supprime-%' or email = 'essai@ecole.dz'`)).rows[0];
assert.deepEqual(kept, { n: 2, wiped: true }, "its trial and its paid order stay, without the person");

console.log("all access checks passed");
