import { useEffect, useState } from "react";
import { useAppT } from "../appCopy";
import { useData } from "../data";
import { courseSessions, usedSessions } from "../lib/finance";
import type { SessionMark } from "../lib/finance";
import { fetchAll } from "../lib/queries";
import type { Enrollment } from "../lib/queries";
import { supabase } from "../lib/supabase";

// "How many sessions do I have left?" (Task 8). Counted here from the group's sessions and the
// student's own marks; once the database gives sessions_used and sessions_paid, those are shown.

// A student's marks, read when they are on screen. Kept for the printed receipt, which is drawn at once.
const known = new Map<number, SessionMark[]>();
export async function loadMarks(studentIds: number[]) {
  const ids = [...new Set(studentIds)];
  if (!ids.length) return;
  // No "A": an absence counts like any session held, only P/L (the first one) and E change the count.
  const rows = await fetchAll<SessionMark>(() => supabase.from("attendance").select("student_id, group_id, session_date, status").in("student_id", ids).in("status", ["P", "L", "E"]), ["session_date", "group_id", "student_id"]);
  for (const id of ids) known.set(id, rows.filter((row) => row.student_id === id));
}

export type SessionCount = { used: number; paid: number; monthsPaid: number | null };

// Returns the count of an enrolment, or null when it is not known (still loading, not readable, or
// a course without dates): better nothing than a wrong number.
export function useSessionCount(enrollments: Enrollment[]) {
  const { courses, groupById, groupSessions, school, balanceOf } = useData();
  const [, redraw] = useState(0);
  const toRead = [...new Set(enrollments.filter((item) => item.monthly_fee && balanceOf(item.id).sessionsUsed === null).map((item) => item.student_id))].sort((a, b) => a - b).join(",");
  useEffect(() => {
    if (!toRead) return;
    let live = true;
    loadMarks(toRead.split(",").map(Number)).then(() => { if (live) redraw((n) => n + 1); }, () => {}); // not readable: no count shown
    return () => { live = false; };
  }, [toRead, groupSessions]); // groupSessions: read again after every refresh
  return (enrollment: Enrollment): SessionCount | null => {
    const group = enrollment.group_id ? groupById.get(enrollment.group_id) : undefined;
    if (enrollment.monthly_fee === null) {
      const whole = group && courseSessions(group, groupSessions);
      return whole ? { used: whole.held, paid: whole.planned, monthsPaid: null } : null;
    }
    if (!enrollment.monthly_fee) return null; // free: nothing is paid by the month
    const { paid, sessionsUsed, sessionsPaid, monthsPaid } = balanceOf(enrollment.id);
    const months = monthsPaid ?? Math.floor(paid / enrollment.monthly_fee);
    if (sessionsUsed !== null) return { used: sessionsUsed, paid: sessionsPaid ?? 0, monthsPaid: months };
    const marks = known.get(enrollment.student_id);
    if (!marks || !group) return null;
    const perMonth = courses.find((course) => course.id === enrollment.course_id)?.sessions_per_month ?? school.sessions_per_month;
    return { used: usedSessions(enrollment, groupSessions, marks), paid: months * perMonth, monthsPaid: months };
  };
}

// "3/4 · payé jusqu'au mois 1 · 1 restante", or "12 sur 20 tenues · 8 restantes".
export function useSessionText() {
  const m = useAppT().track;
  return (count: SessionCount) => count.monthsPaid === null ? m.held(count.used, count.paid)
    : [`\u2066${count.used}/${count.paid}\u2069`, count.monthsPaid > 0 ? m.paidUpTo(count.monthsPaid) : "", count.used > count.paid ? m.sessionsOwed(count.used - count.paid) : m.sessionsLeft(count.paid - count.used)].filter(Boolean).join(" · ");
}
