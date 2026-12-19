// Migrations over data saved before their rules: rows that break the "not valid" checks of
// 0038/0047 (a name with a digit, an old phone format) must not stop a later migration that
// rewrites them, as 0054's backfill first did on the live database (a test student "y1nis hh").
// Run: node supabase/tests/old_rows.test.mjs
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
alter default privileges in schema public grant all on tables to authenticated; alter default privileges in schema public grant usage, select on sequences to authenticated;`);
const dir = new URL("../migrations/", import.meta.url);
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
const run = async (keep) => { for (const file of files.filter(keep)) await db.exec(fs.readFileSync(new URL(file, dir), "utf8")); };

await run((file) => file < "0038");
// Saved before 0038: a digit in the name, a phone with a letter, and a trace in the activity log
// so the backfill rewrites the row.
await db.exec(`insert into schools (id, name, slug) values (1, 'École', 'ecole');
insert into students (id, school_id, full_name, phone) values (1, 1, 'y1nis hh', '0560x');
insert into activity_log (school_id, actor, actor_name, table_name, action, new_row)
  values (1, gen_random_uuid(), 'Directeur', 'students', 'INSERT', '{"id": 1}');`);
await run((file) => file >= "0038");

assert.deepEqual((await db.query("select full_name, created_by_name from students where id = 1")).rows[0],
  { full_name: "y1nis hh", created_by_name: "Directeur" }, "the old row is stamped and otherwise left as it was");
const kept = (await db.query(`select conname, convalidated from pg_constraint
  where conrelid = 'public.students'::regclass and conname in ('students_full_name_ok', 'students_phone_ok') order by conname`)).rows;
assert.deepEqual(kept, [{ conname: "students_full_name_ok", convalidated: false }, { conname: "students_phone_ok", convalidated: false }],
  "the checks are back, still not valid");
await assert.rejects(db.query("insert into students (school_id, full_name, phone) values (1, 'r2d2', '0560000000')"), /students_full_name_ok/,
  "and they still refuse a new bad row");
console.log("old rows: ok");
