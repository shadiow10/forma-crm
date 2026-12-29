import { useAppT } from "../appCopy";
import { useData } from "../data";
import type { Enrollment, EnrollmentStatus } from "../lib/queries";
import { supabase } from "../lib/supabase";

export const isRunning = (status: EnrollmentStatus) => status === "Inscrit" || status === "En cours";

// What can be done to an enrolment, from the student's profile and from the Enrolments page alike.
export function useEnrollmentActions() {
  const t = useAppT();
  const f = t.student;
  const { enrollments, paymentLog, courses, balanceOf, money, save, ask, notify, blocked, features } = useData();
  const courseName = (id: number) => courses.find((course) => course.id === id)?.name ?? f.deletedCourse;

  // Dropped out: it leaves the profile for the list of the Enrolments page, where the rest is still owed.
  const dropOut = async (enrollment: Enrollment) => {
    const { balance: left } = balanceOf(enrollment.id);
    if (blocked() || !(await ask({ title: f.dropOutTitle(courseName(enrollment.course_id)), text: f.dropOutText + (left > 0 ? f.dropOutLeft(money(left)) : ""), confirmLabel: f.dropOut, icon: "warning" }))) return;
    await save(() => supabase.from("enrollments").update({ status: "Abandonné" }).eq("id", enrollment.id), f.statusSaved);
  };
  // Opening a finished or dropped enrolment again: not beside another running one in the same course,
  // and a monthly one is billed again, so its last day goes.
  const setStatus = async (enrollment: Enrollment, status: EnrollmentStatus) => {
    if (status === "Abandonné") return dropOut(enrollment);
    const reopened = isRunning(status) && !isRunning(enrollment.status);
    if (reopened && enrollments.some((other) => other.id !== enrollment.id && other.student_id === enrollment.student_id && other.course_id === enrollment.course_id && isRunning(other.status))) return notify(t.errors.alreadyEnrolled, true);
    await save(() => supabase.from("enrollments").update({ status, ...(reopened && enrollment.ends_on && !features.months ? { ends_on: null } : {}) }).eq("id", enrollment.id), f.statusSaved);
  };
  // Never with money on it: the payments are refunded or deleted first, so none disappears unseen.
  const remove = async (enrollment: Enrollment, seePayments: () => void) => {
    const rows = paymentLog.filter((payment) => payment.enrollment_id === enrollment.id);
    const paid = rows.reduce((sum, payment) => sum + (payment.status === "deleted" ? 0 : payment.amount), 0);
    if (paid !== 0 || (rows.length && !features.sessions)) {
      if (await ask({ title: f.payFirstTitle, text: f.payFirst(money(paid)), confirmLabel: f.seeItsPayments, icon: "wallet" })) seePayments();
      return;
    }
    if (blocked() || !(await ask({ title: f.enrollDeleteTitle(courseName(enrollment.course_id)), text: f.enrollDeleteText, confirmLabel: t.common.del, danger: true }))) return;
    await save(async () => {
      if (features.sessions) return supabase.rpc("delete_enrollment", { p_enrollment_id: enrollment.id });
      const removed = await supabase.from("enrollments").delete().eq("id", enrollment.id);
      if (removed.error || enrollment.group_id === null || enrollments.some((other) => other.id !== enrollment.id && other.student_id === enrollment.student_id && other.group_id === enrollment.group_id)) return removed;
      return supabase.from("group_students").delete().eq("group_id", enrollment.group_id).eq("student_id", enrollment.student_id);
    }, f.enrollDeleted);
  };
  return { dropOut, setStatus, remove, courseName };
}
