import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Member as AuthMember } from "./auth";
import { supabase } from "./lib/supabase";
import { loadSchoolData } from "./lib/queries";
import { applyColors, parseColors, rememberColors, rememberedColors } from "./lib/colors";
import { readSchoolCache, writeSchoolCache } from "./lib/schoolCache";
import type { Enrollment, EnrollmentStatus, Group, SchoolData, Student } from "./lib/queries";
import { setSchoolKind, useAppT } from "./appCopy";
import type { AppCopy } from "./appCopy";
import { ConfirmDialog } from "./appUI";
import type { Question } from "./appUI";
import { percent } from "./ui";

export type PaymentStatus = "Payé" | "Partiel" | "Non payé" | "—";
export type StudentSummary = {
  enrollments: Enrollment[];
  latest: Enrollment | undefined;
  status: EnrollmentStatus | "Sans inscription";
  total: number;
  paid: number;
  balance: number;
  paymentStatus: PaymentStatus;
  attendance: number | null; // % of sessions present or late, null when no session recorded
};

type Store = SchoolData & {
  me: AuthMember;
  syncing: boolean; // shown from this tab's memory while the server's copy is on its way
  subscription: Subscription;
  canEdit: boolean; // director or secretaire
  readOnly: boolean; // demo school, or subscription past its grace period: the database refuses every change
  blocked: () => boolean; // true (and explains why) when a change is not possible in the demo
  isDirector: boolean;
  isSoutien: boolean; // école de soutien: subjects billed by the month (migration 0019)
  money: (value: number) => string;
  reload: () => Promise<boolean>; // false: the display could not be refreshed
  notify: (message: string, warning?: boolean) => void; // warning: refused or not done, so no green tick
  tryColors: (colors: string | null | undefined) => void; // shows colours before they are saved; undefined = stop
  // Asks the question in the app's own dialog; resolves true when the person confirms.
  ask: (question: Question) => Promise<boolean>;
  notice: string;
  noticeWarning: boolean;
  noticeRetry: (() => void) | null; // a « Réessayer » button on the notice
  clearNotice: () => void;
  // Runs a write. Shows the error in French and returns false on failure; reloads data and shows `success` otherwise.
  save: (action: () => PromiseLike<{ error: { code?: string; message: string } | null }>, success: string) => Promise<boolean>;
  studentById: Map<number, Student>;
  groupById: Map<number, Group>;
  summaryOf: (studentId: number) => StudentSummary;
  balanceOf: (enrollmentId: number) => { paid: number; balance: number; monthsDue: number | null; monthsPaid: number | null; sessionsUsed: number | null; sessionsPaid: number | null };
  groupStudentIds: (groupId: number) => number[];
  attendanceRate: (studentId: number, groupId?: number) => number | null;
};

// Must match private.is_frozen in the database: 15 days after a paid plan, 3 after a free trial (0033).
const GRACE_DAYS = 15;
const TRIAL_GRACE_DAYS = 3;
const WARN_DAYS = 7;   // start warning this long before the due date

// Where a school stands with its subscription. The database enforces the same rule; this only
// explains it. "none" = never billed (the demo, or a school opened by hand).
export type Subscription =
  | { state: "none" }
  | { state: "active"; daysLeft: number }
  | { state: "trial"; daysLeft: number }   // free trial running: `daysLeft` days of it, today included
  | { state: "grace"; daysLeft: number }   // past due, still writable, `daysLeft` of grace remain
  | { state: "frozen" };

export function subscriptionOf(paidUntil: string | null, billing: string | null = null): Subscription {
  if (!paidUntil) return { state: "none" };
  const day = 24 * 60 * 60 * 1000;
  const today = new Date(new Date().toDateString()).getTime();
  const dueIn = Math.round((new Date(`${paidUntil}T00:00:00`).getTime() - today) / day);
  const trial = billing === "trial";
  if (dueIn >= 0) return trial ? { state: "trial", daysLeft: dueIn + 1 } : { state: "active", daysLeft: dueIn };
  const grace = trial ? TRIAL_GRACE_DAYS : GRACE_DAYS;
  if (dueIn >= -grace) return { state: "grace", daysLeft: grace + dueIn };
  return { state: "frozen" };
}

const DataContext = createContext<Store | null>(null);

export function friendlyError(error: { code?: string; message: string }, e: AppCopy["errors"]) {
  if (error.code === "42501") return e.role;
  if (error.code === "23503") return e.inUse;
  if (error.code === "23505") return e.duplicate;
  if (error.code === "23514") return e.invalid;
  if (error.code === "CL001") return e.studentLimit; // 0027: the school reached its student limit
  if (error.code === "CL002") return e.groupFull; // 0029: the group has no seat left
  if (error.code === "CL007") return e.proofMissing; // 0040: a transfer or cheque needs its proof
  if (error.code === "CL008") return e.proofUpload; // the proof file could not be uploaded
  if (error.code === "CL009") return e.proofReason; // 0041: a proof change needs its reason
  if (error.code === "CL010") return e.overpaid; // 0043: a correction above what the enrollment owes
  if (error.code === "CL011") return e.groupHasAttendance; // 0044: a group with attendance is cancelled, not deleted
  if (error.code === "CL012") return e.studentHasPayments; // 0044: a student with payments is archived, not deleted
  if (error.code === "CL013") return e.complaintClosed; // 0045: a closed complaint is reopened first
  if (error.code === "CL014") return e.complaintStep; // 0045: a follow-up says what was done
  if (error.code === "CL015") return e.priceReason; // 0047: a price change needs its reason
  if (error.code === "CL016") return e.priceBelowPaid; // 0047: never below what is already paid
  if (error.code === "CL017") return e.paymentReason; // 0053: a payment edit or deletion needs its reason
  if (error.code === "CL018") return e.refundTooMuch; // more than what is left of the payment
  if (error.code === "CL019") return e.hasRefund; // a payment with a refund is not deleted, nor lowered below it
  if (error.code === "CL020") return e.alreadyEnrolled; // one running enrolment per course
  if (error.code === "CL021") return e.sessionCancelled; // 0061
  if (error.code === "CL022") return e.studentOwes;
  if (error.code === "CL023") return e.recordGone;
  if (error.code === "CL024") return e.enrollmentPaid;
  if (error.code === "CL025") return e.teacherPaid;
  if (error.code === "CL006") return e.attendanceWindow; // 0037: a teacher's register, today and the 7 days before
  if (/fetch|network/i.test(error.message)) return e.network;
  // Raw Postgres messages name tables, columns and constraints. Dev console only: in production the
  // console belongs to whoever opened devtools, and a schema map should not be there for the taking.
  if (import.meta.env.DEV) console.error(error);
  return e.generic;
}

export function DataProvider({ member, children, fallback }: { member: AuthMember; children: ReactNode; fallback: (state: { error?: string; retry: () => void }) => ReactNode }) {
  const t = useAppT();
  const [data, setData] = useState<SchoolData | undefined>(() => readSchoolCache(member.school.id));
  const [syncing, setSyncing] = useState(data !== undefined);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeWarning, setNoticeWarning] = useState(false);
  const [canRetry, setCanRetry] = useState(false); // the notice says the display is out of date
  const notify = useCallback((message: string, warning = false) => { setCanRetry(false); setNoticeWarning(warning); setNotice(message); }, []);
  const notifyStale = useCallback((message: string) => { setCanRetry(true); setNoticeWarning(true); setNotice(message); }, []);
  const [question, setQuestion] = useState<(Question & { answer: (yes: boolean) => void }) | null>(null);

  // Two reloads can overlap: one started earlier never replaces what a later one brought.
  const asked = useRef(0);
  const shown = useRef(0);
  const hasData = useRef(false);
  hasData.current = data !== undefined;
  const reload = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const started = performance.now();
      const fresh = await loadSchoolData(supabase, member.school.id);
      if (mine < shown.current) return true; // something newer is already on screen
      shown.current = mine;
      setData(fresh);
      setSyncing(false);
      writeSchoolCache(member.school.id, fresh);
      console.info(`Données de l'école chargées en ${Math.round(performance.now() - started)} ms`);
      setError("");
      return true;
    } catch (caught) {
      if (mine < shown.current) return true;
      if (import.meta.env.DEV) console.error("Chargement des données :", caught); // exact table and reason, dev only
      setError(friendlyError(caught as { code?: string; message: string }, t.errors));
      if (hasData.current) notifyStale(t.errors.notRefreshed);
      return false;
    }
  }, [member.school.id, notifyStale, t]);
  const retry = useCallback(() => { setNotice(""); setCanRetry(false); void reload(); }, [reload]);

  useEffect(() => { void reload(); }, [reload]);

  // The school's own colours (0035), from the first paint: the ones this device remembers until the
  // data says otherwise. Classtra's come back on signing out.
  const loaded = data?.school.colors;
  const [tried, setTried] = useState<string | null>(); // being tried in the settings, not saved yet
  const colors = tried !== undefined ? tried : loaded === undefined ? rememberedColors(member.school.id) : loaded;
  useLayoutEffect(() => { applyColors(parseColors(colors)); }, [colors]);
  useLayoutEffect(() => () => applyColors(null), []);
  useEffect(() => { if (loaded !== undefined) rememberColors(member.school.id, loaded); }, [loaded, member.school.id]);

  // Notices disappear on their own after a few seconds.
  useEffect(() => {
    if (!notice || canRetry) return; // an out-of-date display is said until it is retried or closed
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice, canRetry]);

  const store = useMemo<Store | null>(() => {
    if (!data) return null;
    setSchoolKind(data.school.kind ?? "formation");
    const currency = data.school.currency || "DA";
    const balances = new Map(data.balances.map((row) => [row.enrollment_id, row]));
    const enrollmentsByStudent = new Map<number, Enrollment[]>();
    for (const enrollment of data.enrollments) enrollmentsByStudent.set(enrollment.student_id, [...(enrollmentsByStudent.get(enrollment.student_id) ?? []), enrollment]);
    const statsByStudent = new Map<number, typeof data.attendanceStats>();
    for (const stat of data.attendanceStats) statsByStudent.set(stat.student_id, [...(statsByStudent.get(stat.student_id) ?? []), stat]);
    const studentsByGroup = new Map<number, number[]>();
    for (const row of data.groupStudents) studentsByGroup.set(row.group_id, [...(studentsByGroup.get(row.group_id) ?? []), row.student_id]);

    const balanceOf = (enrollmentId: number) => {
      const row = balances.get(enrollmentId);
      return { paid: row?.paid ?? 0, balance: row?.balance ?? 0, monthsDue: row?.months_due ?? null, monthsPaid: row?.months_paid ?? null, sessionsUsed: row?.sessions_used ?? null, sessionsPaid: row?.sessions_paid ?? null };
    };
    const attendanceRate = (studentId: number, groupId?: number) => {
      const stats = (statsByStudent.get(studentId) ?? []).filter((stat) => groupId === undefined || stat.group_id === groupId);
      const sessions = stats.reduce((sum, stat) => sum + stat.sessions - (stat.excused ?? 0), 0); // an excused session is not held against them
      return sessions ? percent(stats.reduce((sum, stat) => sum + stat.present + stat.late, 0), sessions) : null;
    };
    const summaryOf = (studentId: number): StudentSummary => {
      const enrollments = enrollmentsByStudent.get(studentId) ?? [];
      const billable = enrollments.filter((enrollment) => enrollment.status !== "Abandonné");
      const latest = billable[billable.length - 1] ?? enrollments[enrollments.length - 1]; // loaded in enrolled_on order; a dropped one only when there is nothing else
      const total = billable.reduce((sum, enrollment) => sum + enrollment.total, 0);
      const paid = billable.reduce((sum, enrollment) => sum + balanceOf(enrollment.id).paid, 0);
      const balance = billable.reduce((sum, enrollment) => sum + balanceOf(enrollment.id).balance, 0);
      const paymentStatus: PaymentStatus = !billable.length ? "—" : balance === 0 ? "Payé" : paid > 0 ? "Partiel" : "Non payé";
      return { enrollments, latest, status: latest?.status ?? "Sans inscription", total, paid, balance, paymentStatus, attendance: attendanceRate(studentId) };
    };

    const subscription = subscriptionOf(data.school.paid_until, data.school.billing);
    // A scheduled deletion (0034) locks the school like an expired one, with its own message.
    const frozen = data.school.is_demo || data.school.delete_after !== null || subscription.state === "frozen";
    const blocked = () => { if (frozen) notify(data.school.is_demo ? t.errors.demo : data.school.delete_after ? t.errors.deleting : t.errors.frozen, true); return frozen; };
    return {
      ...data,
      courseDiscounts: data.courseDiscounts ?? [], // a copy cached before 0039 has none
      paymentCorrections: data.paymentCorrections ?? [],
      archivedStudents: data.archivedStudents ?? [],
      features: data.features ?? { payments: false, months: false, sessions: false },
      stamps: data.stamps ?? {}, // a copy cached before 0054 has none
      me: member,
      syncing,
      subscription,
      canEdit: member.role !== "teacher",
      readOnly: frozen,
      blocked,
      isDirector: member.role === "director",
      isSoutien: data.school.kind === "soutien",
      money: (value: number) => `⁦${new Intl.NumberFormat("fr-FR").format(value).replace(/[\u202f\u00a0]/g, " ")} ${currency}⁩`,
      reload,
      notify,
      tryColors: setTried,
      ask: (next: Question) => new Promise<boolean>((resolve) => setQuestion({ ...next, answer: (yes) => { setQuestion(null); resolve(yes); } })),
      notice,
      noticeWarning,
      noticeRetry: canRetry ? retry : null,
      clearNotice: () => setNotice(""),
      save: async (action, success) => {
        if (blocked()) return false;
        const { error } = await action();
        if (error) { notify(friendlyError(error, t.errors), true); return false; }
        // The write is done either way: never let someone think it failed and do it twice.
        if (await reload()) notify(success); else notifyStale(t.errors.savedNotRefreshed);
        return true;
      },
      studentById: new Map([...data.students, ...(data.archivedStudents ?? []), ...data.hiddenStudents].map((student) => [student.id, student])),
      groupById: new Map(data.groups.map((group) => [group.id, group])),
      summaryOf,
      balanceOf,
      groupStudentIds: (groupId: number) => studentsByGroup.get(groupId) ?? [],
      attendanceRate,
    };
  }, [data, member, notice, noticeWarning, canRetry, retry, notify, notifyStale, reload, syncing, t]);

  if (!store) return <>{fallback({ error: error || undefined, retry: reload })}</>;
  return <DataContext.Provider value={store}>
    {children}
    {question && <ConfirmDialog question={question} onAnswer={question.answer} />}
  </DataContext.Provider>;
}

export function useData() {
  const store = useContext(DataContext);
  if (!store) throw new Error("useData must be used inside <DataProvider>");
  return store;
}
