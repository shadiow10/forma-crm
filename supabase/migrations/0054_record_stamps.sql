-- "Added by … on …" and "Last changed by … on …" on the main records, so the office sees who did
-- what without opening the activity log. Set by the database from the signed-in member, never from
-- what the browser sends: whatever the app writes in these columns is replaced here.
-- The name is kept as it was that day, so it still reads right after the member leaves.
-- The platform (no signed-in user: seed, support scripts, the demo) leaves the stamps as they are.
do $$
declare t text;
begin
  foreach t in array array['students', 'enrollments', 'student_notes', 'groups', 'courses', 'teachers', 'rooms', 'discounts'] loop
    execute format('alter table public.%I add column created_by_name text, add column updated_at timestamptz, add column updated_by_name text', t);
  end loop;
end $$;

create function private.stamp_record()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if auth.uid() is null then return new; end if;
  select coalesce(nullif(trim(m.full_name), ''), m.email) into v_name
    from public.school_members m where m.school_id = new.school_id and m.user_id = auth.uid();
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by_name := v_name;
    new.updated_at := null;
    new.updated_by_name := null;
  else
    new.created_at := old.created_at;
    new.created_by_name := old.created_by_name;
    if to_jsonb(new) - array['updated_at', 'updated_by_name'] = to_jsonb(old) - array['updated_at', 'updated_by_name'] then
      new.updated_at := old.updated_at;          -- nothing really changed: keep the last stamp
      new.updated_by_name := old.updated_by_name;
    else
      new.updated_at := now();
      new.updated_by_name := v_name;
    end if;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['students', 'enrollments', 'student_notes', 'groups', 'courses', 'teachers', 'rooms', 'discounts'] loop
    execute format('create trigger stamp_record before insert or update on public.%I for each row execute function private.stamp_record()', t);
  end loop;
end $$;

-- Records saved before today: their author and last change come from the activity log (0004),
-- which kept the actor's name at the time.
-- Writing the stamps rewrites old rows, and Postgres checks every constraint on a rewritten row,
-- the "not valid" ones of 0038/0047 included: an old row saved before those rules (a name with a
-- digit, an old phone format) would stop the whole migration. Those checks are set aside for the
-- backfill and put back exactly as they were, still not valid, so old rows stay as they are.
do $$
declare t text; c record; v_back text[];
begin
  foreach t in array array['students', 'enrollments', 'student_notes', 'groups', 'courses', 'teachers', 'rooms', 'discounts'] loop
    v_back := '{}';
    for c in select conname, pg_get_constraintdef(oid) as def from pg_constraint
              where conrelid = format('public.%I', t)::regclass and contype = 'c' and not convalidated loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
      v_back := v_back || format('alter table public.%I add constraint %I %s', t, c.conname, c.def);
    end loop;
    execute format($f$
      alter table public.%1$I disable trigger user;
      update public.%1$I r set created_by_name = a.actor_name
        from public.activity_log a
       where a.table_name = %1$L and a.action = 'INSERT' and a.actor is not null
         and (a.new_row ->> 'id')::bigint = r.id;
      update public.%1$I r set updated_at = a.at, updated_by_name = a.actor_name
        from (select distinct on ((new_row ->> 'id')::bigint) (new_row ->> 'id')::bigint id, at, actor_name
                from public.activity_log
               where table_name = %1$L and action = 'UPDATE' and actor is not null
               order by (new_row ->> 'id')::bigint, at desc, id desc) a
       where a.id = r.id;
      alter table public.%1$I enable trigger user;
    $f$, t);
    for i in 1 .. coalesce(array_length(v_back, 1), 0) loop execute v_back[i]; end loop;
  end loop;
end $$;

-- The activity log keeps the stamps' values (staff names, not personal details) and does not list
-- them among "what changed": they move with every change. Same lists as 0045, plus the stamps.
create or replace function private.log_columns(p_table text)
returns text[] language sql immutable set search_path = '' as $$
  select case p_table
    when 'students'          then array['id','school_id','stage','staff','source','last_contact','created_at','level','filiere','archived_at','created_by_name','updated_at','updated_by_name']
    when 'school_members'    then array['school_id','user_id','role','teacher_id','created_at']
    when 'enrollments'       then array['id','school_id','student_id','course_id','group_id','enrolled_on','status','total','created_at','monthly_fee','ends_on','created_by_name','updated_at','updated_by_name']
    when 'teachers'          then array['id','school_id','subject','contract','hourly_rate','monthly_salary','pay_mode','per_student_rate','color','created_at','created_by_name','updated_at','updated_by_name']
    when 'student_documents' then array['id','school_id','student_id','type','status','created_at']
    when 'student_notes'     then array['id','school_id','student_id','created_at','created_by_name','updated_at','updated_by_name']
    when 'complaints'        then array['id','school_id','student_id','source','category','status','created_at','closed_at']
    else null
  end;
$$;
