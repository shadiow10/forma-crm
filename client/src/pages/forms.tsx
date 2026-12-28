import { useEffect, useState } from "react";
import { label as labelOf, useAppT } from "../appCopy";
import { friendlyError, useData } from "../data";
import type { Discount, Enrollment, Group, Payment, Student } from "../lib/queries";
import { discounted, offLabel } from "../lib/discounts";
import { openFile, removeFile, uploadProof } from "../lib/files";
import { courseMonths, monthsCovered, paymentCap } from "../lib/finance";
import type { AppCopy } from "../appCopy";
import type { FieldDef } from "../ui";
import { datesCross, roomClashes, sameRoom } from "../lib/rooms";
import { supabase } from "../lib/supabase";
import { Drawer, FormModal } from "../appUI";
import { Button, DAYS, EmptyState, PALETTE, formatDate, formatDateTime, formatTime, todayISO } from "../ui";

// Stored values; their labels are translated where they are shown.
// Enrolment and group dates (testing, error 3); a date of birth or a payment is never in the future.
const DATE_RANGE = { minDate: "2000-01-01", maxDate: "2100-12-31" };
const oddTime = (time: string | undefined) => Boolean(time) && (time! < "06:00" || time! > "23:00");

export const METHODS = ["Espèces", "Virement", "Chèque"];
// A transfer or a cheque is recorded with its proof (0040); cash needs none.
export const needsProof = (method: string) => method === "Virement" || method === "Chèque";
const proofField = (t: AppCopy, method: string): FieldDef => ({ key: "proof", label: t.payments.fProof, type: "file", required: true, full: true, hint: t.payments.proofHint(labelOf(t.v.method, method)) });
// Uploads the proof (when there is one), then records with its path; a refused record takes the file back.
async function withProof<R extends { error: { code?: string; message: string } | null }>(schoolId: number, studentId: number, file: File | undefined, write: (proofPath: string | null) => PromiseLike<R>) {
  if (!file) return write(null);
  const stored = await uploadProof(schoolId, studentId, file);
  if ("error" in stored) return { error: { code: "CL008", message: stored.error ?? "" } };
  const result = await write(stored.path);
  if (result.error) await removeFile(stored.path);
  return result;
}
const text = (value: string | undefined) => value?.trim() || null;

// École de soutien: the Algerian school years (primaire, CEM → BEM, lycée → BAC) and the lycée streams.
// The codes are what every school writes, in every language.
export const LEVELS = ["1AP", "2AP", "3AP", "4AP", "5AP", "1AM", "2AM", "3AM", "4AM", "1AS", "2AS", "3AS"];
// ponytail: stored and shown in French; add a v.filiere map if Arabic-only schools ask for it.
export const FILIERES = ["Tronc commun Sciences", "Tronc commun Lettres", "Sciences expérimentales", "Mathématiques", "Techniques mathématiques", "Gestion et économie", "Lettres et philosophie", "Langues étrangères"];
export const levelOptions = (none: string) => [{ value: "", label: none }, ...LEVELS.map((value) => ({ value, label: value }))];

// Create or edit a student. onSaved receives the student id.
export function StudentForm({ student, onClose, onSaved }: { student?: Student; onClose: () => void; onSaved?: (id: number) => void }) {
  const t = useAppT();
  const f = t.student;
  const { school, save, isSoutien, members, students, me } = useData();
  // Who follows the student: the team, as far as this person may see it, and the names already in use.
  const team = [...new Set([...members.map((member) => member.full_name || member.email), me.full_name, ...students.map((item) => item.staff), student?.staff].filter((name): name is string => Boolean(name)))].sort();
  return <FormModal
    title={student ? f.formEdit : f.formNew} subtitle={f.formSubject} submitLabel={student ? t.common.save : f.submitNew} onClose={onClose}
    initial={{
      // Saved before names were split: the old full name goes in "Nom", to be divided by hand.
      last_name: student?.last_name ?? (student?.first_name ? "" : student?.full_name ?? ""), first_name: student?.first_name ?? "", phone: student?.phone ?? "", email: student?.email ?? "", dob: student?.dob ?? "",
      level: student?.level ?? "", filiere: student?.filiere ?? "", parent_name: student?.parent_name ?? "", parent_phone: student?.parent_phone ?? "", staff: student?.staff ?? "",
    }}
    fields={(values) => [
      { key: "last_name", label: f.fLast, required: true, name: true, placeholder: f.fLastPlaceholder },
      { key: "first_name", label: f.fFirst, required: true, name: true, placeholder: f.fFirstPlaceholder },
      { key: "phone", label: t.common.phone, type: "tel", required: true, placeholder: f.fPhonePlaceholder },
      { key: "parent_phone", label: t.track.emergencyPhone, type: "tel", placeholder: f.fPhonePlaceholder },
      { key: "parent_name", label: t.track.emergencyName, name: true },
      ...(isSoutien ? [
        { key: "level", label: t.so.fLevel, type: "select" as const, options: levelOptions("—") },
        ...(values.level.endsWith("AS") ? [{ key: "filiere", label: t.so.fFiliere, type: "select" as const, options: [{ value: "", label: "—" }, ...FILIERES] }] : []),
      ] : []),
      { key: "email", label: t.common.email, type: "email", placeholder: f.fEmailPlaceholder },
      { key: "dob", label: f.fDob, type: "date", minDate: "1900-01-01", maxDate: todayISO() },
      { key: "staff", label: t.track.staff, type: "select", options: [{ value: "", label: t.track.staffNone }, ...team.map((name) => ({ value: name, label: name }))] },
    ]}
    onSubmit={async (values) => {
      const row = {
        // full_name stays what the app searches and sorts on: "NOM Prénom", as on an Algerian card.
        last_name: values.last_name.trim(), first_name: values.first_name.trim(), full_name: `${values.last_name.trim()} ${values.first_name.trim()}`, phone: values.phone.trim(), email: text(values.email), dob: values.dob || null,
        parent_name: text(values.parent_name), parent_phone: text(values.parent_phone), staff: values.staff || null,
        ...(isSoutien ? { level: values.level || null, filiere: values.level.endsWith("AS") ? values.filiere || null : null } : {}),
      };
      let id = student?.id;
      const ok = await save(async () => {
        if (student) return supabase.from("students").update(row).eq("id", student.id);
        const result = await supabase.from("students").insert({ ...row, school_id: school.id }).select("id").single();
        id = result.data?.id;
        return result;
      }, student ? f.savedEdit : f.savedNew(row.full_name));
      if (ok && id) onSaved?.(id);
      return ok;
    }}
  />;
}

// New enrollment: student (unless given), course, group of that course, price, first payment.
export function EnrollmentForm({ studentId, onClose }: { studentId?: number; onClose: () => void }) {
  const t = useAppT();
  const e = t.enrollForm;
  const { school, courses, groups, students, enrollments, groupStudentIds, save, money, discounts, isDirector } = useData();
  const offered = discounts.filter((discount) => discount.active);
  if (!courses.length) {
    return <Drawer title={e.title} eyebrow={e.subject} onClose={onClose}>
      <EmptyState title={e.noCourse} text={e.noCourseText} />
    </Drawer>;
  }
  // Only groups with a seat left: a full group takes no one else.
  const groupsOf = (courseId: string) => groups.filter((group) => String(group.course_id) === courseId && group.status !== "Annulé" && groupStudentIds(group.id).length < group.capacity);
  // One running enrolment per course: the ones the student already follows are not offered again.
  // Finished or dropped, a course can be taken again.
  const takenBy = (student: string) => new Set(enrollments.filter((item) => String(item.student_id) === student && isRunning(item)).map((item) => item.course_id));
  const coursesFor = (student: string) => { const taken = takenBy(student); return courses.filter((item) => !taken.has(item.id)); };
  const firstStudent = String(studentId ?? students[0]?.id ?? "");
  const startOf = (student: string) => { const course = String(coursesFor(student)[0]?.id ?? ""); return { course, group: String(groupsOf(course)[0]?.id ?? "") }; };
  // The office picks a discount from the list the director keeps in Settings. Only the director may
  // also type a price of their own (0053), which then replaces the discount.
  const priceOf = (values: Record<string, string>) => customPrice(values, isDirector)
    ?? discountedPrice(courses.find((item) => String(item.id) === values.course)?.price ?? 0, offered.find((discount) => String(discount.id) === values.discount));
  return <FormModal
    title={e.title} subtitle={e.subject} submitLabel={e.submit} onClose={onClose}
    derive={(key, values) => key === "student" && !coursesFor(values.student).some((item) => String(item.id) === values.course) ? startOf(values.student)
      : key === "course" ? { group: String(groupsOf(values.course)[0]?.id ?? "") } : {}}
    initial={{ student: firstStudent, ...startOf(firstStudent), enrolled_on: todayISO(), discount: "", custom_price: "", first_payment: "", method: "Espèces", notes: "" }}
    fields={(values) => {
      const course = courses.find((item) => String(item.id) === values.course);
      const monthly = course?.billing === "monthly";
      const taken = [...takenBy(values.student)].map((id) => courses.find((item) => item.id === id)?.name ?? "?");
      return [
        ...(studentId ? [] : [{ key: "student", label: t.common.student, type: "select" as const, required: true, full: true, options: students.map((student) => ({ value: String(student.id), label: `${student.full_name} · ${student.phone}` })) }]),
        { key: "course", label: t.common.course, type: "select", required: true, hint: taken.length ? t.track.already(taken.join(", ")) : undefined, options: coursesFor(values.student).map((item) => ({ value: String(item.id), label: `${item.name} · ${money(item.price)}${item.billing === "monthly" ? ` ${t.so.perMonth}` : ""}` })) },
        { key: "group", label: t.common.group, type: "select", options: [{ value: "", label: e.noGroupYet }, ...groupsOf(values.course).map((group) => ({ value: String(group.id), label: groupLabel(group, t.v.day) }))] },
        { key: "enrolled_on", label: e.date, type: "date", required: true, ...DATE_RANGE },
        { key: "discount", label: e.discount, type: "select", hint: e.priceIs(`${money(priceOf(values))}${monthly ? ` ${t.so.perMonth}` : ""}`), options: [{ value: "", label: e.noDiscount }, ...offered.map((discount) => ({ value: String(discount.id), label: `${discount.name} · ${offLabel(discount, money)}` }))] },
        ...(isDirector ? [customPriceField(e)] : []),
        { key: "first_payment", label: monthly ? t.so.firstMonth : e.firstPayment, type: "number", placeholder: "0" },
        { key: "method", label: t.payments.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
        ...(Number(values.first_payment || 0) > 0 && needsProof(values.method) ? [proofField(t, values.method)] : []),
        { key: "notes", label: e.notes, type: "textarea", full: true, placeholder: e.notesPlaceholder },
      ];
    }}
    validate={(values) => ({
      student: values.student ? "" : e.errStudent,
      group: values.group && !groupsOf(values.course).some((group) => String(group.id) === values.group) ? e.errGroup : "",
      // Monthly: the first payment settles month 1, so it is capped at one month's fee.
      first_payment: Number(values.first_payment || 0) > priceOf(values) ? e.errPayment : "",
    })}
    onSubmit={(values, files) => {
      const course = courses.find((item) => String(item.id) === values.course)!;
      const student = students.find((item) => String(item.id) === (studentId ? String(studentId) : values.student));
      const price = priceOf(values);
      const pupil = Number(studentId ?? values.student);
      return save(() => withProof(school.id, pupil, files.proof, (proofPath) => supabase.rpc("create_enrollment", {
        p_school_id: school.id, p_student_id: pupil, p_course_id: course.id, p_group_id: values.group ? Number(values.group) : null,
        p_enrolled_on: values.enrolled_on, p_total: course.billing === "monthly" ? 0 : price, p_notes: values.notes,
        p_first_payment: Number(values.first_payment || 0), p_method: values.method,
        p_monthly_fee: course.billing === "monthly" ? price : null,
        p_discount_id: values.discount && customPrice(values, isDirector) === null ? Number(values.discount) : null,
        // Only sent with a proof, so a database without 0040 still takes cash enrollments.
        ...(proofPath ? { p_proof_path: proofPath } : {}),
      })), e.saved(student?.full_name ?? e.someone, course.name));
    }}
  />;
}

// The price a discount gives (0049): the course price minus a percentage (rounded to the unit) or a
// fixed amount (never below 0), exactly as the database checks it.
export const discountedPrice = (price: number, discount: Pick<Discount, "percent" | "amount"> | undefined) => (discount ? discounted(price, discount) : price);

// The day before the same date N months later: a 3-month group starting on 1 Oct ends on 31 Dec.
export function addMonths(isoDate: string, months: number) {
  const [y, m, d] = isoDate.split("-").map(Number);
  // Same day N months later, clamped to that month (31 Jan + 1 month → 28 Feb), then the day before.
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(y, m - 1 + months, Math.min(d, last) - 1));
  return end.toISOString().slice(0, 10);
}

export const groupLabel = (group: Group, day: Record<string, string>) =>
  `${group.name}${group.days.length ? ` · ${group.days.map((item) => day[item] ?? item).join(" ")}` : ""}${group.start_time ? ` ${formatTime(group.start_time)}` : ""}`;

const isRunning = (enrollment: Pick<Enrollment, "status"> | undefined) => enrollment?.status === "Inscrit" || enrollment?.status === "En cours";

// Record a payment. At most what is owed; more only by choosing a number of months to pay ahead,
// which fills the amount. The months it settles are worked out, in order, never picked.
export function PaymentForm({ enrollmentId, onClose }: { enrollmentId?: number; onClose: () => void }) {
  const t = useAppT();
  const p = t.payments;
  const { school, enrollments, studentById, courses, balanceOf, money, save, features } = useData();
  const enrollmentById = new Map(enrollments.map((enrollment) => [enrollment.id, enrollment]));
  const canAhead = (id: number) => (enrollmentById.get(id)?.monthly_fee ?? 0) > 0 && isRunning(enrollmentById.get(id));
  const maxAmount = (id: number, ahead = 0) => {
    const enrollment = enrollmentById.get(id);
    return enrollment ? paymentCap({ owed: enrollment.total, paid: balanceOf(id).paid, fee: enrollment.monthly_fee, ahead, running: isRunning(enrollment) }) : 0;
  };
  // Months already settled: the database's count when it has one (fees may have changed since).
  const settled = (id: number) => { const { paid, monthsPaid } = balanceOf(id); const fee = enrollmentById.get(id)!.monthly_fee!; return monthsPaid === null ? paid : monthsPaid * fee + (paid % fee); };
  const allOpen = enrollments.filter((enrollment) => enrollment.status !== "Abandonné" && maxAmount(enrollment.id, 1) > 0); // up to date: may still pay ahead
  // Opened from a student's record: only that student's enrolments, so a payment never lands on
  // someone else. From the Payments page: every open enrolment of the school.
  const forStudent = enrollmentId ? enrollmentById.get(enrollmentId)?.student_id : undefined;
  const open = forStudent === undefined ? allOpen : [
    ...allOpen.filter((enrollment) => enrollment.student_id === forStudent),
    ...(allOpen.some((enrollment) => enrollment.id === enrollmentId) ? [] : [enrollmentById.get(enrollmentId!)!]),
  ];
  const studentName = forStudent === undefined ? undefined : studentById.get(forStudent)?.full_name;
  const label = (id: number) => {
    const enrollment = enrollmentById.get(id)!;
    const course = `${courses.find((item) => item.id === enrollment.course_id)?.name ?? "?"} ${p.left(money(balanceOf(id).balance))}`;
    return forStudent === undefined ? `${studentById.get(enrollment.student_id)?.full_name ?? "?"} · ${course}` : course;
  };
  const first = enrollmentId ?? open[0]?.id;
  return <FormModal
    title={studentName ? `${p.formTitle} — ${studentName}` : p.formTitle} subtitle={p.formSubject} submitLabel={p.formSubmit} onClose={onClose}
    derive={(key, values) => {
      if (key === "enrollment") return { ahead: "", amount: "" };
      return key === "ahead" ? { amount: Number(values.ahead) > 0 ? String(maxAmount(Number(values.enrollment), Math.floor(Number(values.ahead)))) : "" } : {};
    }}
    initial={{ enrollment: first ? String(first) : "", ahead: "", amount: "", paid_on: todayISO(), method: "Espèces" }}
    fields={(values) => {
      const id = Number(values.enrollment);
      const fee = enrollmentById.get(id)?.monthly_fee;
      const amount = Number(values.amount) || 0;
      const max = maxAmount(id, Number(values.ahead) || 0);
      const covered = fee && amount > 0 && amount <= max ? monthsCovered(settled(id), amount, fee) : null;
      return [
        // A student with one enrolment: shown, not a choice.
        { key: "enrollment", label: p.fEnrollment, type: "select", required: true, full: true, disabled: forStudent !== undefined && open.length === 1, options: open.map((enrollment) => ({ value: String(enrollment.id), label: label(enrollment.id) })) },
        ...(canAhead(id) ? [{ key: "ahead", label: t.track.ahead, type: "number" as const, min: 0, max: 60, placeholder: "0", hint: t.track.aheadHint }] : []),
        { key: "amount", label: p.fAmount(school.currency), type: "number", required: true, min: 1, placeholder: max ? String(max) : undefined,
          hint: [t.track.atMost(money(max)), covered ? t.track.covers(...covered) : "", amount > 0 && amount < balanceOf(id).balance ? t.track.leftAfter(money(balanceOf(id).balance - amount)) : ""].filter(Boolean).join(" ") },
        { key: "paid_on", label: p.fDate, type: "date", required: true, minDate: "2000-01-01", maxDate: todayISO() },
        { key: "method", label: p.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
        ...(needsProof(values.method) ? [proofField(t, values.method)] : []),
      ];
    }}
    validate={(values) => ({
      enrollment: values.enrollment ? "" : p.errNoEnrollment,
      amount: values.enrollment && Number(values.amount) > maxAmount(Number(values.enrollment), Number(values.ahead) || 0)
        ? (canAhead(Number(values.enrollment)) ? t.track.tooMuch : t.track.atMost)(money(maxAmount(Number(values.enrollment), Number(values.ahead) || 0))) : "",
    })}
    onSubmit={(values, files) => save(
      () => withProof(school.id, enrollmentById.get(Number(values.enrollment))!.student_id, files.proof, (proofPath) => supabase.from("payments").insert({
        school_id: school.id, enrollment_id: Number(values.enrollment), amount: Number(values.amount), paid_on: values.paid_on, method: values.method,
        ...(enrollmentById.get(Number(values.enrollment))?.monthly_fee ? { month_no: monthsCovered(settled(Number(values.enrollment)), Number(values.amount), enrollmentById.get(Number(values.enrollment))!.monthly_fee!)[0] } : {}),
        ...(features.payments ? { months_ahead: canAhead(Number(values.enrollment)) ? Number(values.ahead) || 0 : 0 } : {}),
        ...(proofPath ? { proof_path: proofPath } : {}),
      })),
      p.saved(money(Number(values.amount))),
    )}
  />;
}

// École de soutien: one visit to the desk, several subjects. Each ticked month becomes its own
// payment row (so balances and receipts stay per subject), all printed on one receipt.
export function MultiPaymentForm({ onClose, onPaid }: { onClose: () => void; onPaid: (paymentIds: number[]) => void }) {
  const t = useAppT();
  const s = t.so;
  const { school, enrollments, students, courses, balanceOf, money, save, features } = useData();
  // A free subject (fee 0) has nothing to pay, so it is not offered.
  const monthly = enrollments.filter((enrollment) => (enrollment.monthly_fee ?? 0) > 0 && (enrollment.status === "Inscrit" || enrollment.status === "En cours"));
  const pupils = students.filter((student) => monthly.some((enrollment) => enrollment.student_id === student.id));
  // The next month to settle for each subject, with what is left on it (it may be partly paid).
  const nextMonth = (enrollmentId: number) => {
    const enrollment = monthly.find((item) => item.id === enrollmentId)!;
    const fee = enrollment.monthly_fee!;
    const { paid } = balanceOf(enrollmentId);
    const n = Math.floor(paid / fee) + 1;
    return { n, amount: fee * n - paid, ahead: n > (balanceOf(enrollmentId).monthsDue ?? 1) };
  };
  const subjectsOf = (studentId: string) => monthly.filter((enrollment) => String(enrollment.student_id) === studentId);
  const courseName = (id: number) => courses.find((course) => course.id === id)?.name ?? "?";
  const dueTicks = (studentId: string) => subjectsOf(studentId).filter((enrollment) => !nextMonth(enrollment.id).ahead).map((enrollment) => String(enrollment.id)).join(",");
  const firstPupil = String(pupils[0]?.id ?? "");
  return <FormModal
    title={s.multiAction} subtitle={t.payments.formSubject} submitLabel={s.multiSubmit} onClose={onClose}
    initial={{ student: firstPupil, ticks: dueTicks(firstPupil), paid_on: todayISO(), method: "Espèces" }}
    fields={(values) => [
      { key: "student", label: s.multiStudent, type: "select", required: true, full: true, options: pupils.map((student) => ({ value: String(student.id), label: `${student.full_name}${student.level ? ` · ${student.level}` : ""}` })) },
      { key: "ticks", label: s.multiPick, type: "checks", full: true, options: subjectsOf(values.student).map((enrollment) => {
        const next = nextMonth(enrollment.id);
        return { value: String(enrollment.id), label: `${s.monthOf(next.n, courseName(enrollment.course_id))} · ${money(next.amount)}${next.ahead ? ` ${s.nextMonth}` : ""}` };
      }) },
      { key: "paid_on", label: t.payments.fDate, type: "date", required: true, minDate: "2000-01-01", maxDate: todayISO() },
      { key: "method", label: t.payments.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
      // One cheque or transfer for the whole visit: the same proof goes on each subject's payment.
      ...(needsProof(values.method) ? [proofField(t, values.method)] : []),
    ]}
    validate={(values) => ({ ticks: values.ticks ? "" : s.multiNone })}
    onSubmit={async (values, files) => {
      const rows = values.ticks.split(",").filter(Boolean).map(Number)
        .filter((id) => subjectsOf(values.student).some((enrollment) => enrollment.id === id))
        .map((id) => ({ school_id: school.id, enrollment_id: id, amount: nextMonth(id).amount, month_no: nextMonth(id).n, ...(features.payments ? { months_ahead: nextMonth(id).ahead ? 1 : 0 } : {}), paid_on: values.paid_on, method: values.method }));
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      let ids: number[] = [];
      const ok = await save(async () => {
        const result = await withProof(school.id, Number(values.student), files.proof, (proofPath) =>
          supabase.from("payments").insert(proofPath ? rows.map((row) => ({ ...row, proof_path: proofPath })) : rows).select("id"));
        ids = (("data" in result ? result.data : null) ?? []).map((row: { id: number }) => row.id);
        return result;
      }, s.multiSaved(rows.length, money(total)));
      if (ok) onPaid(ids);
      return ok;
    }}
  />;
}

// Create or edit a group.
export function GroupForm({ group, onClose }: { group?: Group; onClose: () => void }) {
  const t = useAppT();
  const g = t.groups;
  const { school, courses, teachers, groups, rooms, save, isSoutien } = useData();
  // With rooms listed (0028), the room is picked among those free on the chosen days and hours.
  // The group's own room stays offered when editing. No rooms yet: free text, as before.
  const roomOptions = (values: Record<string, string>) => [
    { value: "", label: t.rooms.none },
    ...rooms.filter((room) => sameRoom(room.name, group?.room ?? null) || values.start_time >= values.end_time
        || !roomClashes(groups, room.name, values.days.split(",").filter(Boolean), values.start_time, values.end_time, group?.id, datesOf(values)).length)
      .map((room) => ({ value: room.name, label: room.capacity ? `${room.name} · ${t.rooms.fullFor(room.capacity)}` : room.name })),
  ];
  // An empty last day: the course's length for a course paid as a whole, otherwise no end.
  const autoMonths = (values: Record<string, string>) => {
    const course = courses.find((item) => String(item.id) === values.course);
    return course && course.billing === "total" ? courseMonths(course) : null;
  };
  function datesOf(values: Record<string, string>) {
    const months = autoMonths(values);
    const end = values.ends_on || (values.starts_on && months ? addMonths(values.starts_on, months) : "");
    return { starts_on: values.starts_on || null, ends_on: end || null };
  }
  // Another open group on one of the same days, over the same weeks, whose hours cross these ones.
  const clash = (values: Record<string, string>, same: (other: Group) => boolean) => groups.find((other) =>
    other.id !== group?.id && other.status !== "Annulé" && other.start_time && other.end_time && same(other) && datesCross(other, datesOf(values))
    && other.days.some((day) => values.days.split(",").includes(day))
    && formatTime(other.start_time) < values.end_time && values.start_time < formatTime(other.end_time));
  return <FormModal
    title={group ? g.formEdit : g.formNew} subtitle={g.formSubject} submitLabel={group ? t.common.save : g.submitNew} onClose={onClose}
    initial={{
      name: group?.name ?? "", course: String(group?.course_id ?? courses[0]?.id ?? ""), teacher: String(group?.teacher_id ?? ""), room: group?.room ?? "",
      days: (group?.days ?? []).join(","), start_time: formatTime(group?.start_time ?? "09:00"), end_time: formatTime(group?.end_time ?? "11:00"),
      capacity: String(group?.capacity ?? 15), status: group?.status === "Annulé" ? "Annulé" : "Ouvert", level: group?.level ?? "",
      starts_on: group ? group.starts_on ?? "" : todayISO(), ends_on: group?.ends_on ?? "",
    }}
    fields={(values) => [
      { key: "name", label: g.fName, required: true, full: true, placeholder: g.fNamePlaceholder },
      { key: "course", label: t.common.course, type: "select", options: [{ value: "", label: "—" }, ...courses.map((course) => ({ value: String(course.id), label: course.name }))] },
      { key: "teacher", label: t.common.teacher, type: "select", options: [{ value: "", label: t.students.toAssign }, ...teachers.map((teacher) => ({ value: String(teacher.id), label: teacher.full_name }))] },
      ...(isSoutien ? [{ key: "level", label: t.so.fLevel, type: "select" as const, options: levelOptions(t.so.noLevel) }] : []),
      { key: "days", label: g.fDays, type: "days", full: true },
      // A time at night is most often a typo (02:04 for 14:04): said, not refused.
      { key: "start_time", label: g.fStart, type: "time", required: true, hint: oddTime(values.start_time) ? g.timeOdd : undefined },
      { key: "end_time", label: g.fEnd, type: "time", required: true, hint: oddTime(values.end_time) ? g.timeOdd : undefined },
      { key: "starts_on", label: g.fStartsOn, type: "date", required: true, ...DATE_RANGE },
      { key: "ends_on", label: g.fEndsOn, type: "date", ...DATE_RANGE, hint: autoMonths(values) ? g.fEndsAuto(autoMonths(values)!) : g.fEndsOpen },
      rooms.length
        ? { key: "room", label: t.rooms.pickFree, type: "select" as const, options: roomOptions(values) }
        : { key: "room", label: g.fRoom, placeholder: g.fRoomPlaceholder },
      { key: "capacity", label: g.fCapacity, type: "number", required: true, min: 1 },
      { key: "status", label: t.common.status, type: "select", options: ["Ouvert", "Annulé"].map((value) => ({ value, label: labelOf(t.v.status, value) })) },
    ]}
    validate={(values) => {
      const open = values.status !== "Annulé" && values.start_time < values.end_time;
      const room = values.room.trim().toLowerCase();
      const roomClash = open && room ? clash(values, (other) => (other.room ?? "").trim().toLowerCase() === room) : undefined;
      const teacherClash = open && values.teacher ? clash(values, (other) => String(other.teacher_id) === values.teacher) : undefined;
      return {
        days: values.days ? "" : g.errDays,
        end_time: values.end_time && values.start_time && values.end_time <= values.start_time ? g.errEnd : "",
        ends_on: values.ends_on && values.starts_on && values.ends_on < values.starts_on ? g.errEndsOn : "",
        room: roomClash ? t.so.conflictRoom(values.room.trim(), roomClash.name) : "",
        teacher: teacherClash ? t.so.conflictTeacher(teacherClash.name) : "",
      };
    }}
    onSubmit={(values) => {
      const row = {
        name: values.name.trim(), course_id: values.course ? Number(values.course) : null, teacher_id: values.teacher ? Number(values.teacher) : null,
        room: text(values.room), days: DAYS.filter((day) => values.days.split(",").includes(day)), start_time: values.start_time, end_time: values.end_time,
        capacity: Number(values.capacity), status: values.status, ...datesOf(values),
        ...(isSoutien ? { level: values.level || null } : {}),
      };
      return save(
        () => group ? supabase.from("groups").update(row).eq("id", group.id) : supabase.from("groups").insert({ ...row, school_id: school.id, color: PALETTE[groups.length % PALETTE.length] }),
        group ? g.savedEdit : g.savedNew(row.name),
      );
    }}
  />;
}

// Add or replace a payment's proof later (0041): a new file and the reason, both required. The
// history below lists every earlier change, with a link to each replaced file (they are kept).
type ProofChange = { id: number; old_path: string | null; reason: string; changed_by_name: string | null; changed_at: string };
export function ProofDialog({ payment, studentId, onClose }: { payment: Payment; studentId: number; onClose: () => void }) {
  const t = useAppT();
  const p = t.payments;
  const { school, save, notify } = useData();
  const [history, setHistory] = useState<ProofChange[]>([]);
  useEffect(() => {
    void supabase.from("payment_proof_changes").select("id, old_path, reason, changed_by_name, changed_at").eq("payment_id", payment.id).order("changed_at", { ascending: false })
      .then(({ data }) => setHistory((data as ProofChange[] | null) ?? []));
  }, [payment.id]);
  const open = async (path: string) => { if (!(await openFile(path))) notify(t.student.docMissing); };
  return <FormModal title={payment.proof_path ? p.changeProof : p.addProof} subtitle={p.proofTitle} submitLabel={t.common.save} onClose={onClose}
    initial={{ proof: "", reason: "" }}
    fields={[
      { key: "proof", label: p.fNewProof, type: "file", required: true, full: true },
      { key: "reason", label: p.fReason, type: "textarea", required: true, full: true, placeholder: p.reasonPlaceholder, hint: p.reasonHint },
    ]}
    validate={(values) => ({ reason: values.reason.trim() && values.reason.trim().length < 5 ? p.reasonShort : "" })}
    onSubmit={(values, files) => save(() => withProof(school.id, studentId, files.proof, (proofPath) =>
      supabase.rpc("change_payment_proof", { p_payment_id: payment.id, p_proof_path: proofPath, p_reason: values.reason.trim() })), p.proofChanged)}>
    <div className="drawer-section proof-history">
      <h4>{p.proofHistory}</h4>
      {payment.proof_path && <p><Button small variant="outline" icon="file" onClick={() => open(payment.proof_path!)}>{p.viewProof}</Button></p>}
      {history.length ? history.map((change) => <div className="note-row" key={change.id}>
        <span>{p.historyEntry(change.changed_by_name ?? p.someone, formatDate(change.changed_at, "long"))}</span>
        <p>{change.reason}</p>
        {change.old_path && <Button small variant="outline" icon="file" onClick={() => open(change.old_path!)}>{p.oldProof}</Button>}
      </div>) : <p className="section-caption">{p.proofNoHistory}</p>}
    </div>
  </FormModal>;
}

// Edit an enrolment: date, notes and the discount, which sets the price from the course price. Nobody
// types a price. The group is changed from the Groups page, which also moves the student's seat.
export function EnrollmentEditForm({ enrollment, onClose }: { enrollment: Enrollment; onClose: () => void }) {
  const t = useAppT();
  const e = t.enrollForm;
  const f = t.student;
  const { balanceOf, money, save, discounts, courses, isDirector, features, ask, notify, blocked } = useData();
  const monthly = enrollment.monthly_fee != null;
  const { paid, monthsDue } = balanceOf(enrollment.id);
  const coursePrice = courses.find((course) => course.id === enrollment.course_id)?.price ?? 0;
  const current = monthly ? enrollment.monthly_fee! : enrollment.total;
  // The active discounts, plus the one this enrolment already has even if it is hidden now.
  const choices = discounts.filter((discount) => discount.active || discount.id === enrollment.discount_id);
  // Keeping the discount keeps the price; another one sets it from the course price.
  const priceOf = (values: Record<string, string>) => customPrice(values, isDirector) ?? (values.discount === String(enrollment.discount_id ?? "")
    ? current : discountedPrice(coursePrice, choices.find((discount) => String(discount.id) === values.discount)));
  return <FormModal
    title={f.enrollEdit} subtitle={e.subject} submitLabel={t.common.save} onClose={onClose}
    initial={{ enrolled_on: enrollment.enrolled_on, discount: String(enrollment.discount_id ?? ""), custom_price: "", from: todayISO(), notes: enrollment.notes ?? "" }}
    fields={(values) => [
      { key: "enrolled_on", label: e.date, type: "date", required: true, ...DATE_RANGE },
      { key: "discount", label: e.discount, type: "select", hint: e.priceIs(money(priceOf(values))), options: [{ value: "", label: e.noDiscount }, ...choices.map((discount) => ({ value: String(discount.id), label: `${discount.name} · ${offLabel(discount, money)}` }))] },
      ...(isDirector ? [customPriceField(e)] : []),
      // From which day the new price holds: only once the database records each month (features.months).
      ...(monthly && features.months && priceOf(values) !== current ? [{ key: "from", label: t.track.from, type: "date" as const, required: true, ...DATE_RANGE, minDate: isDirector ? DATE_RANGE.minDate : todayISO(), hint: t.track.fromHint }] : []),
      { key: "notes", label: e.notes, type: "textarea", full: true, placeholder: e.notesPlaceholder },
    ]}
    // A fixed price below what is already paid would show a negative balance.
    validate={(values) => ({ discount: !monthly && priceOf(values) < paid ? f.enrollBelowPaid(money(paid)) : "" })}
    onSubmit={async (values) => {
      const price = priceOf(values);
      const discount_id = values.discount && customPrice(values, isDirector) === null ? Number(values.discount) : null;
      const rest = { enrolled_on: values.enrolled_on, notes: text(values.notes) };
      const update = (row: object) => supabase.from("enrollments").update(row).eq("id", enrollment.id);
      if (!monthly || price === current) return save(() => update({ ...rest, discount_id, ...(monthly ? { monthly_fee: price } : { total: price }) }), f.enrollEdited);
      // A new monthly price: say what the student will owe before changing anything.
      if (blocked()) return false;
      const change = { p_enrollment_id: enrollment.id, p_fee: price, p_discount_id: discount_id, p_from: values.from };
      let owed = price * (monthsDue ?? 1);
      if (features.months) {
        const { data, error } = await supabase.rpc("change_enrollment_fee", { ...change, p_dry: true });
        if (error) { notify(friendlyError(error, t.errors), true); return false; }
        owed = (data as { new_owed: number }).new_owed;
      }
      const effect = t.track.priceEffect(money(Math.max(0, enrollment.total - paid)), money(Math.max(0, owed - paid)));
      if (!(await ask({ title: t.track.priceTitle, text: features.months ? effect : `${effect} ${t.track.pricePast}`, confirmLabel: t.track.changeAnyway, icon: "warning" }))) return false;
      if (!features.months) return save(() => update({ ...rest, discount_id, monthly_fee: price }), f.enrollEdited);
      return save(async () => {
        const changed = await supabase.rpc("change_enrollment_fee", { ...change, p_dry: false });
        return changed.error ? changed : update(rest);
      }, f.enrollEdited);
    }}
  />;
}

// Edit a payment: amount, date and method. Only the director can (the database refuses the secretary).
export function PaymentEditForm({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const t = useAppT();
  const p = t.payments;
  const { school, enrollments, balanceOf, money, save, features } = useData();
  const enrollment = enrollments.find((item) => item.id === payment.enrollment_id);
  // The same maximum as a new payment, with this one left out: what is owed, plus the months ahead.
  const fee = enrollment?.monthly_fee ?? null;
  const maxFor = (ahead: number) => paymentCap({ owed: enrollment?.total ?? 0, paid: balanceOf(payment.enrollment_id).paid - payment.amount, fee, ahead, running: isRunning(enrollment) });
  const canAhead = Boolean(fee) && isRunning(enrollment);
  let already = 0; // months ahead this payment holds today
  while (canAhead && already < 60 && maxFor(already) < payment.amount) already++;
  const most = features.payments ? 60 : Math.max(1, already); // until then the database allows one month ahead on an edit
  // Paid too much in the past: the amount may stay or go down, never up.
  const max = (values: Record<string, string>) => Math.max(maxFor(Number(values.ahead) || 0), canAhead ? 0 : payment.amount);
  return <FormModal
    title={p.editTitle} subtitle={p.formSubject} submitLabel={t.common.save} onClose={onClose}
    initial={{ ahead: already ? String(already) : "", amount: String(payment.amount), paid_on: payment.paid_on, method: payment.method }}
    fields={(values) => [
      ...(canAhead ? [{ key: "ahead", label: t.track.ahead, type: "number" as const, min: 0, max: most, placeholder: "0", hint: features.payments ? t.track.aheadHint : t.track.aheadSoon }] : []),
      { key: "amount", label: p.fAmount(school.currency), type: "number", required: true, min: 1, hint: t.track.atMost(money(max(values))) },
      { key: "paid_on", label: p.fDate, type: "date", required: true, minDate: "2000-01-01", maxDate: todayISO() },
      { key: "method", label: p.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
      reasonField(p),
    ]}
    validate={(values) => ({
      reason: reasonError(values.reason, p),
      amount: Number(values.amount) > max(values) ? (canAhead ? t.track.tooMuch : t.track.atMost)(money(max(values))) : "",
      // A transfer or a cheque needs its proof first (0040): "Add a proof" on the payment.
      method: needsProof(values.method) && !payment.proof_path ? p.correctProofFirst : "",
    })}
    onSubmit={(values) => save(() => supabase.from("payments").update({ amount: Number(values.amount), paid_on: values.paid_on, method: values.method, change_reason: values.reason.trim(), ...(features.payments ? { months_ahead: canAhead ? Number(values.ahead) || 0 : 0 } : {}) }).eq("id", payment.id), p.edited)}
  />;
}

// Other running or finished enrolments of the same student that owe at least this payment.
export function useMoveTargets(payment: Payment | undefined) {
  const { enrollments, balanceOf } = useData();
  const from = enrollments.find((item) => item.id === payment?.enrollment_id);
  return !payment || !from ? [] : enrollments.filter((item) => item.student_id === from.student_id && item.id !== from.id && item.status !== "Abandonné" && balanceOf(item.id).balance >= payment.amount);
}

// A payment recorded on the wrong course (director): moved to another enrolment of the same student.
// The history keeps no old enrolment, so the reason starts with where the payment came from.
export function PaymentMoveForm({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const t = useAppT();
  const p = t.payments;
  const m = t.track;
  const { enrollments, courses, balanceOf, money, save, features } = useData();
  const targets = useMoveTargets(payment);
  const nameOf = (id: number) => courses.find((course) => course.id === enrollments.find((item) => item.id === id)?.course_id)?.name ?? "?";
  const from = enrollments.find((item) => item.id === payment.enrollment_id);
  const leftBehind = Math.max(0, (from?.total ?? 0) - (balanceOf(payment.enrollment_id).paid - payment.amount));
  return <FormModal
    title={m.moveTitle(money(payment.amount))} subtitle={p.formSubject} submitLabel={m.move} onClose={onClose}
    initial={{ enrollment: String(targets[0]?.id ?? ""), reason: "" }}
    fields={[
      { key: "enrollment", label: m.moveTo, type: "select", required: true, full: true, hint: m.moveHint(nameOf(payment.enrollment_id), money(leftBehind)),
        options: targets.map((item) => ({ value: String(item.id), label: `${nameOf(item.id)} · ${t.student.left} ${money(balanceOf(item.id).balance)}` })) },
      reasonField(p),
    ]}
    validate={(values) => ({ reason: reasonError(values.reason, p) })}
    onSubmit={(values) => {
      const target = targets.find((item) => item.id === Number(values.enrollment))!;
      const { paid, monthsPaid } = balanceOf(target.id);
      const fee = target.monthly_fee;
      const settled = fee && monthsPaid !== null ? monthsPaid * fee + (paid % fee) : paid;
      return save(() => supabase.from("payments").update({
        enrollment_id: target.id, month_no: fee ? monthsCovered(settled, payment.amount, fee)[0] : null,
        change_reason: `${m.moveNote(nameOf(payment.enrollment_id))}${values.reason.trim()}`.slice(0, 300), ...(features.payments ? { months_ahead: 0 } : {}),
      }).eq("id", payment.id), m.moved);
    }}
  />;
}

// Delete a payment (director): it stays in the history, marked Deleted, with the reason (0053).
export function PaymentDeleteForm({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const p = useAppT().payments;
  const { money, save } = useData();
  return <FormModal
    title={p.deleteTitle(money(payment.amount))} subtitle={p.deleteText} submitLabel={p.deletePayment} onClose={onClose}
    initial={{ reason: "" }}
    fields={[reasonField(p)]}
    validate={(values) => ({ reason: reasonError(values.reason, p) })}
    onSubmit={(values) => save(() => supabase.from("payments").update({ status: "deleted", change_reason: values.reason.trim() }).eq("id", payment.id), p.deleted)}
  />;
}

// Give money back (director): its own line, linked to the payment, which does not change. Offered only
// once the database has refunds (features.payments).
export function RefundForm({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const t = useAppT();
  const p = t.payments;
  const m = t.track;
  const { school, paymentLog, money, save } = useData();
  const left = payment.amount - refundedOf(payment, paymentLog);
  return <FormModal
    title={m.refundTitle(money(payment.amount))} subtitle={p.formSubject} submitLabel={m.refund} onClose={onClose}
    initial={{ amount: String(left), method: payment.method, reason: "" }}
    fields={[
      { key: "amount", label: m.refundAmount(school.currency), type: "number", required: true, min: 1, hint: `${m.refundMax(money(left))} ${m.refundText}` },
      { key: "method", label: p.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
      reasonField(p),
    ]}
    validate={(values) => ({ reason: reasonError(values.reason, p), amount: Number(values.amount) > left ? m.refundMax(money(left)) : "" })}
    onSubmit={(values) => save(() => supabase.rpc("refund_payment", { p_payment_id: payment.id, p_amount: Number(values.amount), p_reason: values.reason.trim(), p_method: values.method }), m.refundSaved(money(Number(values.amount))))}
  />;
}
// What was already given back on a payment.
export const refundedOf = (payment: Payment, log: Payment[]) => log.reduce((sum, item) => (item.refund_of === payment.id && item.status !== "deleted" ? sum - item.amount : sum), 0);

// The director's own price (0053): empty means the course price with the discount picked.
const customPrice = (values: Record<string, string>, isDirector: boolean) => isDirector && (values.custom_price ?? "").trim() !== "" ? Math.max(0, Math.round(Number(values.custom_price))) : null;
const customPriceField = (e: AppCopy["enrollForm"]): FieldDef => ({ key: "custom_price", label: e.customPrice, type: "number", min: 0, placeholder: e.customPricePlaceholder });

// Every payment edit or deletion carries a reason, kept in its history (0053).
const reasonField = (p: AppCopy["payments"]): FieldDef => ({ key: "reason", label: p.changeReason, type: "textarea", required: true, full: true, placeholder: p.changeReasonPlaceholder, hint: p.changeReasonHint });
const reasonError = (reason: string | undefined, p: AppCopy["payments"]) => (reason ?? "").trim().length < 5 ? p.changeReasonShort : "";
