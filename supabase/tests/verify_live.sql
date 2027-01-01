-- Confirms the migrations are live. Every row should say OK.
select 'schools: address columns locked' as item,
       case when has_column_privilege('authenticated','schools','slug','update') then 'FAIL' else 'OK' end as status
union all select 'ids and created_at locked',
       case when has_column_privilege('authenticated','payments','created_at','update') then 'FAIL' else 'OK' end
union all select 'enrollment price guarded',
       case when exists (select 1 from pg_trigger where tgname = 'guard_enrollment_price') then 'OK' else 'FAIL' end
union all select 'last director protected',
       case when exists (select 1 from pg_trigger where tgname = 'keep_one_director') then 'OK' else 'FAIL' end
union all select 'teacher pay hidden',
       case when has_column_privilege('authenticated','teachers','hourly_rate','select') then 'FAIL' else 'OK' end
union all select 'teacher_pay view present',
       case when to_regclass('public.teacher_pay') is not null then 'OK' else 'FAIL' end
-- Hiding the pay column is only half of it: the rest of the table must stay readable,
-- or every page load fails with "Action non autorisée pour votre rôle".
union all select 'teachers still readable',
       case when has_column_privilege('authenticated','teachers','full_name','select')
             and has_column_privilege('authenticated','teachers','school_id','select') then 'OK' else 'FAIL' end
union all select 'teacher_pay readable by staff',
       case when has_table_privilege('authenticated','public.teacher_pay','select') then 'OK' else 'FAIL' end
union all select 'teacher_pay runs with owner rights',
       case when coalesce((select option_value from pg_class c, pg_options_to_table(c.reloptions)
                           where c.relname = 'teacher_pay' and option_name = 'security_invoker'), 'false') = 'false' then 'OK' else 'FAIL' end
union all select 'orders: visitors order through place_order only',
       case when has_function_privilege('anon','public.place_order(text,text,text,text,text,text,text,text,text,integer,boolean)','execute')
             and (select count(*) from pg_policies where tablename = 'orders') = 0 then 'OK' else 'FAIL' end
union all select 'paid order opens the school',
       case when exists (select 1 from pg_trigger where tgname = 'open_school_on_payment') then 'OK' else 'FAIL' end
union all select 'orphan_user_id is service-role only',
       case when has_function_privilege('authenticated','public.orphan_user_id(text)','execute') then 'FAIL' else 'OK' end
union all select 'activity log write-protected',
       case when (select count(*) from pg_policies where tablename = 'activity_log') = 1 then 'OK' else 'FAIL' end
union all select '0056: months owed recorded',
       case when exists (select 1 from pg_trigger where tgname = 'track_enrollment')
             and not exists (select 1 from enrollments e where e.monthly_fee is not null
                             and not exists (select 1 from enrollment_months m where m.enrollment_id = e.id)) then 'OK' else 'FAIL' end
union all select '0057: every payment limited',
       case when exists (select 1 from pg_trigger where tgname = 'check_new_payment') then 'OK' else 'FAIL' end
union all select '0058: one running enrolment per course',
       case when exists (select 1 from pg_trigger where tgname = 'guard_one_enrollment') then 'OK' else 'FAIL' end
union all select '0059: team list closed to the app',
       case when has_table_privilege('authenticated','private.classtra_team','select') or has_table_privilege('authenticated','private.classtra_team','insert') then 'FAIL' else 'OK' end
union all select '0060: members only by invitation',
       case when has_table_privilege('authenticated','public.school_members','insert') then 'FAIL' else 'OK' end
union all select '0061: sessions and teacher payments protected',
       case when (select bool_and(relrowsecurity) from pg_class where oid in ('public.sessions'::regclass, 'public.teacher_payments'::regclass))
             and not has_table_privilege('anon','public.sessions','select') and not has_table_privilege('anon','public.teacher_payments','select') then 'OK' else 'FAIL' end
union all select '0061: deletions only through their functions',
       case when has_column_privilege('authenticated','students','deleted_at','update') or has_column_privilege('authenticated','groups','deleted_at','update')
              or has_column_privilege('authenticated','enrollments','deleted_at','update') or has_function_privilege('anon','public.delete_student(bigint)','execute') then 'FAIL' else 'OK' end;
