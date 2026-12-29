import type { SupabaseClient } from "@supabase/supabase-js";

// Row shapes, matching supabase/migrations. Dates are "YYYY-MM-DD" strings, times "HH:MM:SS".
export type Role = "director" | "secretaire" | "teacher";
export type EnrollmentStatus = "Inscrit" | "En cours" | "Terminé" | "Abandonné";
export type AttendanceStatus = "P" | "A" | "L" | "E"; // E: excused, the session is kept for the student (0031)

export type School = { id: number; name: string; slug: string; currency: string; phone: string | null; email: string | null; address: string | null; is_demo: boolean; paid_until: string | null; billing: "monthly" | "semester" | "yearly" | "trial" | null; kind: "formation" | "soutien"; sessions_per_month: number; student_limit: number | null; logo_path: string | null; delete_after: string | null; colors?: string | null }; // colors: undefined = could not be read
export type Course = { id: number; name: string; short_name: string; duration: string; price: number; color: string; billing: "total" | "monthly"; level: string | null; sessions_per_month: number | null };
// hourly_rate comes from the teacher_pay view: null for a secretaire, who cannot read it.
export type Teacher = { id: number; full_name: string; subject: string | null; phone: string | null; email: string | null; hourly_rate: number | null; monthly_salary: number | null; pay_mode: PayMode | null; per_student_rate: number | null; revenue_share: number | null; contract: string; color: string };
export type PayMode = "hour" | "month" | "student" | "percent";
// Papers handed in when a teacher was hired (0038), director only; loaded when the record opens.
export type TeacherDocument = { id: number; teacher_id: number; kind: "cv" | "diploma" | "id" | "contract" | "other"; name: string; file_path: string; created_at: string };
export type Group = { id: number; name: string; course_id: number | null; teacher_id: number | null; room: string | null; days: string[]; start_time: string | null; end_time: string | null; capacity: number; status: "Ouvert" | "Complet" | "Annulé"; color: string; level: string | null; starts_on: string | null; ends_on: string | null; deleted_at?: string | null };
// A group meets on a date when it falls on one of its days and between its first and last class (0039).
export const groupRunsOn = (group: Group, isoDate: string) => (!group.starts_on || isoDate >= group.starts_on) && (!group.ends_on || isoDate <= group.ends_on);
export type Student = { id: number; full_name: string; phone: string; email: string | null; dob: string | null; created_at: string; level: string | null; filiere: string | null; staff?: string | null; parent_name: string | null; parent_phone: string | null; last_name: string | null; first_name: string | null; photo_path: string | null; archived_at?: string | null; archived_by_name?: string | null; deleted_at?: string | null };
// archived_at: set by the director's « Archiver » (0044); an archived student keeps their payments and receipts.
export type GroupStudent = { group_id: number; student_id: number };
export type Enrollment = { id: number; student_id: number; course_id: number; group_id: number | null; enrolled_on: string; status: EnrollmentStatus; total: number; notes: string | null; monthly_fee: number | null; ends_on: string | null; discount_id: number | null };
// Discounts (0049): written by the director in Settings, picked by the office when enrolling. Teachers
// see none. Either a percentage off or a fixed amount off, never both.
export type Discount = { id: number; name: string; percent: number | null; amount: number | null; active: boolean };
// total: for a monthly enrollment, what is owed so far (monthly_fee × months_due).
// The last three come with Islem's migration (BACKEND-ISLEM.md); undefined until then.
export type Balance = { enrollment_id: number; total: number; paid: number; balance: number; months_due: number | null; months_paid?: number | null; sessions_used?: number | null; sessions_paid?: number | null };
// status (0036): a payment is never erased; an edit or a deletion is kept in its history.
export type PaymentStatus = "ok" | "edited" | "deleted" | "refund"; // refund: its own line, a negative amount linked by refund_of
export type PaymentChange = { action: "edited" | "deleted"; at: string; amount?: number; paid_on?: string; method?: string; by?: string | null; reason?: string | null }; // the values before; by: who (user id); reason: 0053
// proof_path: the transfer slip or cheque scan (0040); created_at: when it was recorded (0042).
export type Payment = { id: number; enrollment_id: number; amount: number; paid_on: string; method: string; created_at: string; month_no: number | null; status: PaymentStatus; changed_at: string | null; history: PaymentChange[]; proof_path?: string | null; recorded_by_name?: string | null; recorded_by_role?: Role | null; months_ahead?: number; month_to?: number | null; refund_of?: number | null; refund_reason?: string | null };
// What the database can already do; the screens that need more stay hidden until it can.
// payments: months ahead and refunds; months: months owed recorded, prices changed from a date.
// sessions: one session cancelled, moved or added, real deletions, teachers' payments (0061).
export type Features = { payments: boolean; months: boolean; sessions: boolean };
// One date of a group that differs from its timetable, or that is not in it (extra). null = as the group.
export type Session = { id: number; group_id: number; session_date: string; extra: boolean; start_time: string | null; end_time: string | null; room: string | null; teacher_id: number | null; cancelled: boolean; reason: string | null };
// What the director paid a teacher, and for which month of work ("YYYY-MM"). Director only.
export type TeacherPayment = { id: number; teacher_id: number; month: string; amount: number; paid_on: string; method: string; note: string | null; created_by_name: string | null; created_at: string };
export type AttendanceStat = { group_id: number; student_id: number; sessions: number; present: number; late: number; absent: number; excused: number };
// One row per day a group met, from the registers taken. Teacher pay counts these, so a cancelled
// session (no register) earns nothing — the same rule that already decides what a pupil owes.
export type GroupSession = { group_id: number; session_date: string; slot?: number }; // slot (0061): 0 the timetable's, else the id of an added session
// A discount the director opens on a course (0039): the secretary may enroll at that price.
// Exactly one of percent and amount is set: a percentage off, or a fixed amount off.
export type CourseDiscount = { id: number; course_id: number; label: string; percent: number | null; amount: number | null; active: boolean };
// A director's correction of a payment (0043): the values before and after, who, when and why.
export type PaymentCorrection = { id: number; payment_id: number; old_amount: number; new_amount: number; old_paid_on: string; new_paid_on: string; old_method: string; new_method: string; reason: string; corrected_by_name: string | null; corrected_at: string };
export type Room = { id: number; name: string; capacity: number | null };
export type MemberRow = { user_id: string; role: Role; full_name: string | null; email: string | null; teacher_id: number | null };

// Who added a record and who last changed it (0054), keyed "table:id". None before that migration.
export type Stamp = { created_at: string | null; created_by_name: string | null; updated_at: string | null; updated_by_name: string | null };
export const STAMPED = ["students", "enrollments", "groups", "teachers", "courses", "rooms", "discounts"] as const;
export type StampedTable = typeof STAMPED[number];

export type SchoolData = {
  stamps: Record<string, Stamp>;
  school: School;
  courses: Course[];
  teachers: Teacher[];
  groups: Group[];
  // Deleted with a history (0061): out of every list, but the past still rests on them. allGroups and
  // allEnrollments are for the history, the receipts and the pay; hiddenStudents for their names.
  allGroups: Group[];
  allEnrollments: Enrollment[];
  hiddenStudents: Student[];
  sessions: Session[];
  teacherPayments: TeacherPayment[];
  students: Student[];
  groupStudents: GroupStudent[];
  enrollments: Enrollment[];
  balances: Balance[];
  payments: Payment[]; // what counts: every payment that is not deleted
  paymentLog: Payment[]; // the history: every payment, deleted ones included
  attendanceStats: AttendanceStat[];
  groupSessions: GroupSession[];
  rooms: Room[];
  courseDiscounts: CourseDiscount[];
  paymentCorrections: PaymentCorrection[];
  archivedStudents: Student[];
  members: MemberRow[];
  discounts: Discount[];
  features: Features;
};

const PAGE = 1000; // Supabase returns at most 1000 rows per request.

// Reads every row of a query. `order` must make the order stable.
//
// Pages after the first are fetched in parallel, in doubling batches, so a table that needs several
// of them waits once per batch instead of once per page. Deliberately NO count: asking PostgREST
// for an exact count runs the whole query a second time, and on enrollment_balances that measured
// 291 ms — paid by every table on every load, to save one round trip on the only table big enough
// to need it. Most tables fit in a single page and now cost exactly one request, as before.
export async function fetchAll<T>(build: () => any, order: string[]): Promise<T[]> {
  const page = async (from: number) => {
    let query = build();
    for (const column of order) query = query.order(column);
    const { data, error } = await query.range(from, from + PAGE - 1);
    if (error) throw error;
    return data as T[];
  };

  const rows = await page(0);
  if (rows.length < PAGE) return rows;

  for (let from = PAGE, batch = 2; ; from += batch * PAGE, batch = Math.min(batch * 2, 8)) {
    const parts = await Promise.all(Array.from({ length: batch }, (_, i) => page(from + i * PAGE)));
    for (const part of parts) rows.push(...part);
    if (parts[parts.length - 1].length < PAGE) return rows;
  }
}

// For a table or column a database may not have yet, or that this role may not read: the fallback.
// Anything else (network, timeout) is a real failure and is reported: an empty list would show
// wrong data without saying so.
const NOT_THERE = ["42P01", "42703", "42501", "PGRST200", "PGRST204", "PGRST205"];
const orWhenMissing = <T, F>(rows: Promise<T>, fallback: F): Promise<T | F> => rows.catch((error: { code?: string }) => {
  if (NOT_THERE.includes(error?.code ?? "")) return fallback;
  throw error;
});

// Loads everything the app shows for one school. RLS decides what each role gets back:
// a teacher simply receives no students, payments or members.
// ponytail: whole school in memory; move lists to server-side paging when a school passes ~10k students.
export async function loadSchoolData(client: SupabaseClient, schoolId: number): Promise<SchoolData> {
  const from = (table: string, columns: string) => () => client.from(table).select(columns).eq("school_id", schoolId);
  const deletedIn = (table: string) => orWhenMissing(fetchAll<{ id: number; deleted_at: string }>(() => client.from(table).select("id, deleted_at").eq("school_id", schoolId).not("deleted_at", "is", null), ["id"]), []);
  const [colors, school, courses, teachers, pay, groups, students, groupStudents, enrollments, balances, payments, attendanceStats, groupSessions, members, rooms, courseDiscounts, discounts, proofs, recorders, paymentCorrections, archived, paymentExtras, balanceExtras, sessions, teacherPayments, hiddenStudents, hiddenGroups, hiddenEnrollments, slots] = await Promise.all([
    // On its own (0035): a database that does not have the column yet still opens the school.
    client.from("schools").select("colors").eq("id", schoolId).single().then(({ data, error }) => { if (error && !NOT_THERE.includes(error.code)) throw error; return error ? undefined : (data as { colors: string | null }).colors; }),
    client.from("schools").select("id, name, slug, currency, phone, email, address, is_demo, paid_until, billing, kind, sessions_per_month, student_limit, logo_path, delete_after").eq("id", schoolId).single().then(({ data, error }) => {
      if (error) throw error;
      return data as School;
    }),
    fetchAll<Course>(from("courses", "id, name, short_name, duration, price, color, billing, level, sessions_per_month"), ["name", "id"]),
    fetchAll<Omit<Teacher, "hourly_rate" | "monthly_salary" | "pay_mode" | "per_student_rate" | "revenue_share">>(from("teachers", "id, full_name, subject, phone, email, contract, color"), ["full_name", "id"]),
    fetchAll<{ teacher_id: number; hourly_rate: number; monthly_salary: number | null; pay_mode: PayMode; per_student_rate: number | null; revenue_share: number | null }>(from("teacher_pay", "teacher_id, hourly_rate, monthly_salary, pay_mode, per_student_rate, revenue_share"), ["teacher_id"]),
    fetchAll<Group>(from("groups", "id, name, course_id, teacher_id, room, days, start_time, end_time, capacity, status, color, level, starts_on, ends_on"), ["name", "id"]),
    fetchAll<Student>(from("students", "id, full_name, phone, email, dob, created_at, level, filiere, parent_name, parent_phone, last_name, first_name, photo_path, staff"), ["full_name", "id"]),
    fetchAll<GroupStudent>(from("group_students", "group_id, student_id"), ["group_id", "student_id"]),
    fetchAll<Enrollment>(from("enrollments", "id, student_id, course_id, group_id, enrolled_on, status, total, notes, monthly_fee, ends_on, discount_id"), ["enrolled_on", "id"]),
    fetchAll<Balance>(from("enrollment_balances", "enrollment_id, total, paid, balance, months_due"), ["enrollment_id"]),
    fetchAll<Payment>(from("payments", "id, enrollment_id, amount, paid_on, method, created_at, month_no, status, changed_at, history"), ["paid_on", "id"]),
    fetchAll<AttendanceStat>(from("attendance_stats", "group_id, student_id, sessions, present, late, absent, excused"), ["group_id", "student_id"]),
    fetchAll<GroupSession>(from("group_sessions", "group_id, session_date"), ["group_id", "session_date"]),
    fetchAll<MemberRow>(from("school_members", "user_id, role, full_name, email, teacher_id"), ["created_at", "user_id"]),
    fetchAll<Room>(from("rooms", "id, name, capacity"), ["name", "id"]),
    // On its own like colors: a database without 0039 yet still opens the school, with no discounts.
    orWhenMissing(fetchAll<CourseDiscount>(from("course_discounts", "id, course_id, label, percent, amount, active"), ["percent", "id"]), [] as CourseDiscount[]),
    // School-wide discounts (0049), set in Settings; none before that migration.
    orWhenMissing(fetchAll<Discount>(from("discounts", "id, name, percent, amount, active"), ["name", "id"]), [] as Discount[]),
    // Same: only the payments that have a proof, and none before 0040.
    orWhenMissing(fetchAll<{ id: number; proof_path: string }>(() => client.from("payments").select("id, proof_path").eq("school_id", schoolId).not("proof_path", "is", null), ["id"]), []),
    // Who recorded each payment (0042); none before that migration.
    orWhenMissing(fetchAll<{ id: number; recorded_by_name: string | null; recorded_by_role: Role | null }>(() => client.from("payments").select("id, recorded_by_name, recorded_by_role").eq("school_id", schoolId), ["id"]), []),
    // Corrections (0043), oldest first; none for a teacher, or before that migration.
    orWhenMissing(fetchAll<PaymentCorrection>(from("payment_corrections", "id, payment_id, old_amount, new_amount, old_paid_on, new_paid_on, old_method, new_method, reason, corrected_by_name, corrected_at"), ["corrected_at", "id"]), [] as PaymentCorrection[]),
    // Archived students (0044); none before that migration.
    orWhenMissing(fetchAll<{ id: number; archived_at: string; archived_by_name: string | null }>(() => client.from("students").select("id, archived_at, archived_by_name").eq("school_id", schoolId).not("archived_at", "is", null), ["id"]), []),
    // Months ahead and refunds, then sessions and months paid: null until Islem's migration.
    orWhenMissing(fetchAll<Pick<Payment, "id" | "months_ahead" | "month_to" | "refund_of" | "refund_reason">>(from("payments", "id, months_ahead, month_to, refund_of, refund_reason"), ["id"]), null),
    orWhenMissing(fetchAll<Pick<Balance, "enrollment_id" | "months_paid" | "sessions_used" | "sessions_paid">>(from("enrollment_balances", "enrollment_id, months_paid, sessions_used, sessions_paid"), ["enrollment_id"]), null),
    // 0061; none of it on an older database.
    orWhenMissing(fetchAll<Session>(from("sessions", "id, group_id, session_date, extra, start_time, end_time, room, teacher_id, cancelled, reason"), ["session_date", "id"]), null),
    orWhenMissing(fetchAll<TeacherPayment>(from("teacher_payments", "id, teacher_id, month, amount, paid_on, method, note, created_by_name, created_at"), ["paid_on", "id"]), [] as TeacherPayment[]),
    deletedIn("students"), deletedIn("groups"), deletedIn("enrollments"),
    orWhenMissing(fetchAll<GroupSession>(from("group_sessions", "group_id, session_date, slot"), ["group_id", "session_date", "slot"]), null),
  ]);
  const deletedOf = (rows: { id: number; deleted_at: string }[]) => new Map(rows.map((row) => [row.id, row.deleted_at]));
  const [goneStudents, goneGroups, goneEnrollments] = [hiddenStudents, hiddenGroups, hiddenEnrollments].map(deletedOf);
  // One small request per table, each allowed to fail on a database without 0054.
  const stampRows = await Promise.all(STAMPED.map((table) =>
    orWhenMissing(fetchAll<Stamp & { id: number }>(from(table, "id, created_at, created_by_name, updated_at, updated_by_name"), ["id"]), [])));
  const stamps: Record<string, Stamp> = {};
  STAMPED.forEach((table, index) => stampRows[index].forEach(({ id, ...stamp }) => { stamps[`${table}:${id}`] = stamp; }));
  const archivedOf = new Map(archived.map((row) => [row.id, row]));
  const withArchive = students.map((student) => ({ ...student, phone: student.phone ?? "", deleted_at: goneStudents.get(student.id) ?? null, archived_at: archivedOf.get(student.id)?.archived_at ?? null, archived_by_name: archivedOf.get(student.id)?.archived_by_name ?? null }));
  const recorderOf = new Map(recorders.map((row) => [row.id, row]));
  const proofOf = new Map(proofs.map((row) => [row.id, row.proof_path]));
  const extraOf = new Map((paymentExtras ?? []).map((row) => [row.id, row]));
  const sessionsOf = new Map((balanceExtras ?? []).map((row) => [row.enrollment_id, row]));
  const paymentLog = payments.map((payment) => ({ ...payment, ...extraOf.get(payment.id), proof_path: proofOf.get(payment.id) ?? null,
    recorded_by_name: recorderOf.get(payment.id)?.recorded_by_name ?? null, recorded_by_role: recorderOf.get(payment.id)?.recorded_by_role ?? null }));
  const rates = new Map(pay.map((row) => [row.teacher_id, row]));
  // A monthly enrollment stores no total: what it owes so far comes from the balance view, and
  // every page that shows "Total" reads it from here.
  const owed = new Map(balances.map((row) => [row.enrollment_id, row.total]));
  const allEnrollments = enrollments.map((enrollment) => (enrollment.monthly_fee === null ? enrollment : { ...enrollment, total: owed.get(enrollment.id) ?? enrollment.monthly_fee }));
  const allGroups = groups.map((group) => ({ ...group, deleted_at: goneGroups.get(group.id) ?? null }));
  const kept = withArchive.filter((student) => !student.deleted_at);
  return {
    stamps,
    school: { ...school, colors }, courses, groups: allGroups.filter((group) => !group.deleted_at), allGroups, groupStudents,
    sessions: sessions ?? [], teacherPayments, hiddenStudents: withArchive.filter((student) => student.deleted_at), allEnrollments,
    // Lists, counts and forms see only active students; an archived one is still found by id.
    students: kept.filter((student) => !student.archived_at), archivedStudents: kept.filter((student) => student.archived_at), balances: balances.map((row) => ({ ...row, ...sessionsOf.get(row.enrollment_id) })), attendanceStats,
    features: { payments: paymentExtras !== null, months: balanceExtras !== null, sessions: sessions !== null },
    // A deleted payment (0036) stays in paymentLog, the history; every total reads payments.
      payments: paymentLog.filter((payment) => payment.status !== "deleted"), paymentLog, groupSessions: slots ?? groupSessions, members, rooms, courseDiscounts, discounts, paymentCorrections,
    enrollments: allEnrollments.filter((enrollment) => !goneEnrollments.has(enrollment.id) && !goneStudents.has(enrollment.student_id)),
    teachers: teachers.map((teacher) => ({ ...teacher, hourly_rate: rates.get(teacher.id)?.hourly_rate ?? null, monthly_salary: rates.get(teacher.id)?.monthly_salary ?? null, pay_mode: rates.get(teacher.id)?.pay_mode ?? null, per_student_rate: rates.get(teacher.id)?.per_student_rate ?? null, revenue_share: rates.get(teacher.id)?.revenue_share ?? null })),
  };
}
