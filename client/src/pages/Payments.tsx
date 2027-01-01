import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { label as labelOf, useAppT, type AppCopy } from "../appCopy";
import { useData } from "../data";
import { Drawer, useShowMore } from "../appUI";
import { courseMonths, monthNumber, monthStatus, monthlyFee, monthsCovered, teacherPay, totalPay } from "../lib/finance";
import type { Enrollment, Payment, Teacher } from "../lib/queries";
import { TeacherPaymentForm, earnedBy, paidTo, usePayData } from "./TeacherRecord";
import { matches } from "../lib/search";
import { decimal, Badge, Button, COLORS, EmptyState, Icon, MetricCard, PageHeader, Panel, RecordCard, RecordList, downloadCSV, formatDate, formatDateTime, todayISO } from "../ui";
import { payRate } from "./Catalog";
import { METHODS, MultiPaymentForm, PaymentDeleteForm, PaymentEditForm, PaymentForm, PaymentMoveForm, ProofDialog, RefundForm, refundedOf, useMoveTargets } from "./forms";
import { openFile } from "../lib/files";
import { loadMarks, useSessionCount, useSessionText } from "./Sessions";

export const receiptNumber = (payment: Payment) => `R-${payment.paid_on.slice(0, 4)}-${String(payment.id).padStart(6, "0")}`;

// Which payments to print. Setting ids puts <Receipt> on the page, prints it, then takes it away.
// Shared by the payments page and the student profile.
export function usePrintReceipt() {
  const { paymentLog, allEnrollments: enrollments } = useData();
  const [receipt, show] = useState<number[] | null>(null);
  // The receipt shows the sessions left: the student's marks are read first, two seconds at most.
  const setReceipt = (ids: number[] | null) => {
    if (!ids) return show(null);
    const students = ids.map((id) => paymentLog.find((item) => item.id === id)?.enrollment_id).map((id) => enrollments.find((item) => item.id === id)).filter((item) => item?.monthly_fee).map((item) => item!.student_id);
    if (!students.length) return show(ids);
    void Promise.race([loadMarks(students).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]).then(() => show(ids));
  };
  useEffect(() => {
    if (!receipt) return;
    const done = () => show(null);
    window.addEventListener("afterprint", done, { once: true });
    window.print();
    return () => window.removeEventListener("afterprint", done);
  }, [receipt]);
  return [receipt, setReceipt] as const;
}

export function Payments({ openStudent }: { openStudent: (id: number) => void }) {
  const t = useAppT();
  const p = t.payments;
  const { payments, paymentLog, enrollments, allEnrollments, studentById, courses, teachers, teacherPayments, balanceOf, money, isDirector, isSoutien, notify, canEdit, features } = useData();
  const payData = usePayData();
  const [payMonth, setPayMonth] = useState(todayISO().slice(0, 7));
  const [payingTeacher, setPayingTeacher] = useState<Teacher | null>(null);
  const [proofFor, setProofFor] = useState<{ payment: Payment; studentId: number } | null>(null);
  const recorder = (payment: Payment) => payment.recorded_by_name ? p.receipt.who(payment.recorded_by_name, payment.recorded_by_role ? t.roles[payment.recorded_by_role] : "—") : null;
  // An école de soutien opens on this month's fees: that is the question at the desk.
  const [tab, setTab] = useState<"history" | "unpaid" | "monthly" | "teachers">(isSoutien ? "monthly" : "history");
  const [recording, setRecording] = useState<{ enrollmentId?: number } | null>(null);
  const [editing, setEditing] = useState<Payment | null>(null);
  const [removing, setRemoving] = useState<Payment | null>(null);
  const [receipt, setReceipt] = usePrintReceipt(); // payment ids printed on one sheet
  const [seen, setSeen] = useState<number | null>(null); // the payment whose receipt is open
  const [multi, setMulti] = useState(false);
  const [method, setMethod] = useState("Tous");
  const [sort, setSort] = useState<"balance" | "last">("balance");
  const [query, setQuery] = useState("");
  const month = todayISO().slice(0, 7);


  const enrollmentById = new Map(allEnrollments.map((enrollment) => [enrollment.id, enrollment]));
  const courseName = (id?: number) => courses.find((course) => course.id === id)?.name ?? "—";
  // The history shows every payment, deleted ones included, each with its status.
  const rows = [...paymentLog].reverse().map((payment) => {
    const enrollment = enrollmentById.get(payment.enrollment_id);
    return { payment, enrollment, student: enrollment ? studentById.get(enrollment.student_id) : undefined };
  });
  const filtered = rows.filter(({ payment, student }) => (method === "Tous" || payment.method === method) && matches(query, student?.full_name));

  const lastPaid = new Map<number, string>(); // payments are loaded oldest first
  for (const payment of payments) if (payment.status !== "refund") lastPaid.set(payment.enrollment_id, payment.paid_on);
  const owing = enrollments.filter((enrollment) => enrollment.status !== "Abandonné" && balanceOf(enrollment.id).balance > 0);
  const unpaid = owing
    .map((enrollment) => ({ enrollment, student: studentById.get(enrollment.student_id), ...balanceOf(enrollment.id), last: lastPaid.get(enrollment.id) }))
    .filter((row) => matches(query, row.student?.full_name))
    .sort((a, b) => sort === "balance" ? b.balance - a.balance : (a.last ?? a.enrollment.enrolled_on).localeCompare(b.last ?? b.enrollment.enrolled_on));
  const outstanding = owing.reduce((sum, enrollment) => sum + balanceOf(enrollment.id).balance, 0);
  const thisMonth = payments.filter((payment) => payment.paid_on.startsWith(month)).reduce((sum, payment) => sum + payment.amount, 0);
  const total = payments.reduce((sum, payment) => sum + payment.amount, 0);

  // Running enrollments split into monthly fees: what should be in by now, against what was paid.
  const monthly = enrollments
    .filter((enrollment) => enrollment.status === "Inscrit" || enrollment.status === "En cours")
    .map((enrollment) => {
      const course = courses.find((item) => item.id === enrollment.course_id);
      const fee = monthlyFee(enrollment, course);
      const { paid, monthsDue } = balanceOf(enrollment.id);
      // Monthly (soutien): open-ended, the current month is the last one started; total is what is owed so far.
      const months = monthsDue ?? courseMonths(course);
      const current = monthsDue ?? monthNumber(enrollment, month);
      const due = monthsDue !== null || current >= months ? enrollment.total : Math.min(enrollment.total, fee * current); // last month absorbs the rounding
      const state = monthStatus(fee, paid, Math.max(1, Math.min(current, months)));
      return { enrollment, student: studentById.get(enrollment.student_id), fee, months, current, due, paid, behind: Math.max(0, due - paid), monthly: monthsDue !== null, state };
    })
    .filter((row) => matches(query, row.student?.full_name))
    .sort((a, b) => b.behind - a.behind);
  // Pay needs the hourly rates, which only the director can read.
  const pay = isDirector ? teacherPay(month, payData) : new Map() as ReturnType<typeof teacherPay>;
  // The month looked at in the teachers' tab (December is often paid in January): earned, paid, left.
  const shownPay = !isDirector || payMonth === month ? pay : teacherPay(payMonth, payData);
  const payRows = !isDirector ? [] : teachers.map((teacher) => {
    const [row, amount, paid] = [shownPay.get(teacher.id), earnedBy(teacher, shownPay), paidTo(teacherPayments, teacher.id, payMonth)];
    return { teacher, groups: row?.groups ?? [], mode: row?.mode ?? teacher.pay_mode ?? "hour" as const, hours: row?.hours ?? 0, students: row?.students ?? 0, held: row?.held ?? 0, planned: row?.planned ?? 0, amount, paid, left: amount - paid };
  }).filter((row) => row.groups.length || row.amount || row.paid).sort((a, b) => b.left - a.left);
  const payTotal = totalPay(pay);

  const exportReport = () => tab === "history"
    ? downloadCSV(`paiements-${todayISO()}.csv`, [
      p.csvHistory,
      ...filtered.map(({ payment, enrollment, student }) => [receiptNumber(payment), payment.paid_on, student?.full_name ?? "", courseName(enrollment?.course_id), payment.amount, labelOf(t.v.method, payment.method), formatDateTime(payment.created_at), recorder(payment) ?? "", paymentStatusLabel(payment, t)]),
    ])
    : tab === "unpaid" ? downloadCSV(`impayes-${todayISO()}.csv`, [
      p.csvUnpaid,
      ...unpaid.map((row) => [row.student?.full_name ?? "", row.student?.phone ?? "", courseName(row.enrollment.course_id), row.enrollment.total, row.paid, row.balance, row.last ?? p.noneYet]),
    ])
    : tab === "monthly" ? downloadCSV(`mensualites-${month}.csv`, [
      p.csvMonthly,
      ...monthly.map((row) => [row.student?.full_name ?? "", courseName(row.enrollment.course_id), row.fee, p.monthOf(row.current, row.months), row.due, row.paid, row.behind]),
    ])
    : downloadCSV(`paie-formateurs-${payMonth}.csv`, [
      [...p.csvTeachers, t.teachers.paid, t.teachers.left],
      ...payRows.map((row) => [row.teacher.full_name, row.groups.map((group) => group.name).join(", "), t.teachers.payModes[row.mode], decimal(row.hours), row.students, payRate(row.teacher, money, t), row.amount, row.paid, row.left]),
    ]);

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  // Each tab's list shows 15 rows at a time.
  const moreHistory = useShowMore(filtered);
  const moreMonthly = useShowMore(monthly);
  const morePay = useShowMore(payRows);
  const moreUnpaid = useShowMore(unpaid);
  const sessionsOf = useSessionCount(tab === "monthly" ? moreMonthly.visible.map((row) => row.enrollment) : tab === "unpaid" ? moreUnpaid.visible.map((row) => row.enrollment) : []);
  const sessionText = useSessionText();
  const sessionLine = (enrollment: Enrollment) => { const count = sessionsOf(enrollment); return count && `${t.track.sessions} : ${sessionText(count)}`; };

  return <>
    <PageHeader eyebrow={p.eyebrow} title={p.title} description={p.description} actionLabel={p.action} onAction={() => setRecording({})}
      extra={<>
        <Button variant="outline" icon="download" onClick={exportReport}>{t.common.export}</Button>
        {isSoutien && <Button variant="soft" icon="wallet" onClick={() => setMulti(true)}>{t.so.multiAction}</Button>}
      </>} />
    <div className={`metrics-grid finance-metrics ${isDirector ? "five" : ""}`}>
      <MetricCard label={p.collected} value={money(thisMonth)} note={p.collectedNote(money(total))} icon="wallet" accent={COLORS.teal} highlight />
      {isDirector && <MetricCard label={p.teacherPay} value={money(payTotal)} note={p.teacherPayNote(pay.size)} icon="teacher" accent="#6A63B8" />}
      {isDirector && <MetricCard label={p.profit} value={money(thisMonth - payTotal)} note={p.profitNote} icon="spark" accent={thisMonth - payTotal < 0 ? COLORS.red : COLORS.green} />}
      <MetricCard label={p.outstanding} value={money(outstanding)} note={p.outstandingNote(owing.length)} icon="clock" accent={COLORS.yellow} />
      <MetricCard label={p.nothingPaid} value={String(owing.filter((enrollment) => balanceOf(enrollment.id).paid === 0).length)} note={p.nothingPaidNote} icon="warning" accent={COLORS.red} />
    </div>
    <Panel className="table-panel">
      <div className="toolbar">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "history"} className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}>{p.tabHistory} <span className="count-chip">{filtered.length}</span></button>
          <button role="tab" aria-selected={tab === "unpaid"} className={tab === "unpaid" ? "active" : ""} onClick={() => setTab("unpaid")}>{p.tabUnpaid} <span className="count-chip">{owing.length}</span></button>
          <button role="tab" aria-selected={tab === "monthly"} className={tab === "monthly" ? "active" : ""} onClick={() => setTab("monthly")}>{isSoutien ? t.so.tabThisMonth : p.tabMonthly} <span className="count-chip">{monthly.filter((row) => row.behind > 0).length}</span></button>
          {isDirector && <button role="tab" aria-selected={tab === "teachers"} className={tab === "teachers" ? "active" : ""} onClick={() => setTab("teachers")}>{p.tabTeachers} <span className="count-chip">{payRows.length}</span></button>}
        </div>
        <div className="toolbar-right">
          <div className="search-box compact"><Icon name="search" size={16} /><input aria-label={t.common.searchLabel} placeholder={`${t.common.student}…`} value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          {tab === "history"
            ? <select className="select" aria-label={p.methodLabel} value={method} onChange={(event) => setMethod(event.target.value)}><option value="Tous">{t.common.all}</option>{METHODS.map((item) => <option key={item} value={item}>{labelOf(t.v.method, item)}</option>)}</select>
            : tab === "teachers" ? <input className="field" type="month" aria-label={t.teachers.payMonth} value={payMonth} max={month} onChange={(event) => event.target.value && setPayMonth(event.target.value)} />
            : tab === "unpaid" && <select className="select" aria-label={p.sortLabel} value={sort} onChange={(event) => setSort(event.target.value as "balance" | "last")}><option value="balance">{p.sortBalance}</option><option value="last">{p.sortLast}</option></select>}
        </div>
      </div>

      {tab === "history" ? <>
        <p className="muted-copy table-note">{p.shownTotal(money(filtered.reduce((sum, row) => sum + (row.payment.status === "deleted" ? 0 : row.payment.amount), 0)))}</p>
        <RecordList label={p.tabHistory}>{moreHistory.visible.map(({ payment, enrollment, student }) => <RecordCard key={payment.id} title={student?.full_name ?? "—"}
          onOpen={() => setSeen(payment.id)} openLabel={p.seeReceipt}
          lines={[monthsLine(payment, paymentLog, enrollment, courseName(enrollment?.course_id), t), `${formatDate(payment.paid_on)} · ${receiptNumber(payment)}`, p.recordedLine(formatDateTime(payment.created_at), recorder(payment)), ...(payment.status === "ok" ? [] : [paymentChangeNote(payment, t, money)]), refundedOf(payment, paymentLog) > 0 && t.track.refunded(money(refundedOf(payment, paymentLog)))]}
          status={<><PaymentStatusBadge payment={payment} /><Badge>{labelOf(t.v.method, payment.method)}</Badge></>}
          extra={<strong className={payment.status === "deleted" ? "money-deleted" : "money-ok"}>{money(payment.amount)}</strong>}
          actions={payment.status === "deleted" ? undefined : <>
            <Button variant="outline" icon="print" onClick={() => setReceipt([payment.id])}>{p.printReceipt}</Button>
            {payment.proof_path && <Button variant="outline" icon="file" onClick={async () => { if (!(await openFile(payment.proof_path!))) notify(t.student.docMissing, true); }}>{p.viewProof}</Button>}
            {canEdit && enrollment && payment.status !== "refund" && <Button variant="outline" icon="upload" onClick={() => setProofFor({ payment, studentId: enrollment.student_id })}>{payment.proof_path ? p.changeProof : p.addProof}</Button>}
            {isDirector && payment.status !== "refund" && <Button variant="outline" icon="edit" onClick={() => setEditing(payment)}>{p.editPayment}</Button>}
            {isDirector && <Button variant="danger" icon="trash" onClick={() => refundedOf(payment, paymentLog) > 0 ? notify(t.track.deleteBlocked, true) : setRemoving(payment)}>{p.deletePayment}</Button>}
          </>} />)}</RecordList>
        {moreHistory.button}
        {!filtered.length && <p className="table-empty">{p.emptyHistory}</p>}
      </> : tab === "monthly" ? monthly.length ? <>
        <p className="muted-copy table-note">{isSoutien ? t.so.sessionsHint : p.monthlyNote}</p>
        <RecordList label={isSoutien ? t.so.tabThisMonth : p.tabMonthly}>{moreMonthly.visible.map((row) => <RecordCard key={row.enrollment.id} title={row.student?.full_name ?? "—"}
          onOpen={row.student && !row.student.deleted_at ? () => openStudent(row.student!.id) : undefined} openLabel={t.simple.open}
          lines={[`${courseName(row.enrollment.course_id)} · ${p.colMonthly} : ${money(row.fee)}`,
            row.monthly ? <>{t.so.month(row.current)} <Badge tone={row.state === "paid" ? "paid" : row.state === "partly" ? "warning" : "danger"}>{row.state === "paid" ? t.so.paidOk : row.state === "partly" ? t.so.partly : t.so.notPaid}</Badge></> : p.monthOf(row.current, row.months),
            `${p.colDue} : ${money(row.due)} · ${t.common.paid} : ${money(row.paid)}`, sessionLine(row.enrollment)]}
          extra={row.behind ? <span className="record-amount"><small>{p.colBehind}</small><strong className="money-due">{money(row.behind)}</strong></span> : <Badge tone="paid">{p.upToDate}</Badge>}
          actions={row.behind > 0 ? <Button variant="outline" icon="wallet" onClick={() => setRecording({ enrollmentId: row.enrollment.id })}>{p.collect}</Button> : undefined} />)}</RecordList>
        {moreMonthly.button}
      </> : <EmptyState title={query.trim() ? p.emptySearch : p.emptyMonthly} text={query.trim() ? "" : p.emptyMonthlyText} />
      : tab === "teachers" ? payRows.length ? <>
        <RecordList label={p.tabTeachers}>{morePay.visible.map((row) => <RecordCard key={row.teacher.id} title={row.teacher.full_name}
          lines={[`${labelOf(t.v.contract, row.teacher.contract)} · ${t.teachers.payModes[row.mode]}`, row.groups.map((group) => group.name).join(", "),
            row.mode === "student" ? `${t.common.students(row.students)} · ${t.groups.monthSessions} ${t.groups.sessionsOf(row.held, row.planned)}` : <>{decimal(row.hours)} h · {payRate(row.teacher, money, t)}</>]}
          extra={features.sessions ? <span className="record-amount"><small>{row.left < 0 ? t.teachers.advance : t.teachers.left}</small><strong className={row.left > 0 ? "money-due" : "money-ok"}>{money(Math.abs(row.left))}</strong><small>{p.colPay} : {money(row.amount)}</small><small>{t.teachers.paid} : {money(row.paid)}</small></span>
            : <span className="record-amount"><small>{p.colPay}</small><strong>{money(row.amount)}</strong></span>}
          actions={features.sessions ? <Button variant="outline" icon="wallet" onClick={() => setPayingTeacher(row.teacher)}>{t.teachers.payAction}</Button> : undefined} />)}</RecordList>
        {morePay.button}
        <p className="muted-copy table-note">{p.payHint}</p>
      </> : <EmptyState title={p.emptyTeachers} text={p.emptyTeachersText} />
      : unpaid.length ? <><RecordList label={p.tabUnpaid}>{moreUnpaid.visible.map((row) => <RecordCard key={row.enrollment.id} title={row.student?.full_name ?? "—"}
        onOpen={row.student && !row.student.deleted_at ? () => openStudent(row.student!.id) : undefined} openLabel={t.simple.open}
        lines={[`${courseName(row.enrollment.course_id)} · ${row.student?.phone ?? ""}`, `${t.common.total} : ${money(row.enrollment.total)} · ${t.common.paid} : ${money(row.paid)}`,
          <>{p.colLast} : {row.last ? formatDate(row.last) : <Badge tone="danger">{p.noneYet}</Badge>}</>, sessionLine(row.enrollment)]}
        extra={<span className="record-amount"><small>{t.common.left}</small><strong className="money-due">{money(row.balance)}</strong></span>}
        actions={<Button variant="outline" icon="wallet" onClick={() => setRecording({ enrollmentId: row.enrollment.id })}>{p.collect}</Button>} />)}</RecordList>{moreUnpaid.button}</> : <EmptyState title={query.trim() ? p.emptySearch : p.allPaid} text={query.trim() ? p.emptySearchText : p.allPaidText} />}
      <p className="form-hint table-note"><Icon name="lock" size={13} /> {isDirector ? p.hintDirector : p.hintOther}</p>
    </Panel>
    {seen !== null && <PaymentPanel paymentId={seen} onClose={() => setSeen(null)} openStudent={openStudent} />}
    {editing && <PaymentEditForm payment={editing} onClose={() => setEditing(null)} />}
    {removing && <PaymentDeleteForm payment={removing} onClose={() => setRemoving(null)} />}
    {payingTeacher && <TeacherPaymentForm teacher={payingTeacher} month={payMonth} onClose={() => setPayingTeacher(null)} />}
    {recording && <PaymentForm enrollmentId={recording.enrollmentId} onClose={() => setRecording(null)} />}
    {multi && <MultiPaymentForm onClose={() => setMulti(false)} onPaid={(ids) => setReceipt(ids)} />}
    {receipt && <Receipt paymentIds={receipt} />}
    {proofFor && <ProofDialog payment={proofFor.payment} studentId={proofFor.studentId} onClose={() => setProofFor(null)} />}
  </>;
}

// The receipt on screen: everything about one payment, deleted ones included. It only shows; printing,
// editing and deleting go through the same print and forms as everywhere else.
export function PaymentPanel({ paymentId, onClose, openStudent }: { paymentId: number; onClose: () => void; openStudent?: (id: number) => void }) {
  const t = useAppT();
  const p = t.payments;
  const r = p.receipt;
  const { paymentLog, allEnrollments: enrollments, studentById, courses, groupById, members, balanceOf, school, money, isDirector, notify, features } = useData();
  const [form, setForm] = useState<"edit" | "delete" | "refund" | "move" | null>(null);
  const m = t.track;
  const [printing, setPrinting] = usePrintReceipt();
  useEffect(() => {
    // A form or a question open above the panel answers its own Escape.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector(".form-modal, .confirm-layer")) onClose(); };
    window.addEventListener("keydown", onKey, true); // before the form closes itself, or both would close
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const payment = paymentLog.find((item) => item.id === paymentId);
  const targets = useMoveTargets(payment);
  const enrollment = enrollments.find((item) => item.id === payment?.enrollment_id);
  const sessionsOf = useSessionCount(enrollment ? [enrollment] : []);
  const sessionText = useSessionText();
  if (!payment) return null;
  const sessions = enrollment && sessionsOf(enrollment);
  const months = coveredBy(payment, paymentLog, enrollment);
  const perMonth = courses.find((item) => item.id === enrollment?.course_id)?.sessions_per_month ?? school.sessions_per_month;
  const refund = payment.status === "refund" || payment.refund_of != null;
  const refunds = paymentLog.filter((item) => item.refund_of === payment.id);
  const refunded = refundedOf(payment, paymentLog);
  const original = refund ? paymentLog.find((item) => item.id === payment.refund_of) : undefined;
  const student = enrollment ? studentById.get(enrollment.student_id) : undefined;
  const group = enrollment?.group_id ? groupById.get(enrollment.group_id) : undefined;
  const course = courses.find((item) => item.id === enrollment?.course_id)?.name ?? "—";
  const deleted = payment.status === "deleted";
  const number = receiptNumber(payment);
  const copy = () => { void navigator.clipboard?.writeText(number).then(() => notify(p.numberCopied), () => {}); };
  // Only the director can read the whole team: for anyone else a change shows its date and reason, not its author.
  const authorOf = (userId?: string | null) => members.find((member) => member.user_id === userId)?.full_name;
  return <>
    <Drawer title={money(payment.amount)} eyebrow={r.title} onClose={onClose} actions={<><PaymentStatusBadge payment={payment} /><Badge>{labelOf(t.v.method, payment.method)}</Badge></>}>
      <div className="drawer-section"><div className="info-grid payment-facts">
        <div><span>{p.colReceipt}</span><strong><bdi>{number}</bdi> <button type="button" className="text-button" onClick={copy}>{p.copyNumber}</button></strong></div>
        <div><span>{p.fDate}</span><strong>{formatDate(payment.paid_on, "long")}</strong></div>
        <div><span>{t.common.student}</span><strong>{student && !student.deleted_at && openStudent
          ? <button type="button" className="text-button" onClick={() => { onClose(); openStudent(student.id); }}>{student.full_name}</button> : student?.full_name ?? "—"}</strong></div>
        <div><span>{r.course}</span><strong>{course}</strong></div>
        {months && <div><span>{m.monthsLabel}</span><strong>{m.months(...months)}</strong></div>}
        {months && !refund && payment.amount >= enrollment!.monthly_fee! && <div><span>{m.sessionsAdded}</span><strong>{Math.floor(payment.amount / enrollment!.monthly_fee!) * perMonth}</strong></div>}
        {sessions && <div><span>{m.sessions}</span><strong>{sessionText(sessions)}</strong></div>}
        <div><span>{t.common.group}</span><strong>{group?.name ?? t.common.noGroup}</strong></div>
        <div><span>{r.leftToDate}</span><strong>{enrollment ? money(balanceOf(enrollment.id).balance) : "—"}</strong></div>
        <div><span>{r.recordedAt}</span><strong>{formatDateTime(payment.created_at)}</strong></div>
        {payment.recorded_by_name && <div><span>{r.recordedBy}</span><strong>{r.who(payment.recorded_by_name, payment.recorded_by_role ? t.roles[payment.recorded_by_role] : "—")}</strong></div>}
      </div>
      <p className="section-caption">{school.name}</p></div>
      {refund && <div className="drawer-section">{original && <p>{m.refundOf(receiptNumber(original))}</p>}{payment.refund_reason && <p>{p.reasonNote(payment.refund_reason)}</p>}</div>}
      {refunds.length > 0 && <div className="drawer-section">
        <h4>{m.refunded(money(refunded))}</h4>
        {refunds.map((item) => <div className="note-row" key={item.id}>
          <span className={item.status === "deleted" ? "money-deleted" : undefined}>{[money(-item.amount), formatDateTime(item.created_at), item.recorded_by_name, item.status === "deleted" ? p.statusDeleted : ""].filter(Boolean).join(" · ")}</span>
          {item.refund_reason && <p>{p.reasonNote(item.refund_reason)}</p>}
          {item.status !== "deleted" && <Button small variant="outline" icon="print" onClick={() => setPrinting([item.id])}>{m.refundReceipt}</Button>}
        </div>)}
      </div>}
      {(payment.history ?? []).length > 0 && <div className="drawer-section">
        <h4>{p.changes}</h4>
        {[...payment.history].reverse().map((change, index) => <div className="note-row" key={index}>
          <span>{[change.action === "deleted" ? p.deletedOn(formatDateTime(change.at)) : p.editedOn(formatDateTime(change.at), money(change.amount ?? payment.amount)), authorOf(change.by)].filter(Boolean).join(" · ")}</span>
          {change.reason && <p>{p.reasonNote(change.reason)}</p>}
        </div>)}
      </div>}
      <div className="payment-panel-actions">
        {!deleted && <Button icon="print" onClick={() => setPrinting([payment.id])}>{p.printReceipt}</Button>}
        {!deleted && payment.proof_path && <Button variant="outline" icon="file" onClick={async () => { if (!(await openFile(payment.proof_path!))) notify(t.student.docMissing, true); }}>{p.viewProof}</Button>}
        {!deleted && !refund && isDirector && features.payments && refunded < payment.amount && <Button variant="outline" icon="wallet" onClick={() => setForm("refund")}>{m.refund}</Button>}
        {!deleted && !refund && isDirector && !refunded && targets.length > 0 && <Button variant="outline" icon="arrow" onClick={() => setForm("move")}>{m.move}</Button>}
        {!deleted && !refund && isDirector && <Button variant="outline" icon="edit" onClick={() => setForm("edit")}>{p.editPayment}</Button>}
        {!deleted && isDirector && <Button variant="danger" icon="trash" onClick={() => refunded > 0 ? notify(m.deleteBlocked, true) : setForm("delete")}>{p.deletePayment}</Button>}
        <Button variant="outline" onClick={onClose}>{t.common.close}</Button>
      </div>
    </Drawer>
    {form === "edit" && <PaymentEditForm payment={payment} onClose={() => setForm(null)} />}
    {form === "move" && <PaymentMoveForm payment={payment} onClose={() => setForm(null)} />}
    {form === "refund" && <RefundForm payment={payment} onClose={() => setForm(null)} />}
    {form === "delete" && <PaymentDeleteForm payment={payment} onClose={() => setForm(null)} />}
    {printing && <Receipt paymentIds={printing} />}
  </>;
}

// Printed on the top half of an A4 sheet; hidden on screen. Several payments (one desk visit,
// several subjects) share one sheet: one line each, the total underneath.
export function Receipt({ paymentIds }: { paymentIds: number[] }) {
  const t = useAppT();
  const r = t.payments.receipt;
  const { school, payments, paymentLog, allEnrollments: enrollments, studentById, courses, balanceOf, money, me, paymentCorrections } = useData();
  const lines = payments.filter((payment) => paymentIds.includes(payment.id));
  const only = lines.length === 1 ? enrollments.find((item) => item.id === lines[0].enrollment_id) : undefined;
  const sessions = useSessionCount([])(only ?? NO_ENROLLMENT); // read before printing (usePrintReceipt)
  const sessionText = useSessionText();
  if (!lines.length) return null;
  const payment = lines[0];
  const enrollmentOf = (item: Payment) => enrollments.find((enrollment) => enrollment.id === item.enrollment_id);
  const lineLabel = (item: Payment) => {
    const name = courses.find((course) => course.id === enrollmentOf(item)?.course_id)?.name ?? "—";
    return monthsLine(item, paymentLog, enrollmentOf(item), name, t);
  };
  const enrollment = enrollmentOf(payment);
  const student = enrollment ? studentById.get(enrollment.student_id) : undefined;
  const refund = payment.refund_of != null;
  const original = refund ? paymentLog.find((item) => item.id === payment.refund_of) : undefined;
  const { paid, balance } = enrollment ? balanceOf(enrollment.id) : { paid: 0, balance: 0 };
  // Straight under <body>, outside the app: printing shows this alone, on one page (index.css).
  return createPortal(<div className="print-receipt">
    <header>
      <div><strong>{school.name}</strong><span>{[school.address, school.phone, school.email].filter(Boolean).join(" · ")}</span></div>
      <div className="receipt-number"><small>{refund ? t.track.refundReceipt : r.title}</small><strong>{r.number} {lines.map(receiptNumber).join(", ")}</strong><span>{r.on(formatDate(payment.paid_on, "long"))}</span></div>
    </header>
    <dl>
      <div><dt>{refund ? t.track.refundReceived : r.from}</dt><dd>{student?.full_name ?? "—"}</dd></div>
      {lines.length === 1
        ? <div><dt>{r.course}</dt><dd>{lineLabel(payment)}</dd></div>
        : lines.map((item) => <div key={item.id}><dt>{lineLabel(item)}</dt><dd>{money(item.amount)}</dd></div>)}
      {original && <div><dt>{t.track.refundOf(receiptNumber(original))}</dt><dd>{payment.refund_reason ?? "—"}</dd></div>}
      <div><dt>{r.method}</dt><dd>{labelOf(t.v.method, payment.method)}</dd></div>
      {/* The exact moment it was recorded, and by whom (0042): not the day it is printed. */}
      <div><dt>{r.recordedAt}</dt><dd>{formatDateTime(payment.created_at)}</dd></div>
      {payment.recorded_by_name && <div><dt>{r.recordedBy}</dt><dd>{r.who(payment.recorded_by_name, payment.recorded_by_role ? t.roles[payment.recorded_by_role] : "—")}</dd></div>}
    </dl>
    {/* A corrected payment says so, with its first amount (0043): the old printed receipt is void. */}
    {lines.map((item) => { const fixes = paymentCorrections.filter((fix) => fix.payment_id === item.id); const last = fixes[fixes.length - 1];
      return last ? <p className="receipt-corrected" key={item.id}>{t.payments.receiptCorrected(formatDateTime(last.corrected_at), last.corrected_by_name ?? t.payments.someone, money(fixes[0].old_amount))}</p> : null; })}
    <p className="receipt-amount"><span>{refund ? t.track.refundGiven : r.amount}</span><strong>{money(Math.abs(lines.reduce((sum, item) => sum + item.amount, 0)))}</strong></p>
    {enrollment && lines.length === 1 && <table>
      <tbody>
        <tr><th>{r.price}</th><td>{money(enrollment.total)}</td></tr>
        <tr><th>{r.paidToDate}</th><td>{money(paid)}</td></tr>
        <tr><th>{r.leftToDate}</th><td>{money(balance)}</td></tr>
        {sessions && <tr><th>{t.track.sessions}</th><td>{sessionText(sessions)}</td></tr>}
      </tbody>
    </table>}
    <footer><span>{r.printedOn(formatDate(todayISO(), "long"))}{me.full_name ? r.by(me.full_name) : ""}</span><div>{r.signature}</div></footer>
  </div>, document.body);
}

const NO_ENROLLMENT = { monthly_fee: 0, group_id: null } as Enrollment; // nothing to count

// The months a monthly payment settled: written by the database when it can (month_no to month_to),
// otherwise worked out from the payments before it, when that agrees with the month recorded.
function coveredBy(payment: Payment, log: Payment[], enrollment: Enrollment | undefined): [number, number] | null {
  if (!payment.month_no || !enrollment?.monthly_fee) return null;
  if (payment.month_to) return [payment.month_no, payment.month_to];
  const before = log.reduce((sum, item) => (item.enrollment_id === payment.enrollment_id && item.status !== "deleted" && item.id < payment.id ? sum + item.amount : sum), 0);
  const [first, last] = monthsCovered(before, payment.amount, enrollment.monthly_fee);
  return first === payment.month_no ? [first, last] : [payment.month_no, payment.month_no];
}
const monthsLine = (payment: Payment, log: Payment[], enrollment: Enrollment | undefined, course: string, t: AppCopy) => {
  const months = coveredBy(payment, log, enrollment);
  return months ? `${course} — ${t.track.months(...months)}` : payment.month_no ? t.so.monthOf(payment.month_no, course) : course;
};

// A payment's status (0036): Done, Edited, Deleted, or Refund. Shared with the student record.
export const paymentStatusLabel = (payment: Payment, t: AppCopy) =>
  payment.status === "deleted" ? t.payments.statusDeleted : payment.status === "refund" ? t.track.refundStatus : payment.status === "edited" ? t.payments.statusEdited : t.payments.statusOk;
export function PaymentStatusBadge({ payment }: { payment: Payment }) {
  const t = useAppT();
  return <Badge tone={payment.status === "deleted" ? "danger" : payment.status === "edited" ? "warning" : payment.status === "refund" ? "info" : "success"} dot>{paymentStatusLabel(payment, t)}</Badge>;
}
// "Edited on 12 Dec (was 30 000 DA)", "Deleted on 14 Dec", or a refund's reason.
export function paymentChangeNote(payment: Payment, t: AppCopy, money: (amount: number) => string) {
  const p = t.payments;
  if (payment.status === "refund") return payment.refund_reason ? p.reasonNote(payment.refund_reason) : t.track.refundStatus;
  const date = formatDate(payment.changed_at);
  const last = (payment.history ?? []).at(-1);
  const reason = last?.reason ? ` · ${p.reasonNote(last.reason)}` : ""; // 0053: the reason of the last change
  if (payment.status === "deleted") return p.deletedOn(date) + reason;
  const lastEdit = [...(payment.history ?? [])].reverse().find((change) => change.action === "edited");
  return p.editedOn(date, money(lastEdit?.amount ?? payment.amount)) + reason;
}
