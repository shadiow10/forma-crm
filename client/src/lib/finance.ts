import type { Course, Enrollment, Group, GroupSession, GroupStudent, PayMode, Payment, Session, Teacher } from "./queries";

// Money worked out from what the school already records: course durations, enrollment prices,
// the weekly timetable and each teacher's hourly rate. Months are "YYYY-MM" strings.

export const courseMonths = (course: Course | undefined) => Math.max(1, parseInt(course?.duration ?? "", 10) || 1); // "6 mois" → 6
// A monthly enrollment (école de soutien) carries its fee; a formation spreads its price over its months.
export const monthlyFee = (enrollment: Enrollment, course: Course | undefined) => enrollment.monthly_fee ?? Math.round(enrollment.total / courseMonths(course));

// Payments settle months in order: month n is paid once everything paid covers n fees.
export const monthStatus = (fee: number, paid: number, n: number): "paid" | "partly" | "unpaid" =>
  paid >= fee * n ? "paid" : paid > fee * (n - 1) ? "partly" : "unpaid";

export const addMonths = (month: string, count: number) => {
  const date = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + count, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
// 1 in the month of enrollment, then 2, 3… ; 0 before it.
export const monthNumber = (enrollment: Enrollment, month: string) => {
  const diff = (Number(month.slice(0, 4)) - Number(enrollment.enrolled_on.slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(enrollment.enrolled_on.slice(5, 7));
  return diff < 0 ? 0 : diff + 1;
};
// A course runs from the month of enrollment for its duration; a monthly enrollment until it ends.
const runsIn = (enrollment: Enrollment, course: Course | undefined, month: string) => {
  const n = monthNumber(enrollment, month);
  if (enrollment.monthly_fee != null) return n >= 1 && (!enrollment.ends_on || enrollment.ends_on.slice(0, 7) >= month);
  return n >= 1 && n <= courseMonths(course);
};

// Sessions a group should hold in a month ("YYYY-MM"): the "séances par mois" of a monthly subject
// (0025), otherwise one per timetable day that falls in the month (every Sunday and Wednesday…).
const WEEK = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"]; // as stored in groups.days (ui.tsx DAYS)
export function plannedSessions(group: Group, course: Course | undefined, schoolSessions: number, month: string) {
  if (course?.billing === "monthly") return course.sessions_per_month ?? schoolSessions;
  const [year, monthIndex] = [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1];
  let count = 0;
  for (let day = new Date(year, monthIndex, 1); day.getMonth() === monthIndex; day.setDate(day.getDate() + 1)) {
    if (group.days.includes(WEEK[day.getDay()])) count++;
  }
  return count;
}

const hours = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;
export const sessionHours = (group: Pick<Group, "start_time" | "end_time">) => (group.start_time && group.end_time ? Math.max(0, hours(group.end_time) - hours(group.start_time)) : 0);
export const weeklyHours = (group: Group) => sessionHours(group) * group.days.length;

// What each teacher earns in a month, for every group of theirs that has students running the course
// that month, by their pay mode (0030): the hours held × the hourly rate; or the students running
// × the per-student rate, in proportion to the sessions held out of those planned (2 of 8 held:
// a quarter; never more than the full amount); or a fixed salary, once, in every month they have at least one such group.
// Hours are the sessions actually held — the days a register was taken — not the timetable, counted
// to the minute: only the final amount is rounded. A cancelled group still pays for what it held. A
// cancelled session earns nothing, the same rule that already decides what a pupil owes (0019).
// The school's side of that bargain: no register means no session, for billing and for pay alike.
// A group's students are everyone in it once: those whose enrolment in the group runs that month,
// and the members added from the group's own panel (no enrolment in it), but not someone whose
// enrolment in this group has ended or was dropped. A group with no one enrolled counts once it
// held a session that month.
// "revenue" is what the students of the teacher's groups paid that month (deleted payments left
// out); a teacher on a share of the fees (0038) gets revenue_share % of it, and the school keeps
// revenue − amount whatever the mode.
// ponytail: group_students has no dates, so a past month counts today's members; dated membership if that matters.
// One session can have its own hours, or its own teacher (0061): the hours go to whoever gave it, and
// so does its share of a per-student pay. The fees stay with the group's teacher.
export type PayRow = { minutes: number; hours: number; students: number; held: number; planned: number; studentPay: number; revenue: number; amount: number; groups: Group[]; mode: PayMode };
export function teacherPay(month: string, data: { groups: Group[]; teachers: Teacher[]; enrollments: Enrollment[]; courses: Course[]; groupSessions: GroupSession[]; groupStudents?: GroupStudent[]; schoolSessions?: number; payments?: Payment[]; sessions?: Session[] }) {
  const courseById = new Map(data.courses.map((course) => [course.id, course]));
  const pay = new Map<number, PayRow>();
  const groupOfEnrollment = new Map(data.enrollments.map((enrollment) => [enrollment.id, enrollment.group_id]));
  const groupRevenue = new Map<number, number>();
  for (const payment of data.payments ?? []) {
    const groupId = groupOfEnrollment.get(payment.enrollment_id);
    if (groupId == null || payment.status === "deleted" || !payment.paid_on.startsWith(month)) continue;
    groupRevenue.set(groupId, (groupRevenue.get(groupId) ?? 0) + payment.amount);
  }
  const changed = new Map((data.sessions ?? []).map((session) => [`${session.group_id}|${session.session_date}|${session.extra ? session.id : 0}`, session]));
  const teacherById = new Map(data.teachers.map((teacher) => [teacher.id, teacher]));
  const amountOf = (teacher: Teacher, row: PayRow) => row.mode === "month" ? teacher.monthly_salary ?? 0
    : row.mode === "student" ? Math.round(row.studentPay)
    : row.mode === "percent" ? Math.round(row.revenue * (teacher.revenue_share ?? 0) / 100)
    : Math.round(row.minutes * (teacher.hourly_rate ?? 0) / 60);
  for (const group of data.groups) {
    // The sessions held that month, by the teacher who gave them.
    const given = new Map<number, { held: number; minutes: number }>(group.teacher_id === null ? [] : [[group.teacher_id, { held: 0, minutes: 0 }]]);
    let held = 0;
    for (const session of data.groupSessions) {
      if (session.group_id !== group.id || session.session_date.slice(0, 7) !== month) continue;
      held++;
      const own = changed.get(`${group.id}|${session.session_date}|${session.slot ?? 0}`);
      const by = own?.teacher_id ?? group.teacher_id;
      if (by === null) continue;
      const row = given.get(by) ?? { held: 0, minutes: 0 };
      given.set(by, { held: row.held + 1, minutes: row.minutes + Math.round(sessionHours(own?.start_time ? own : group) * 60) });
    }
    // A dropped monthly enrollment still ran until its ends_on; a dropped formation never counts.
    const here = data.enrollments.filter((enrollment) => enrollment.group_id === group.id);
    const runningIds = new Set(here.filter((enrollment) => (enrollment.monthly_fee != null || enrollment.status !== "Abandonné") && runsIn(enrollment, courseById.get(enrollment.course_id), month)).map((enrollment) => enrollment.student_id));
    if (group.status === "Annulé" && !held) continue; // cancelled: only the months it really met
    const revenue = groupRevenue.get(group.id) ?? 0;
    if (!runningIds.size && !held && !revenue) continue;
    if (group.deleted_at && group.deleted_at.slice(0, 7) < month && !held && !revenue) continue; // deleted before
    const stopped = new Set(here.map((enrollment) => enrollment.student_id).filter((id) => !runningIds.has(id)));
    const members = (data.groupStudents ?? []).filter((member) => member.group_id === group.id && !stopped.has(member.student_id)).map((member) => member.student_id);
    const running = new Set([...runningIds, ...members]).size;
    const planned = plannedSessions(group, courseById.get(group.course_id ?? -1), data.schoolSessions ?? 8, month);
    for (const [teacherId, part] of given) {
    const teacher = teacherById.get(teacherId);
    if (!teacher) continue;
    const main = teacherId === group.teacher_id;
    const all = Math.max(planned, held);
    const share = all > 0 ? part.held / all : 1; // no timetable to compare with: paid in full
    const row = pay.get(teacher.id) ?? { minutes: 0, hours: 0, students: 0, held: 0, planned: 0, studentPay: 0, revenue: 0, amount: 0, groups: [], mode: teacher.pay_mode ?? "hour" };
    const next = { ...row, minutes: row.minutes + part.minutes, hours: Math.round((row.minutes + part.minutes) / 0.6) / 100, students: row.students + running, held: row.held + part.held, planned: row.planned + (main ? planned : part.held),
      studentPay: row.studentPay + running * (teacher.per_student_rate ?? 0) * share, revenue: row.revenue + (main ? revenue : 0), groups: [...row.groups, group] };
    pay.set(teacher.id, { ...next, amount: amountOf(teacher, next) });
    }
  }
  return pay;
}
export const totalPay = (pay: ReturnType<typeof teacherPay>) => [...pay.values()].reduce((sum, row) => sum + row.amount, 0);

// An enrollment is a re-enrollment when the same student already had an earlier one.
export function reEnrollmentIds(enrollments: Enrollment[]) {
  const seen = new Set<number>();
  const again = new Set<number>();
  for (const enrollment of [...enrollments].sort((a, b) => a.enrolled_on.localeCompare(b.enrolled_on) || a.id - b.id)) {
    if (seen.has(enrollment.student_id)) again.add(enrollment.id);
    seen.add(enrollment.student_id);
  }
  return again;
}

// ---------------------------------------------------------------- What a payment may be, and what it covers

// The most one payment can be: what is owed, plus the months the person chose to pay ahead. A course
// paid as a whole (fee null) and an ended enrolment never pay ahead. `owed` is everything owed so far,
// `paid` everything received.
export function paymentCap({ owed, paid, fee, ahead, running }: { owed: number; paid: number; fee: number | null; ahead: number; running: boolean }) {
  const left = Math.max(0, owed - paid);
  if (!fee || !running || !(ahead > 0)) return left;
  return left + ahead * fee - Math.max(0, paid - owed) % fee; // a month already begun ahead only needs its rest
}

// The months an amount covers once `paid` has been received, settled in order: [first, last].
export const monthsCovered = (paid: number, amount: number, fee: number): [number, number] => {
  const first = Math.floor(paid / fee) + 1;
  return [first, Math.max(first, Math.ceil((paid + amount) / fee))];
};

// ---------------------------------------------------------------- Sessions used and paid

export type SessionMark = { student_id: number; group_id: number; session_date: string; status: string };
// Sessions a monthly enrolment has used, the same count as private.months_due (0031): the group's
// sessions from the student's first presence, up to ends_on, without those they were excused from.
export function usedSessions(enrollment: Enrollment, groupSessions: GroupSession[], marks: SessionMark[]) {
  const mine = marks.filter((mark) => mark.group_id === enrollment.group_id && mark.student_id === enrollment.student_id);
  const first = mine.filter((mark) => mark.status === "P" || mark.status === "L").map((mark) => mark.session_date).sort()[0];
  if (!first) return 0;
  const excused = new Set(mine.filter((mark) => mark.status === "E").map((mark) => mark.session_date));
  return groupSessions.filter((session) => session.group_id === enrollment.group_id && session.session_date >= first
    && (!enrollment.ends_on || session.session_date <= enrollment.ends_on) && !excused.has(session.session_date)).length;
}

// A course paid as a whole: sessions held, out of the timetable days between its first and last class.
// null without both dates: there is no total to compare with.
// A cancelled session is no longer planned, an added one is.
export function courseSessions(group: Group, groupSessions: GroupSession[], sessions: Session[] = []) {
  if (!group.starts_on || !group.ends_on || !group.days.length) return null;
  const held = groupSessions.filter((session) => session.group_id === group.id).length;
  let planned = 0;
  const end = new Date(`${group.ends_on}T00:00:00`);
  for (let day = new Date(`${group.starts_on}T00:00:00`); day <= end; day.setDate(day.getDate() + 1)) if (group.days.includes(WEEK[day.getDay()])) planned++;
  const mine = sessions.filter((session) => session.group_id === group.id && session.session_date >= group.starts_on! && session.session_date <= group.ends_on!);
  planned += mine.filter((session) => session.extra && !session.cancelled).length
    - mine.filter((session) => !session.extra && session.cancelled && group.days.includes(WEEK[new Date(`${session.session_date}T00:00:00`).getDay()])).length;
  return { held, planned: Math.max(planned, held) };
}
