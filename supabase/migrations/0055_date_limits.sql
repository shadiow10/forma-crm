-- Impossible dates are refused (testing, error 3: a student saved with a date of birth in 5555).
-- The app now checks every date field; the database refuses the same values, so nothing else can
-- save them either:
-- * a date of birth: from 01/01/1900, never after today (Algiers day);
-- * a payment, an enrolment, a group's first and last class: between 01/01/2000 and 31/12/2100.
-- Checked when a row is added, or when that date itself changes. Rows already saved are not
-- rechecked, and changing something else on them (a name, a status) still works, so an old wrong
-- date never blocks other edits or a later migration (see 0054 and old_rows.test.mjs). The one
-- already in the live database (4 November 5555) is corrected by hand.

create function private.check_dates()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_col text;
  v_new date;
  v_old date;
  v_min date;
  v_max date;
begin
  foreach v_col in array tg_argv loop
    v_new := (to_jsonb(new) ->> v_col)::date;
    v_old := case when tg_op = 'UPDATE' then (to_jsonb(old) ->> v_col)::date end;
    continue when v_new is null or (tg_op = 'UPDATE' and v_new is not distinct from v_old);
    if v_col = 'dob' then
      v_min := date '1900-01-01'; v_max := private.today();
    else
      v_min := date '2000-01-01'; v_max := date '2100-12-31';
    end if;
    if v_new < v_min or v_new > v_max then
      raise exception 'Date impossible (%) : elle doit être entre le % et le %.', to_char(v_new, 'DD/MM/YYYY'),
        to_char(v_min, 'DD/MM/YYYY'), to_char(v_max, 'DD/MM/YYYY') using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;

create trigger check_dates before insert or update on public.students
  for each row execute function private.check_dates('dob');
create trigger check_dates before insert or update on public.payments
  for each row execute function private.check_dates('paid_on');
create trigger check_dates before insert or update on public.enrollments
  for each row execute function private.check_dates('enrolled_on');
create trigger check_dates before insert or update on public.groups
  for each row execute function private.check_dates('starts_on', 'ends_on');
