// node client/src/lib/finance.check.mjs — checks monthly fees, teacher pay and re-enrollment counting.
import assert from "node:assert/strict";
import { courseMonths, courseSessions, monthsCovered, paymentCap, usedSessions, monthNumber, monthStatus, monthlyFee, reEnrollmentIds, teacherPay, totalPay } from "./finance.ts";

const course = { id: 1, duration: "6 mois" };
const enrollment = (id, student_id, enrolled_on, extra = {}) => ({ id, student_id, course_id: 1, group_id: 10, enrolled_on, status: "En cours", total: 85000, ...extra });

assert.equal(courseMonths(course), 6);
assert.equal(courseMonths({ duration: "" }), 1);
assert.equal(monthlyFee(enrollment(1, 1, "2026-03-10"), course), 14167);
assert.equal(monthNumber(enrollment(1, 1, "2026-03-10"), "2026-02"), 0);
assert.equal(monthNumber(enrollment(1, 1, "2025-12-31"), "2026-02"), 3);

const data = {
  courses: [course],
  teachers: [{ id: 5, hourly_rate: 2000 }],
  groups: [{ id: 10, teacher_id: 5, status: "Ouvert", days: ["Lun", "Mer"], start_time: "14:00:00", end_time: "16:00:00" }],
  enrollments: [enrollment(1, 1, "2026-03-10")],
  // Registers taken in March: nine sessions of 2 h. Pay follows the sessions held (0020), not the timetable.
  groupSessions: ["02", "04", "09", "11", "16", "18", "23", "25", "30"].map((day) => ({ group_id: 10, session_date: `2026-03-${day}` })),
};
assert.equal(totalPay(teacherPay("2026-03", data)), 9 * 2 * 2000);
assert.equal(totalPay(teacherPay("2026-04", data)), 0, "no register in April: no session, no hourly pay");
assert.equal(totalPay(teacherPay("2026-09", data)), 0);          // the 6-month course ended in August
assert.equal(totalPay(teacherPay("2026-04", { ...data, enrollments: [enrollment(1, 1, "2026-03-10", { status: "Abandonné" })] })), 0);

// École de soutien: monthly enrollments run until ends_on; a fixed salary is paid once a month.
const monthlyData = { ...data, teachers: [{ id: 5, hourly_rate: 2000, monthly_salary: 30000, pay_mode: "month" }], enrollments: [enrollment(1, 1, "2026-03-10", { monthly_fee: 3000, total: 0, ends_on: "2026-11-02" })] };
assert.equal(totalPay(teacherPay("2026-11", monthlyData)), 30000);
assert.equal(totalPay(teacherPay("2026-12", monthlyData)), 0, "nothing after ends_on");
// Share of the fees (0038): 40 % of what the group's students paid that month; deleted payments
// and other months do not count, and the school keeps the rest.
const pay = (amount, paid_on, status = "ok") => ({ enrollment_id: 1, amount, paid_on, status });
const shareData = { ...data, teachers: [{ id: 5, pay_mode: "percent", revenue_share: 40 }],
  payments: [pay(20000, "2026-03-12"), pay(5000, "2026-03-20", "deleted"), pay(9000, "2026-04-02")] };
const march = teacherPay("2026-03", shareData).get(5);
assert.equal(march.revenue, 20000);
assert.equal(march.amount, 8000);
assert.equal(march.revenue - march.amount, 12000, "the school keeps 60 %");
assert.equal(teacherPay("2026-04", shareData).get(5).amount, 3600, "paid in April, counted in April even with no register");
assert.equal(teacherPay("2026-03", { ...data, payments: shareData.payments }).get(5).revenue, 20000, "revenue is known whatever the mode");
assert.equal(monthlyFee(monthlyData.enrollments[0], course), 3000);

// Per student (0030): the students running that month × the rate, whatever the hours.
const perStudent = { ...data, teachers: [{ id: 5, hourly_rate: 2000, per_student_rate: 800, pay_mode: "student" }], enrollments: [enrollment(1, 1, "2026-03-10"), enrollment(2, 2, "2026-03-12"), enrollment(3, 3, "2026-03-15", { status: "Abandonné" })] };
assert.equal(totalPay(teacherPay("2026-03", perStudent)), 2 * 800, "a dropped student is not paid for");
assert.equal(teacherPay("2026-03", perStudent).get(5).students, 2);

// A group filled from its own panel (members, no enrolment in it) counts once it held a session.
const panelOnly = { ...data, enrollments: [], groupStudents: [{ group_id: 10, student_id: 1 }, { group_id: 10, student_id: 2 }, { group_id: 10, student_id: 3 }] };
assert.equal(totalPay(teacherPay("2026-03", { ...panelOnly, teachers: [{ id: 5, monthly_salary: 30000, pay_mode: "month" }] })), 30000, "salary paid");
assert.equal(totalPay(teacherPay("2026-03", { ...panelOnly, teachers: [{ id: 5, per_student_rate: 800, pay_mode: "student" }] })), 3 * 800, "its members are its students");
assert.equal(totalPay(teacherPay("2026-03", panelOnly)), 9 * 2 * 2000, "hours held");
assert.equal(totalPay(teacherPay("2026-04", panelOnly)), 0, "no session that month: not counted");

// Both kinds in one group: the 2 running enrolments, plus a pupil added from the panel; the dropped one is not paid for.
const mixed = { ...perStudent, groupStudents: [1, 2, 3, 4].map((student_id) => ({ group_id: 10, student_id })) };
assert.equal(teacherPay("2026-03", mixed).get(5).students, 3);
assert.equal(totalPay(teacherPay("2026-03", mixed)), 3 * 800, "adding a pupil to the group raises per-student pay");

// Per student is paid in proportion to the sessions held. Formation: planned = timetable days in the
// month (Mondays and Wednesdays of March 2026: 9). Monthly subject: its sessions per month.
const fewHeld = { ...perStudent, groupSessions: perStudent.groupSessions.slice(0, 3) };
assert.equal(totalPay(teacherPay("2026-03", fewHeld)), Math.round(2 * 800 * 3 / 9), "3 of 9 sessions: a third");
assert.deepEqual([teacherPay("2026-03", fewHeld).get(5).held, teacherPay("2026-03", fewHeld).get(5).planned], [3, 9]);
const monthlySubject = { ...fewHeld, groups: fewHeld.groups.map((group) => ({ ...group, course_id: 1 })), courses: [{ ...course, billing: "monthly", sessions_per_month: 12 }] };
assert.equal(totalPay(teacherPay("2026-03", monthlySubject)), 2 * 800 * 3 / 12, "3 of 12: a quarter");
assert.equal(totalPay(teacherPay("2026-03", { ...perStudent, groupSessions: [...perStudent.groupSessions, { group_id: 10, session_date: "2026-03-31" }] })), 2 * 800, "an extra session never pays more than the full amount");
assert.equal(monthStatus(3000, 7000, 2), "paid");
assert.equal(monthStatus(3000, 7000, 3), "partly");
assert.equal(monthStatus(3000, 7000, 4), "unpaid");

assert.deepEqual([...reEnrollmentIds([enrollment(3, 1, "2026-05-01"), enrollment(2, 2, "2026-01-01"), enrollment(1, 1, "2026-01-01")])], [3]);

// HI-04: a cancelled group still pays for the sessions it held, and nothing in the months it held none.
const cancelled = { ...data, groups: data.groups.map((group) => ({ ...group, status: "Annulé" })) };
assert.equal(totalPay(teacherPay("2026-03", cancelled)), 9 * 2 * 2000);
assert.equal(totalPay(teacherPay("2026-04", cancelled)), 0);
// HI-05: hours to the minute, only the amount is rounded.
const timed = (end_time, sessions) => ({ ...data, groups: data.groups.map((group) => ({ ...group, end_time })), groupSessions: data.groupSessions.slice(0, sessions) });
assert.equal(teacherPay("2026-03", timed("15:30:00", 3)).get(5).hours, 4.5);
assert.equal(totalPay(teacherPay("2026-03", timed("15:30:00", 3))), 9000);
assert.equal(totalPay(teacherPay("2026-03", timed("15:15:00", 1))), 2500);
// A refund (a negative line) is taken off the revenue, and so off a share of the fees.
assert.equal(teacherPay("2026-03", { ...shareData, payments: [...shareData.payments, pay(-5000, "2026-03-25", "refund")] }).get(5).amount, 6000);

// Task 7: at most what is owed; more only by choosing months ahead.
const cap = (extra) => paymentCap({ owed: 3000, paid: 0, fee: 3000, ahead: 0, running: true, ...extra });
assert.equal(cap({}), 3000);
assert.equal(cap({ ahead: 2 }), 9000);
assert.equal(cap({ paid: 1000 }), 2000);
assert.equal(cap({ paid: 4000, ahead: 1 }), 2000, "a month begun ahead only needs its rest");
assert.equal(cap({ paid: 6000, ahead: 1 }), 3000);
assert.equal(cap({ ahead: 2, running: false }), 3000, "an ended enrolment never pays ahead");
assert.equal(cap({ owed: 45000, fee: null, ahead: 3 }), 45000, "nor does a course paid as a whole");
assert.deepEqual(monthsCovered(0, 9000, 3000), [1, 3]);
assert.deepEqual(monthsCovered(4000, 2000, 3000), [2, 2]);
assert.deepEqual(monthsCovered(3000, 500, 3000), [2, 2]);

// Task 8: sessions used = held from the first presence, minus the excused ones, up to ends_on.
const mark = (day, status, group_id = 10) => ({ student_id: 1, group_id, session_date: `2026-03-${day}`, status });
const pupil = enrollment(1, 1, "2026-03-01", { monthly_fee: 3000 });
assert.equal(usedSessions(pupil, data.groupSessions, []), 0);
assert.equal(usedSessions(pupil, data.groupSessions, [mark("09", "P")]), 7);
assert.equal(usedSessions(pupil, data.groupSessions, [mark("09", "L"), mark("16", "E"), mark("02", "P", 99)]), 6);
assert.equal(usedSessions({ ...pupil, ends_on: "2026-03-16" }, data.groupSessions, [mark("09", "P")]), 3);
assert.deepEqual(courseSessions({ ...data.groups[0], starts_on: "2026-03-01", ends_on: "2026-03-31" }, data.groupSessions.slice(0, 4)), { held: 4, planned: 9 });
assert.equal(courseSessions({ ...data.groups[0], starts_on: "2026-03-01", ends_on: null }, []), null);
console.log("finance ok");

// One session with its own hours and teacher (0061).
{
  const two = { ...data, teachers: [{ id: 5, hourly_rate: 2000 }, { id: 6, hourly_rate: 1000 }], enrollments: [enrollment(1, 1, "2026-03-10", { group_id: 10 })],
    groupSessions: [...data.groupSessions, { group_id: 10, session_date: "2026-03-30", slot: 77 }],
    sessions: [{ id: 77, group_id: 10, session_date: "2026-03-30", extra: true, start_time: "18:00:00", end_time: "19:30:00", teacher_id: 6 }, { id: 78, group_id: 10, session_date: "2026-03-02", extra: false, start_time: "14:00:00", end_time: "15:00:00", teacher_id: null }] };
  const pay = teacherPay("2026-03", two);
  assert.equal(pay.get(5).amount, (8 * 2 + 1) * 2000, "eight full sessions and a shorter one");
  assert.equal(pay.get(6).amount, 1500, "the stand-in is paid for the session given");
  assert.equal(pay.get(6).revenue, 0);
  const share = teacherPay("2026-03", { ...two, teachers: [{ id: 5, pay_mode: "student", per_student_rate: 1000 }, { id: 6, pay_mode: "student", per_student_rate: 1000 }] });
  assert.equal(totalPay(share), 1000, "ten sessions given by two: one full pay between them");
  const gone = { ...data, groups: [{ ...data.groups[0], deleted_at: "2026-03-31T10:00:00Z" }] };
  assert.equal(totalPay(teacherPay("2026-03", gone)), 9 * 2 * 2000, "deleting the group keeps what was earned");
  assert.equal(teacherPay("2026-04", gone).size, 0, "and nothing after");
  const dated = { id: 10, days: ["Lun"], starts_on: "2026-03-01", ends_on: "2026-03-31" }; // five Mondays
  assert.deepEqual(courseSessions(dated, [], [{ id: 1, group_id: 10, session_date: "2026-03-02", extra: false, cancelled: true }, { id: 2, group_id: 10, session_date: "2026-03-03", extra: true, cancelled: false }, { id: 3, group_id: 10, session_date: "2026-03-04", extra: true, cancelled: false }]), { held: 0, planned: 6 });
}
console.log("sessions of their own: ok");
