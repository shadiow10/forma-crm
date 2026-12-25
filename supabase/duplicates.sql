-- Students enrolled twice at once in the same course, saved before 0058. Paste in the Supabase SQL editor.
-- Nothing to delete here: the school keeps the right enrolment and marks the other "Abandonné"
-- (first moving its payments, from the payment's "Déplacer").
select s.id as ecole_id, s.name as ecole, st.full_name as etudiant, c.name as formation,
  count(*) as inscriptions,
  string_agg(format('n° %s du %s : payé %s, reste %s', e.id, to_char(e.enrolled_on, 'DD/MM/YYYY'), b.paid, b.balance), ' | ' order by e.id) as detail
from enrollments e
join enrollment_balances b on b.enrollment_id = e.id
join schools s on s.id = e.school_id
join students st on st.id = e.student_id
join courses c on c.id = e.course_id
where e.status in ('Inscrit', 'En cours') and not s.is_demo
group by s.id, s.name, st.id, st.full_name, c.id, c.name
having count(*) > 1
order by s.id, st.full_name;
