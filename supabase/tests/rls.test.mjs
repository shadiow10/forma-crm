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
// The school's days are Algiers days (0037's register window, payment dates): "today" in these tests
// is Algiers' today too. In UTC, from 23:00 to midnight, "7 days ago" was 8 days ago for the rule.
await db.exec("set timezone = 'Africa/Algiers'");
assert.equal((await db.query("select current_date = (now() at time zone 'Africa/Algiers')::date ok")).rows[0].ok, true, "tests count days like the app");
const U = { D: "00000000-0000-0000-0000-00000000000d", S: "00000000-0000-0000-0000-00000000000s".replace("s","5"), T: "00000000-0000-0000-0000-00000000000e", D2: "00000000-0000-0000-0000-0000000000d2", X: "00000000-0000-0000-0000-0000000000de", O: "00000000-0000-0000-0000-0000000000a0" , N: "00000000-0000-0000-0000-0000000000a1" , L: "00000000-0000-0000-0000-0000000000a2" , U: "00000000-0000-0000-0000-0000000000a3", Y: "00000000-0000-0000-0000-0000000000a4", TR: "00000000-0000-0000-0000-0000000000b1", TU: "00000000-0000-0000-0000-0000000000b2", TP: "00000000-0000-0000-0000-0000000000b3", TQ: "00000000-0000-0000-0000-0000000000b4" };
await db.exec(`insert into auth.users values ('${U.D}'),('${U.S}'),('${U.T}'),('${U.D2}');
insert into schools (id, name, slug) values (2, 'Autre École', 'autre-ecole');
insert into courses (school_id, name, short_name, duration, price) values (2, 'Anglais', 'Anglais', '3 mois', 30000);
insert into students (school_id, full_name, phone) values (2, 'Élève Autre', '0555 00 00 01');
insert into school_members (school_id, user_id, role, teacher_id) values
 (1, '${U.D}', 'director', null), (1, '${U.S}', 'secretaire', null), (1, '${U.T}', 'teacher', 2), (2, '${U.D2}', 'director', null);`);
const as = async (who, sql) => { await db.exec(`reset role; set test.uid = '${U[who]}'; set role authenticated;`); try { return (await db.query(sql)).rows; } finally { await db.exec("reset role"); } };
const count = async (who, t) => Number((await as(who, `select count(*)::int n from ${t}`))[0].n);
const fails = async (who, sql) => { try { await as(who, sql); return false; } catch { return true; } };
// One running enrolment per course (0058): the price checks below enrol the same student again and again.
const free = (student, course) => db.exec(`reset role; set test.uid = ''; update enrollments set status = 'Abandonné' where student_id = ${student} and course_id = ${course} and status in ('Inscrit', 'En cours')`);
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

assert.ok(!(await fails("S", "insert into students (school_id, full_name, phone) values (1, 'Nouveau', '0555 00 00 02')")), "secretaire can add student");
assert.ok(await fails("S", "insert into students (school_id, full_name, phone) values (2, 'Intrus', '0555 00 00 03')"), "secretaire cannot write to another school");
assert.ok(await fails("S", `insert into school_members (school_id, user_id, role) values (1, '${U.S}', 'director')`), "secretaire cannot promote self");
assert.ok(await fails("S", "insert into teachers (school_id, full_name) values (1, 'Xavier')"), "secretaire cannot add teachers");
assert.ok(await fails("T", "insert into students (school_id, full_name, phone) values (1, 'Xavier', '0555 00 00 04')"), "teacher cannot add students");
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
assert.ok(await fails("D", "update payments set amount = 1200 where amount = 1000"), "an edit needs a reason (0053)");
assert.ok(await fails("D", "update payments set amount = 1200, change_reason = 'oups' where amount = 1000"), "of 5 characters at least");
assert.ok(await fails("D", "update payments set amount = 99999999, change_reason = 'Erreur de saisie' where amount = 1000"), "an edit can't go above what is owed (0053)");
await as("D", "update payments set amount = 1200, method = 'Chèque', change_reason = 'Erreur de saisie' where amount = 1000");
const edited = (await as("D", "select status, changed_at, history from payments where amount = 1200"))[0];
assert.equal(edited.status, "edited", "an edit marks the payment edited");
assert.ok(edited.changed_at, "and dates it");
assert.deepEqual([edited.history.length, edited.history[0].action, edited.history[0].amount, edited.history[0].method], [1, "edited", 1000, "Espèces"], "the old values are kept");
assert.equal(edited.history[0].reason, "Erreur de saisie", "with the reason");
assert.equal((await as("D", "select change_reason from payments where amount = 1200"))[0].change_reason, null, "the reason is not left on the row");
assert.ok(await fails("D", "update payments set history = '[]' where amount = 1200"), "nobody rewrites the history");
await as("D", "update payments set status = 'ok' where amount = 1200");
assert.equal((await as("D", "select status from payments where amount = 1200"))[0].status, "edited", "the status cannot be reset by hand");
assert.ok(await fails("D", "update payments set status = 'deleted' where amount = 1200"), "a deletion needs a reason too");
await as("D", "update payments set status = 'deleted', amount = 5, change_reason = 'Paiement en double' where amount = 1200");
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
assert.ok(!(await fails("T", "insert into attendance values (1, 5, 7, current_date, 'P')")), "teacher records attendance in own group");
assert.equal((await as("T", "update attendance set status = 'A' where group_id = 5 and student_id = 7 and session_date = current_date returning 1")).length, 1, "teacher corrects own attendance");
// 0037: a teacher's register covers today and the 7 days before (their pay counts the days taken).
assert.ok(!(await fails("T", "insert into attendance values (1, 5, 7, current_date - 7, 'P')")), "a register from last week can still be taken");
await assert.rejects(as("T", "insert into attendance values (1, 5, 7, current_date + 2, 'P')"), /7 derniers jours/, "not a future day");
await assert.rejects(as("T", "insert into attendance values (1, 5, 7, current_date - 30, 'P')"), /7 derniers jours/, "nor last month");
assert.ok(!(await fails("S", "insert into attendance values (1, 5, 7, current_date - 30, 'P')")), "the office still can");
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
// 0037: only the names the app makes; "?" or "#" would break the backup's download of every file.
for (const bad of ["1/7/a?b.pdf", "1/7/a#b.pdf", "1/7/a b.pdf", "1/7/carte\u00e9.pdf"])
  assert.ok(await fails("S", `insert into storage.objects (bucket_id, name) values ('student-documents', '${bad}')`), `odd file name rejected: ${bad}`);
assert.ok(!(await fails("S", "insert into storage.objects (bucket_id, name) values ('student-documents', '1/0/certificate-1700000000-1.10.20.30_0.-5.20.30-102c51.jpg')")), "the certificate's name still works");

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
// Discounts (0049): the director writes them in Settings; everyone only picks one.
assert.ok(await fails("S", "insert into discounts (school_id, name, percent) values (1, 'Moi', 90)"), "secretary cannot create a discount");
const half = (await as("D", "insert into discounts (school_id, name, percent) values (1, 'Orphelins', 50) returning id"))[0].id;
assert.equal(await count("S", "discounts"), 1, "secretary sees the discounts");
assert.equal(await count("T", "discounts"), 0, "teacher does not");
await free(6, 1);
assert.ok(await fails("S", "select create_enrollment(1, 6, 1, null, '2026-09-20', 30000, '', 0, 'Espèces')"), "secretary cannot type her own price");
await free(6, 1);
const discounted = (await as("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 22500, '', 0, 'Espèces', null, null, ${half}) as id`))[0].id;
assert.equal((await as("S", `select total, discount_id from enrollments where id = ${discounted}`))[0].discount_id, half, "the chosen discount is kept");
await free(6, 1);
assert.ok(await fails("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 10000, '', 0, 'Espèces', null, null, ${half})`), "the discount must match the price");
assert.ok(await fails("S", `update enrollments set discount_id = null where id = ${discounted}`), "dropping the discount without the full price is refused");
assert.equal((await as("S", `update enrollments set status = 'En cours' where id = ${discounted} returning id`)).length, 1, "a status change still works");
assert.equal((await as("S", `update enrollments set discount_id = null, total = 45000 where id = ${discounted} returning id`)).length, 1, "secretary may switch back to the full price");
await as("D", `update discounts set active = false where id = ${half}`);
await free(6, 1);
assert.ok(await fails("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 22500, '', 0, 'Espèces', null, null, ${half})`), "an inactive discount is no longer offered");
// 0053: the director, and only the director, may set a price of their own (with no discount).
await free(6, 1);
assert.ok(!(await fails("D", "select create_enrollment(1, 6, 1, null, '2026-09-20', 12345, '', 0, 'Espèces')")), "the director may type a price");
const fixedOff = (await as("D", "insert into discounts (school_id, name, amount) values (1, 'Fratrie', 5000) returning id"))[0].id;
await free(6, 1);
assert.ok(await fails("D", `select create_enrollment(1, 6, 1, null, '2026-09-20', 12345, '', 0, 'Espèces', null, null, ${fixedOff})`), "but not with a discount that gives another price");
await free(6, 1);
assert.ok(!(await fails("S", `select create_enrollment(1, 6, 1, null, '2026-09-20', 40000, '', 0, 'Espèces', null, null, ${fixedOff})`)), "a fixed amount off gives the course price minus that amount");
assert.ok(await fails("D", "insert into discounts (school_id, name, percent, amount) values (1, 'Les deux', 10, 1000)"), "a discount is a percentage or an amount, never both");
const before = await count("D", "enrollments");
assert.ok(await fails("S", "select create_enrollment(1, 7, 1, 1, null, 45000, null, 5000, 'Bitcoin')"), "bad payment method rejected");
assert.equal(await count("D", "enrollments"), before, "nothing saved when the payment fails");
assert.ok(await fails("T", "select create_enrollment(1, 7, 1, 5, null, 1, null, 0, 'Espèces')"), "teacher cannot enroll");
assert.ok(await fails("D2", "select create_enrollment(1, 7, 1, 1, null, 1, null, 0, 'Espèces')"), "other school cannot enroll");
// Demo school: a copy of school 1 that its members can read but never change.
await db.exec(`insert into auth.users (id, email) values ('${U.X}', 'demo@formaplus.test');
select setval(pg_get_serial_sequence('schools', 'id'), 10);`);
await db.exec("set test.uid = ''"); // the SQL editor, as in production
await db.exec(fs.readFileSync(new URL("../demo.sql", import.meta.url), "utf8"));
await db.exec(fs.readFileSync(new URL("../demo.sql", import.meta.url), "utf8")); // running it twice is harmless
assert.equal(await count("X", "students"), await count("D", "students"), "demo sees the copied students");
assert.ok(await count("X", "payments") > 0 && await count("X", "attendance_stats") > 0);
assert.equal(await count("X", "students where school_id = 1"), 0, "demo cannot see the real school");
const demo = (await db.query("select id from schools where slug = 'demo'")).rows[0].id;
assert.ok(await fails("X", `insert into students (school_id, full_name, phone) values (${demo}, 'Xavier', '0555 00 00 05')`), "demo cannot add");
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
await as("D", "update payments set status = 'deleted', change_reason = 'Paiement en double' where amount = 2500");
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

// A student with payments is archived, not deleted (0044): clear the payments first.
await db.query("delete from payments where enrollment_id in (select id from enrollments where student_id = 1)"); // only the platform erases payments (0048)
await assert.rejects(as("D", "delete from students where id = 1"), { code: "CL022" }, "nor while something is owed (0061)");
await db.query("delete from enrollments where student_id = 1");
await as("D", "delete from students where id = 1");
const deletedLog = (await as("D", "select old_row, changed from activity_log where table_name = 'students' and action = 'DELETE' order by id desc limit 1"))[0];
assert.equal(deletedLog.old_row.full_name, undefined, "a deleted student leaves no name behind");
assert.equal(Number(deletedLog.old_row.id), 1, "the log still says which student it was");
assert.equal(Number((await as("D", `select count(*)::int n from activity_log
  where jsonb_exists(coalesce(old_row, '{}'), 'phone') or jsonb_exists(coalesce(new_row, '{}'), 'phone')
     or jsonb_exists(coalesce(old_row, '{}'), 'address') or jsonb_exists(coalesce(new_row, '{}'), 'address')`))[0].n), 0,
  "no log entry anywhere holds a phone or an address");

// Payments and enrollments are financial records: they keep everything except free-text notes.
await as("D", "update enrollments set notes = 'situation familiale' where id = 3");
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
assert.equal((await as("D", "update schools set phone = '021 12 34 56' where id = 1 returning id")).length, 1, "director edits contact details");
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
assert.equal((await as("D", "update enrollments set total = total + 1 where id = 3 returning id")).length, 1, "the director may set a price of their own (0053)");
assert.ok(!(await fails("T", `insert into attendance (school_id, group_id, student_id, session_date, status, slot) values (1, 5, 7, current_date, 'L', 0) on conflict (group_id, student_id, session_date, slot)
  do update set school_id = excluded.school_id, group_id = excluded.group_id, student_id = excluded.student_id, session_date = excluded.session_date, status = excluded.status, slot = excluded.slot`)), "attendance upsert (as the app sends it) still works");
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
// 0036: invite-user only takes back a login that this same school removed.
const former = async (school) => (await db.query(`select public.former_member_id(${school}, ' Parti@Ecole.dz ') as id`)).rows[0].id;
assert.equal(await former(1), null, "a login with no school but no past here is nobody's to take");
await db.exec(`insert into school_members (school_id, user_id, role) values (1, '${U.O}', 'secretaire'); delete from school_members where user_id = '${U.O}';`);
assert.equal(await former(1), U.O, "the school that removed it may bring it back");
assert.equal(await former(2), null, "another school may not");
assert.ok(await fails("D", "select public.former_member_id(1, 'parti@ecole.dz')"), "and a director cannot call it");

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
const canWrite = async () => !(await fails("S", "insert into students (school_id, full_name, phone) values (1, 'Test Abo', '0555 00 00 06')"));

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

// 0025 and 0056: a course decides how many sessions make its month, from the day it is changed. The
// dropped Maths pupil above had five counted sessions: two months at 4, and both stay owed.
await db.exec(`set test.uid = ''; update courses set sessions_per_month = 8 where id = ${ids.course}`);
assert.equal((await balanceOf()).months_due, 2, "eight sessions per month from today: the months already started do not change");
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
await assert.rejects(as("D2", "insert into students (school_id, full_name, phone) values (2, 'Alpha', '0550000005'), (2, 'Bravo', '0550000006')"), /Limite/, "an import that crosses the limit is refused whole");
assert.equal(await count("D2", "students"), 3, "and adds nobody");

// Packs: the director asks, nobody in the school can mark one paid, payment raises the limit.
assert.ok(await fails("S", "insert into student_packs (school_id, pack) values (1, 500)"), "a secretaire cannot order a pack");
assert.ok(!(await fails("D", "insert into student_packs (school_id, pack) values (1, 500)")), "the director can");
assert.ok(await fails("D", "update student_packs set status = 'payé'"), "and cannot mark it paid");
assert.ok(await fails("D", "update schools set student_limit = 99999 where id = 1"), "nor raise the limit by hand");
await db.exec("set test.uid = ''; begin; update student_packs set status = 'payé' where school_id = 1");
assert.equal((await db.query("select student_limit from schools where id = 1")).rows[0].student_limit, null, "a school without a limit keeps none (0059)");
await db.exec("rollback; update schools set student_limit = 500 where id = 1; update student_packs set status = 'payé' where school_id = 1");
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

// 0036: no single cap a stranger can fill for everyone. Five an hour per connection...
const fromIp = async (ip, email) => { await db.exec(`set request.headers = '{"cf-connecting-ip": "${ip}"}'`);
  try { return !(await anonFails(`select place_order('École IP', null, 'Alger', 'Visiteur', '${email}', '0555000200', 'standard', 'monthly', null)`)); }
  finally { await db.exec(`reset request.headers`); } };
for (let i = 0; i < 5; i++) assert.ok(await fromIp("192.0.2.1", `ip${i}@ecole.dz`), "five orders from one connection");
assert.ok(!(await fromIp("192.0.2.1", "ip5@ecole.dz")), "the sixth from that connection is refused");
assert.ok(await fromIp("192.0.2.2", "ip6@ecole.dz"), "another connection still gets through");
assert.equal((await db.query(`select count(*)::int n from orders where ip_hash is not null`)).rows[0].n, 6, "the connection is kept, hashed");
// ...and a flood of orders past the platform ceiling no longer stops free trials (checked just below).
await db.exec(`insert into orders (school_name, wilaya, director_name, email, phone, plan, billing)
  select 'Flood', 'Alger', 'Directeur Flood', 'flood' || g || '@x.dz', '0555000300', 'standard', 'monthly' from generate_series(1, 300) g`);
await assert.rejects(anon("select place_order('École Flood', null, 'Alger', 'Visiteur', 'apres@ecole.dz', '0555000301', 'standard', 'monthly', null)"), /en ce moment/, "past 300 orders an hour, orders wait");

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
assert.ok(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Élève Essai Bis', '0661000002')`), "read-only after it");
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
assert.equal((await db.query(`select delete_after = private.today() + 30 as in30 from schools where id = ${trialSchool}`)).rows[0].in30, true, "the team's yes sets the deletion 30 days ahead");
assert.ok(await fails("TR", `insert into students (school_id, full_name, phone) values (${trialSchool}, 'Pendant', '0661000005')`), "the school is read-only meanwhile");
assert.ok(await fails("TR", `insert into student_packs (school_id, pack) values (${trialSchool}, 500)`), "a read-only school asks no pack (0037)");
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

// Field limits (0038): the database refuses what the forms refuse, even when the API is called directly.
const someStudent = "(select min(id) from students where school_id = 1)";
for (const [sql, why] of [
  ["update teachers set full_name = '''; drop table teachers; --' where id = 1", "a name with SQL in it"],
  ["update teachers set phone = '12345' where id = 1", "a phone that is not Algerian"],
  ["update teachers set email = 'nope' where id = 1", "an email without @"],
  [`update students set full_name = 'Ali 2' where id = ${someStudent}`, "a student name with a digit"],
  [`update students set parent_phone = '0555' where id = ${someStudent}`, "a short parent phone"],
]) assert.ok(await fails("D", sql), `refuses ${why}`);
assert.equal((await as("D", "update teachers set full_name = 'Aït-Ahmed Zoé', phone = '+213 661 20 38 11', email = 'zoe@ecole.dz' where id = 1 returning 1")).length, 1, "accepts a well-formed teacher");
assert.equal((await as("D", `update students set full_name = 'محفوظ جلال', phone = '021 12 34 56' where id = ${someStudent} returning 1`)).length, 1, "accepts an Arabic name and a landline");
console.log("field limits: ok");

// Course prices (0039, with 0049): an enrolment is the course price or a Settings discount, nothing else.
{
  const [{ id: courseId, price }] = (await db.query("select id, price from courses where school_id = 1 and billing = 'total' order by id limit 1")).rows;
  const studentId = (await db.query("select min(id) id from students where school_id = 1")).rows[0].id;
  const enroll = async (who, amount) => (await free(studentId, courseId), fails(who, `insert into enrollments (school_id, student_id, course_id, enrolled_on, status, total) values (1, ${studentId}, ${courseId}, current_date, 'Inscrit', ${amount})`));
  assert.ok(!(await enroll("S", price)), "secretaire enrolls at the course price");
  assert.ok(await enroll("S", price - 1000), "secretaire cannot type another price");
  assert.ok(!(await enroll("D", price - 1000)), "the director can (0053)");
  assert.ok(await fails("S", `update courses set price = 1 where id = ${courseId}`), "secretaire cannot change a course price");
  assert.ok(!(await fails("S", `update courses set short_name = 'Court' where id = ${courseId}`)), "but still edits the rest of the course");
  assert.equal((await as("D", `update courses set price = ${price + 1000} where id = ${courseId} returning 1`)).length, 1, "the director changes the price");
  assert.ok(await fails("S", `update courses set sessions_per_month = 8 where id = ${courseId}`), "nor how many sessions a month buys");
  assert.ok(await fails("S", "insert into courses (school_id, name, short_name, duration, price) values (1, 'Copie pas chère', 'Copie', '3 mois', 100)"), "secretaire cannot create a course");
  assert.equal((await as("S", `delete from courses where id = ${courseId} returning 1`)).length, 0, "nor delete one");
  assert.ok(!(await fails("D", "insert into courses (school_id, name, short_name, duration, price) values (1, 'Nouvelle formation', 'Nouvelle', '3 mois', 30000)")), "the director creates courses");
  assert.ok(await count("S", "courses") > 0, "secretaire still reads the courses");
  console.log("course prices: ok");
}

// Payment proofs (0040): a transfer or a cheque is recorded with an uploaded proof; cash needs none.
{
  const [{ id: enrollmentId, student_id: studentId }] = (await db.query("select id, student_id from enrollments where school_id = 1 and monthly_fee is null order by id limit 1")).rows;
  const pay = (who, method, proof) => fails(who, `insert into payments (school_id, enrollment_id, amount, method, proof_path) values (1, ${enrollmentId}, 100, '${method}', ${proof ? `'${proof}'` : "null"})`);
  const path = `1/${studentId}/proof-1-cheque.jpg`;
  assert.ok(!(await pay("S", "Espèces", null)), "cash needs no proof");
  assert.ok(await pay("S", "Virement", null), "a transfer without proof is refused");
  assert.ok(await pay("S", "Chèque", null), "a cheque without proof is refused");
  assert.ok(await pay("S", "Chèque", path), "a proof that was never uploaded is refused");
  await db.exec(`insert into storage.objects (bucket_id, name) values ('student-documents', '${path}'), ('student-documents', '1/999999/proof-1-x.jpg')`);
  assert.ok(!(await pay("S", "Chèque", path)), "a cheque with its uploaded proof is recorded");
  assert.ok(await pay("S", "Virement", "1/999999/proof-1-x.jpg"), "another student's proof is refused");
  assert.ok(await pay("D", "Virement", null), "the director needs a proof too");
  const course = (await db.query("select id, price from courses where school_id = 1 and billing = 'total' order by id limit 1")).rows[0];
  const viaForm = async (proof) => (await free(studentId, course.id), fails("S", `select public.create_enrollment(1, ${studentId}, ${course.id}, null, current_date, ${course.price}, '', 1000, 'Virement', null, ${proof ? `'${proof}'` : "null"})`));
  assert.ok(await viaForm(null), "an enrollment's first transfer needs its proof");
  assert.ok(!(await viaForm(path)), "and is recorded with it");
  console.log("payment proofs: ok");
}

// Changing a proof later (0041): only through change_payment_proof, with a reason, and every change kept.
{
  const [{ id: paymentId, student_id: studentId, proof_path: before }] = (await db.query(
    "select p.id, e.student_id, p.proof_path from payments p join enrollments e on e.id = p.enrollment_id where p.school_id = 1 and p.proof_path is not null order by p.id limit 1")).rows;
  const fresh = `1/${studentId}/proof-2-new.pdf`;
  await db.exec(`insert into storage.objects (bucket_id, name) values ('student-documents', '${fresh}')`);
  const change = (who, path, reason) => fails(who, `select public.change_payment_proof(${paymentId}, '${path}', '${reason}')`);
  assert.ok(await change("S", fresh, ""), "a change needs its reason");
  assert.ok(await change("S", fresh, "oups"), "a reason of at least 5 characters");
  assert.ok(await change("S", `1/${studentId}/proof-9-never.pdf`, "Mauvais fichier joint"), "the new file must have been uploaded");
  assert.ok(await change("T", fresh, "Mauvais fichier joint"), "a teacher cannot change a proof");
  assert.ok(await change("D2", fresh, "Mauvais fichier joint"), "another school cannot either");
  assert.ok(await fails("S", `update payments set proof_path = '${fresh}' where id = ${paymentId}`), "nor can the office write the column directly");
  assert.ok(await fails("S", `insert into payment_proof_changes (school_id, payment_id, new_path, reason) values (1, ${paymentId}, '${fresh}', 'faux historique')`), "nor write the history");
  assert.ok(!(await change("S", fresh, "Mauvais fichier joint")), "the secretary changes it with a reason");
  const [row] = await as("S", `select old_path, new_path, reason, changed_by_name from payment_proof_changes where payment_id = ${paymentId}`);
  assert.deepEqual([row.old_path, row.new_path, row.reason], [before, fresh, "Mauvais fichier joint"], "the history keeps the old file, the new one and why");
  assert.equal((await db.query(`select proof_path from payments where id = ${paymentId}`)).rows[0].proof_path, fresh, "the payment now points to the new proof");
  assert.equal((await as("T", "select count(*)::int n from payment_proof_changes"))[0].n, 0, "a teacher does not read the history");
  assert.ok(await fails("S", `delete from payments where id = ${paymentId}`) || (await db.query(`select 1 from payments where id = ${paymentId}`)).rows.length === 1, "the secretary cannot delete a payment");
  console.log("proof changes: ok");
}

// Who recorded a payment and when (0042): stamped by the server, not by the browser, and fixed.
{
  await db.exec(`update school_members set full_name = 'Amina Secrétaire' where user_id = '${U.S}'`);
  const enrollmentId = (await db.query("select id from enrollments where school_id = 1 and monthly_fee is null order by id limit 1")).rows[0].id;
  const [row] = await as("S", `insert into payments (school_id, enrollment_id, amount, method, created_at, recorded_by_name, recorded_by_role)
    values (1, ${enrollmentId}, 100, 'Espèces', '2020-01-01', 'Faux nom', 'director') returning id, created_at, recorded_by, recorded_by_name, recorded_by_role`);
  assert.deepEqual([row.recorded_by, row.recorded_by_name, row.recorded_by_role], [U.S, "Amina Secrétaire", "secretaire"], "the author is the signed-in member, whatever the browser sends");
  assert.ok(Date.now() - new Date(row.created_at).getTime() < 60_000, "and the time is now, not a typed one");
  assert.ok(await fails("D", `update payments set recorded_by_name = 'Autre' where id = ${row.id}`), "not even the director changes the author");
  assert.ok(await fails("D", `update payments set created_at = '2020-01-01' where id = ${row.id}`), "nor the time");
  // Payments from before 0042 get their author back from the activity log.
  // As the platform (no signed-in user), like a migration: the guard lets it through.
  await db.exec(`set test.uid = ''; update payments set recorded_by = null, recorded_by_name = null, recorded_by_role = null where id = ${row.id}`);
  const backfill = fs.readFileSync(new URL("../migrations/0042_payment_recorded_by.sql", import.meta.url), "utf8").split("-- Payments recorded before today")[1].split("\n").slice(1).join("\n");
  await db.exec(backfill);
  const [after] = (await db.query(`select recorded_by_name, recorded_by_role from payments where id = ${row.id}`)).rows;
  assert.deepEqual([after.recorded_by_name, after.recorded_by_role], ["Amina Secrétaire", "secretaire"], "the backfill finds the author in the activity log");
  console.log("payment author: ok");
}

// Records kept (0044): what holds history is cancelled or archived, not wiped; every change is logged.
{
  await db.exec("set test.uid = ''");
  // 1. Groups: only the director deletes one, and never once it has attendance.
  const [{ id: heldGroup }] = (await db.query("select group_id id from attendance where school_id = 1 limit 1")).rows;
  assert.ok(await fails("D", `delete from groups where id = ${heldGroup}`), "a group with attendance is cancelled, not deleted");
  const [{ id: emptyGroup }] = await as("S", "insert into groups (school_id, name, course_id, capacity) values (1, 'Groupe vide', (select min(id) from courses where school_id = 1), 10) returning id");
  assert.equal((await as("S", `delete from groups where id = ${emptyGroup} returning id`)).length, 0, "the secretary cannot delete a group");
  assert.equal((await as("D", `delete from groups where id = ${emptyGroup} returning id`)).length, 1, "the director deletes a group with no attendance");

  // 2. Students: one with payments is archived, not deleted; only the director archives.
  const [{ id: payer }] = (await db.query("select e.student_id id from payments p join enrollments e on e.id = p.enrollment_id where p.school_id = 1 limit 1")).rows;
  assert.ok(await fails("D", `delete from students where id = ${payer}`), "a student with payments cannot be deleted");
  assert.ok(await fails("D", `update students set archived_at = now() where id = ${payer}`), "archiving goes through archive_student only");
  assert.ok(await fails("S", `select public.archive_student(${payer}, true)`), "the secretary cannot archive");
  await db.exec(`update school_members set full_name = 'Karim Directeur' where user_id = '${U.D}'`);
  await as("D", `select public.archive_student(${payer}, true)`);
  const [archived] = (await db.query(`select archived_at, archived_by_name from students where id = ${payer}`)).rows;
  assert.ok(archived.archived_at, "the archive says when");
  assert.equal(archived.archived_by_name, "Karim Directeur", "and by whom");
  assert.equal((await db.query(`select count(*)::int n from enrollments where student_id = ${payer} and status in ('Inscrit', 'En cours')`)).rows[0].n, 0, "running enrollments stop");
  assert.equal((await db.query(`select count(*)::int n from group_students where student_id = ${payer}`)).rows[0].n, 0, "the student leaves their groups");
  assert.ok((await db.query(`select count(*)::int n from payments p join enrollments e on e.id = p.enrollment_id where e.student_id = ${payer}`)).rows[0].n > 0, "payments are kept");
  await as("D", `select public.archive_student(${payer}, false)`);
  assert.equal((await db.query(`select archived_at from students where id = ${payer}`)).rows[0].archived_at, null, "the director restores the student");
  const archiveLogs = await as("D", `select old_row, new_row, changed from activity_log where table_name = 'students' and action = 'UPDATE' order by id desc limit 2`);
  assert.ok(archiveLogs[0].old_row.archived_at && !archiveLogs[0].new_row.archived_at, "restoring is logged with its before and after");
  assert.ok(!archiveLogs[1].old_row.archived_at && archiveLogs[1].new_row.archived_at, "and so is archiving");

  // 3. Documents: only the director deletes one; a file still in use stays in storage for the secretary.
  const [{ id: docStudent }] = (await db.query("select min(id) id from students where school_id = 1")).rows;
  const [{ id: docId }] = await as("S", `insert into student_documents (school_id, student_id, type, file_path) values (1, ${docStudent}, 'CIN', '1/${docStudent}/cin.pdf') returning id`);
  await db.exec(`insert into storage.objects (bucket_id, name) values ('student-documents', '1/${docStudent}/cin.pdf'), ('student-documents', '1/${docStudent}/loose.pdf')`);
  assert.equal((await as("S", `delete from student_documents where id = ${docId} returning id`)).length, 0, "the secretary cannot delete a document");
  assert.equal((await as("S", `delete from storage.objects where name = '1/${docStudent}/cin.pdf' returning id`)).length, 0, "nor its file while it is in use");
  assert.equal((await as("S", `delete from storage.objects where name = '1/${docStudent}/loose.pdf' returning id`)).length, 1, "an unused file (a failed save) can still be cleaned up");
  assert.equal((await as("D", `delete from student_documents where id = ${docId} returning id`)).length, 1, "the director deletes a document");
  assert.equal((await as("D", `delete from storage.objects where name = '1/${docStudent}/cin.pdf' returning id`)).length, 1, "and its file");
  assert.ok((await as("D", `select 1 from activity_log where table_name = 'student_documents' and action = 'DELETE'`)).length, "the deletion is logged");

  // 4. Notes: the office adds, edits and deletes them (0048 brought edit and delete back).
  const [{ id: noteId }] = await as("S", `insert into student_notes (school_id, student_id, body) values (1, ${docStudent}, 'Appel des parents') returning id`);
  assert.equal((await as("S", `update student_notes set body = 'Changé' where id = ${noteId} returning id`)).length, 1, "the office edits a note");
  assert.equal((await as("S", `delete from student_notes where id = ${noteId} returning id`)).length, 1, "and deletes it");
  assert.equal((await as("T", `select count(*)::int n from student_notes`))[0].n, 0, "a teacher still reads no notes");

  // 5. Activity log: catalogue, groups and attendance changes are logged, without a teacher's personal details.
  await as("D", "update courses set name = name || ' ' where id = (select min(id) from courses where school_id = 1)");
  await as("D", "update teachers set phone = '0555 11 22 33' where id = (select min(id) from teachers where school_id = 1)");
  const teacherLog = (await as("D", "select old_row, new_row, changed from activity_log where table_name = 'teachers' order by id desc limit 1"))[0];
  assert.deepEqual(teacherLog.changed, ["phone"], "the log names the changed field");
  assert.equal(teacherLog.new_row.phone, undefined, "but keeps no teacher phone");
  for (const table of ["courses", "groups", "student_notes"]) {
    assert.ok((await as("D", `select 1 from activity_log where table_name = '${table}' limit 1`)).length, `${table} changes are logged`);
  }
  console.log("records kept: ok");
}

// Complaints (0045): recorded and followed by the office, never deleted, every step kept.
{
  await db.exec("set test.uid = ''");
  await db.exec(`update school_members set full_name = 'Amina Secrétaire' where user_id = '${U.S}'`);
  const [{ id: student }] = (await db.query("select min(id) id from students where school_id = 1")).rows;
  const [c] = await as("S", `insert into complaints (school_id, student_id, source, category, subject, details, status, reported_by_name, created_at)
    values (1, ${student}, 'Parent', 'Paiement', 'Reçu non remis', 'Le parent n''a pas reçu le reçu de décembre.', 'Résolu', 'Quelqu''un', '2020-01-01') returning id, status, reported_by_name, created_at`);
  assert.deepEqual([c.status, c.reported_by_name], ["Ouvert", "Amina Secrétaire"], "a new complaint is open, reported by the signed-in user");
  assert.ok(new Date(c.created_at).getFullYear() > 2020, "and dated now, whatever the form sends");
  assert.equal((await as("T", "select count(*)::int n from complaints"))[0].n, 0, "a teacher sees no complaint");
  assert.equal((await as("D2", "select count(*)::int n from complaints"))[0].n, 0, "nor does another school");
  assert.ok(await fails("S", `update complaints set status = 'Résolu' where id = ${c.id}`), "the status moves only with a follow-up");
  assert.ok(await fails("S", `select public.complaint_step(${c.id}, 'ok', 'Résolu')`), "a follow-up says what was done");
  await as("S", `select public.complaint_step(${c.id}, E'Appelé le parent.\\nReçu réimprimé.', 'En cours')`);
  await as("D", `select public.complaint_step(${c.id}, 'Reçu remis en main propre.', 'Résolu')`);
  const [closed] = (await db.query(`select status, closed_at, closed_by_name from complaints where id = ${c.id}`)).rows;
  assert.ok(closed.status === "Résolu" && closed.closed_at && closed.closed_by_name === "Karim Directeur", "closing says when and by whom");
  assert.ok(await fails("S", `update complaints set subject = 'Autre chose' where id = ${c.id}`), "a closed complaint is read-only");
  assert.ok(await fails("S", `select public.complaint_step(${c.id}, 'Encore une remarque', null)`), "it takes a step only to reopen");
  await as("S", `select public.complaint_step(${c.id}, 'Le parent rappelle : reçu illisible.', 'Ouvert')`);
  assert.equal((await db.query(`select closed_at from complaints where id = ${c.id}`)).rows[0].closed_at, null, "reopening clears the closure");
  assert.equal((await as("S", `update complaints set subject = 'Reçu illisible' where id = ${c.id} returning id`)).length, 1, "an open complaint can be edited");
  const steps = await as("S", `select old_status, new_status, author_name from complaint_steps where complaint_id = ${c.id} order by id`);
  assert.deepEqual(steps.map((s) => [s.old_status, s.new_status, s.author_name]),
    [["Ouvert", "En cours", "Amina Secrétaire"], ["En cours", "Résolu", "Karim Directeur"], ["Résolu", "Ouvert", "Amina Secrétaire"]], "every step is kept with its author");
  assert.equal((await as("D", `delete from complaints where id = ${c.id} returning id`)).length, 0, "nobody deletes a complaint, not even the director");
  assert.equal((await as("D", `delete from complaint_steps where complaint_id = ${c.id} returning id`)).length, 0, "nor a step");
  assert.ok(await fails("D", `insert into complaint_steps (school_id, complaint_id, body) values (1, ${c.id}, 'Faux suivi ajouté')`), "steps are written by complaint_step only");
  const [log] = await as("D", `select new_row from activity_log where table_name = 'complaints' order by id desc limit 1`);
  assert.equal(log.new_row.subject, undefined, "the log keeps no free text");
  console.log("complaints: ok");
}

// Algiers days (0046): no function or default counts days in the server's UTC date.
{
  const utc = (await db.query(`select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosrc ~* '\\mcurrent_date\\M'`)).rows.map((row) => row.sig);
  assert.deepEqual(utc, [], "no function uses current_date (the UTC day)");
  const defaults = (await db.query(`select column_default d from information_schema.columns where table_schema = 'public'
    and ((table_name, column_name) in (('payments', 'paid_on'), ('enrollments', 'enrolled_on')))`)).rows.map((row) => row.d);
  assert.ok(defaults.every((d) => d.includes("private.today()")), "payment and enrolment dates default to the Algiers day");
  // Whatever the session's timezone, "today" is Algiers' today (UTC+1, no daylight saving).
  for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
    await db.exec(`set timezone = '${zone}'`);
    const [row] = (await db.query("select private.today() = (now() at time zone 'Africa/Algiers')::date same, private.today() = ((now() at time zone 'UTC') + interval '1 hour')::date plus_one")).rows;
    assert.ok(row.same && row.plus_one, `private.today() is the Algiers day with the session in ${zone}`);
  }
  await db.exec("set timezone = 'Africa/Algiers'");
  // A payment saved without a date gets the Algiers day.
  const [{ id: enrollmentId }] = (await db.query("select min(id) id from enrollments where school_id = 1")).rows;
  await db.exec("set test.uid = ''; set timezone = 'UTC'");
  const [p] = (await db.query(`insert into payments (school_id, enrollment_id, amount, method) values (1, ${enrollmentId}, 100, 'Espèces') returning paid_on = private.today() ok`)).rows;
  assert.ok(p.ok, "a payment saved without a date is dated in Algiers time");
  await db.exec("set timezone = 'Africa/Algiers'");
  console.log("algiers days: ok");
}

// School details (0047).
{
  await db.exec("set test.uid = ''");
  for (const [column, bad] of [["name", "X"], ["phone", "0555"], ["email", "pas-un-email"], ["address", "a".repeat(201)]]) {
    assert.ok(await fails("D", `update schools set ${column} = '${bad}' where id = 1`), `a school ${column} like "${bad.slice(0, 12)}" is refused`);
  }
  assert.equal((await as("D", "update schools set phone = '0661 23 45 67', email = 'contact@ecole.dz' where id = 1 returning id")).length, 1, "valid details are saved");

  console.log("school details: ok");
}

// Who added and who last changed a record (0054): set by the database, never by the browser.
{
  await db.exec("set test.uid = ''");
  await db.exec(`update school_members set full_name = 'Amina Secrétaire' where user_id = '${U.S}'`);
  await db.exec(`update school_members set full_name = 'Karim Directeur' where user_id = '${U.D}'`);
  const [added] = await as("S", "insert into students (school_id, full_name, phone, created_by_name, updated_by_name) values (1, 'Nadia Stamp', '0661 00 00 01', 'Quelqu''un', 'Faux') returning id, created_by_name, created_at, updated_by_name");
  assert.deepEqual([added.created_by_name, added.updated_by_name], ["Amina Secrétaire", null], "the author is the member signed in, whatever the app sends");
  assert.ok(Date.now() - new Date(added.created_at).getTime() < 60_000, "and the time is now");
  const [changed] = await as("D", `update students set phone = '0661 00 00 02' where id = ${added.id} returning created_by_name, updated_by_name, updated_at`);
  assert.deepEqual([changed.created_by_name, changed.updated_by_name], ["Amina Secrétaire", "Karim Directeur"], "a change keeps the author and stamps who changed it");
  assert.ok(changed.updated_at, "and when");
  await fails("S", `update students set created_by_name = 'Personne', updated_by_name = 'Personne' where id = ${added.id}`); // refused, or overwritten
  const [kept] = await as("S", `select created_by_name, updated_by_name from students where id = ${added.id}`);
  assert.deepEqual([kept.created_by_name, kept.updated_by_name], ["Amina Secrétaire", "Karim Directeur"], "nobody rewrites the stamps");
  const [note] = await as("S", `insert into student_notes (school_id, student_id, body) values (1, ${added.id}, 'Appelé les parents') returning created_by_name`);
  assert.equal(note.created_by_name, "Amina Secrétaire", "notes are stamped too");
  const [log] = await as("D", `select changed from activity_log where table_name = 'students' and action = 'UPDATE' and (new_row ->> 'id')::bigint = ${added.id} order by id limit 1`);
  assert.deepEqual(log.changed, ["phone"], "the log names the real change, not the stamps");
  console.log("record stamps: ok");
}

// Date limits (0055).
{
  await db.exec("set test.uid = ''");
  const [{ id }] = await as("S", "insert into students (school_id, full_name, phone) values (1, 'Dina Dates', '0661 00 00 03') returning id");
  await assert.rejects(as("S", `update students set dob = '5555-11-04' where id = ${id}`), /Date impossible/, "a date of birth in 5555 is refused");
  assert.ok(await fails("S", `update students set dob = '1899-12-31' where id = ${id}`), "and before 1900");
  assert.ok(await fails("S", `update students set dob = private.today() + 1 where id = ${id}`), "and in the future");
  assert.ok(!(await fails("S", `update students set dob = '2012-11-04' where id = ${id}`)), "a real one is saved");
  const [{ id: enr }] = (await db.query("select id from enrollments where school_id = 1 order by id limit 1")).rows;
  await assert.rejects(db.query(`update enrollments set enrolled_on = '1999-12-31' where id = ${enr}`), /Date impossible/, "an enrolment before 2000 is refused");
  await assert.rejects(db.query("update payments set paid_on = '2101-01-01' where id = (select min(id) from payments where school_id = 1)"), /Date impossible/, "a payment after 2100 is refused");
  await assert.rejects(db.query("update groups set ends_on = '2200-01-01' where id = (select min(id) from groups where school_id = 1)"), /Date impossible/, "a group date after 2100 is refused");
  // A wrong date saved before 0055 does not block other changes to the row.
  await db.exec(`alter table students disable trigger check_dates; update students set dob = '5555-11-04' where id = ${id}; alter table students enable trigger check_dates`);
  assert.ok(!(await fails("S", `update students set phone = '0661 00 00 04' where id = ${id}`)), "an old wrong date does not block other edits");
  console.log("date limits: ok");
}
