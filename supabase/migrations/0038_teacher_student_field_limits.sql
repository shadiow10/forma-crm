-- What a teacher's or a student's details may hold, kept here as well as in the forms
-- (client/src/lib/validate.ts): the forms can be skipped by calling the API directly.
--   names   letters, spaces, - ' . only (no digits, markup or punctuation), 2 to 80 characters
--           (a student's full_name is "NOM Prénom", so up to 161)
--   phones  an Algerian mobile (0 + 5/6/7 + 8 digits) or landline (0 + 2/3/4 + 7 digits), with
--           spaces, dots, dashes or brackets between the digits, +213 or 00213 for the leading 0
--   emails  name@domain.tld, up to 160 characters
--   text    up to 120 characters (an address 200), no control characters
-- NOT VALID: rows saved before today are not checked now, so the migration cannot fail on old
-- data; any insert, and any update of an old row, must meet the rules.

create function private.ok_name(value text, max_length integer) returns boolean
language sql immutable set search_path = '' as $$
  select value is null or (char_length(value) between 2 and max_length
    and value !~ '[[:digit:][:cntrl:]<>{}()\[\];=@#$%*_|\\"!?/+&:,`^~]'
    and value ~ '^[^ .''’-]');
$$;

create function private.ok_phone(value text) returns boolean
language sql immutable set search_path = '' as $$
  select value is null or regexp_replace(value, '[[:space:].()-]', '', 'g')
    ~ '^(\+213|00213|0)([567][0-9]{8}|[234][0-9]{7})$';
$$;

create function private.ok_email(value text) returns boolean
language sql immutable set search_path = '' as $$
  select value is null or (char_length(value) <= 160 and value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$');
$$;

create function private.ok_text(value text, max_length integer) returns boolean
language sql immutable set search_path = '' as $$
  select value is null or (char_length(value) <= max_length and value !~ '[[:cntrl:]]');
$$;

alter table public.teachers
  add constraint teachers_full_name_ok check (private.ok_name(full_name, 80)) not valid,
  add constraint teachers_subject_ok check (private.ok_text(subject, 120)) not valid,
  add constraint teachers_phone_ok check (private.ok_phone(phone)) not valid,
  add constraint teachers_email_ok check (private.ok_email(email)) not valid,
  add constraint teachers_amounts_ok check (hourly_rate <= 100000000 and monthly_salary <= 100000000 and per_student_rate <= 100000000) not valid;

alter table public.students
  add constraint students_full_name_ok check (private.ok_name(full_name, 161)) not valid,
  add constraint students_last_name_ok check (private.ok_name(last_name, 80)) not valid,
  add constraint students_first_name_ok check (private.ok_name(first_name, 80)) not valid,
  add constraint students_parent_name_ok check (private.ok_name(parent_name, 80)) not valid,
  add constraint students_phone_ok check (private.ok_phone(phone)) not valid,
  add constraint students_parent_phone_ok check (private.ok_phone(parent_phone)) not valid,
  add constraint students_email_ok check (private.ok_email(email)) not valid,
  add constraint students_address_ok check (private.ok_text(address, 200)) not valid;
