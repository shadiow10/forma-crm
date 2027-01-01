import { FormModal } from "../appUI";
import { useEffect, useRef, useState } from "react";
import { label as labelOf, useAppT } from "../appCopy";
import { locale } from "../lang";
import { METHODS } from "./forms";
import { friendlyError, useData } from "../data";
import { addMonths, teacherPay } from "../lib/finance";
import type { Teacher, TeacherDocument, TeacherPayment } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { decimal, Button, Icon, formatDate, todayISO } from "../ui";

// What teacherPay reads, deleted groups and enrolments included: the past does not move.
export function usePayData() {
  const { allGroups, allEnrollments, teachers, courses, groupSessions, groupStudents, sessions, payments, school } = useData();
  return { groups: allGroups, enrollments: allEnrollments, teachers, courses, groupSessions, groupStudents, sessions, payments, schoolSessions: school.sessions_per_month };
}
const sumOf = (rows: TeacherPayment[]) => rows.reduce((sum, row) => sum + row.amount, 0);
export const paidTo = (rows: TeacherPayment[], teacherId: number, month: string) => sumOf(rows.filter((row) => row.teacher_id === teacherId && row.month === month));
// Earned in a month: a fixed salary is owed even in a month without a session.
export const earnedBy = (teacher: Teacher, pay: ReturnType<typeof teacherPay>) => pay.get(teacher.id)?.amount ?? (teacher.pay_mode === "month" ? teacher.monthly_salary ?? 0 : 0);

// Money given to a teacher (0061): any amount, for a month of work, in one go, in parts or ahead.
export function TeacherPaymentForm({ teacher, month, payment, onClose }: { teacher: Teacher; month: string; payment?: TeacherPayment; onClose: () => void }) {
  const t = useAppT();
  const w = t.teachers;
  const { school, teacherPayments, money, save } = useData();
  const data = usePayData();
  const leftOf = (of: string) => earnedBy(teacher, teacherPay(of, data)) - paidTo(teacherPayments.filter((row) => row.id !== payment?.id), teacher.id, of);
  // The twelve months before the one shown and the two after, for an advance.
  const months = [...new Set([...Array.from({ length: 15 }, (_, index) => addMonths(todayISO().slice(0, 7), 2 - index)), month])].sort().reverse();
  const nameOf = (of: string) => new Date(`${of}-01T00:00:00`).toLocaleDateString(locale(), { month: "long", year: "numeric" });
  return <FormModal title={payment ? w.payFormEdit : w.payForm} subtitle={teacher.full_name} submitLabel={t.common.save} onClose={onClose}
    initial={{ month, amount: payment ? String(payment.amount) : leftOf(month) > 0 ? String(leftOf(month)) : "", paid_on: payment?.paid_on ?? todayISO(), method: payment?.method ?? "Espèces", note: payment?.note ?? "" }}
    derive={(key, values) => (key === "month" && !payment ? { amount: leftOf(values.month) > 0 ? String(leftOf(values.month)) : "" } : {})}
    fields={(values) => [
      { key: "month", label: w.fPayMonth, type: "select", required: true, options: months.map((of) => ({ value: of, label: nameOf(of) })) },
      { key: "amount", label: w.fPayAmount(school.currency), type: "number", required: true, min: 1,
        hint: [w.payLeftHint(money(Math.max(0, leftOf(values.month)))), Number(values.amount) > Math.max(0, leftOf(values.month)) ? w.payAdvanceHint : ""].filter(Boolean).join(" ") },
      { key: "paid_on", label: t.payments.fDate, type: "date", required: true, minDate: "2000-01-01", maxDate: todayISO() },
      { key: "method", label: t.payments.methodLabel, type: "select", options: METHODS.map((value) => ({ value, label: labelOf(t.v.method, value) })) },
      { key: "note", label: w.fPayNote, full: true },
    ]}
    onSubmit={(values) => {
      const row = { month: values.month, amount: Number(values.amount), paid_on: values.paid_on, method: values.method, note: values.note.trim() || null };
      return save(() => payment ? supabase.from("teacher_payments").update(row).eq("id", payment.id) : supabase.from("teacher_payments").insert({ ...row, school_id: school.id, teacher_id: teacher.id }), payment ? w.payEdited : w.paySaved(money(row.amount)));
    }} />;
}

// The director's view of what a teacher earns in a month and what the school keeps, with the
// sum written out so it can be checked by hand.
export function TeacherPaySection({ teacher }: { teacher: Teacher }) {
  const t = useAppT();
  const w = t.teachers;
  const { teacherPayments, money, save, ask, blocked, features } = useData();
  const data = usePayData();
  const [form, setForm] = useState<TeacherPayment | "new" | null>(null);
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const row = teacherPay(month, data).get(teacher.id);
  const mode = teacher.pay_mode ?? "hour";
  const amount = row?.amount ?? (mode === "month" ? teacher.monthly_salary ?? 0 : 0);
  const revenue = row?.revenue ?? 0;
  const made = teacherPayments.filter((item) => item.teacher_id === teacher.id && item.month === month).reverse();
  const left = amount - sumOf(made);
  const remove = async (item: TeacherPayment) => {
    if (blocked() || !(await ask({ title: w.payDeleteTitle(money(item.amount)), confirmLabel: t.common.del, danger: true }))) return;
    await save(() => supabase.from("teacher_payments").delete().eq("id", item.id), w.payDeleted);
  };
  const how = mode === "month" ? w.payHowMonth(money(amount))
    : mode === "student" ? w.payHowStudent(row?.students ?? 0, money(teacher.per_student_rate ?? 0), money(amount))
    : mode === "percent" ? w.payHowPercent(teacher.revenue_share ?? 0, money(revenue), money(amount))
    : w.payHowHour(decimal(row?.hours ?? 0), money(teacher.hourly_rate ?? 0), money(amount));
  return <div className="drawer-section teacher-pay">
    <div className="teacher-pay-head">
      <h4>{w.payTitle}</h4>
      <input className="field" type="month" aria-label={w.payMonth} value={month} max={todayISO().slice(0, 7)} onChange={(event) => event.target.value && setMonth(event.target.value)} />
    </div>
    {row || mode === "month" ? <>
      <div className="info-grid">
        <div><span>{w.payHeld}</span><strong>{row ? `${row.held}${row.planned ? ` / ${row.planned}` : ""}` : "0"}</strong></div>
        <div><span>{w.payHours}</span><strong>{decimal(row?.hours ?? 0)} {w.hourShort}</strong></div>
        <div><span>{w.payStudents}</span><strong>{row?.students ?? 0}</strong></div>
        <div><span>{w.payRevenue}</span><strong>{money(revenue)}</strong></div>
      </div>
      <div className="pay-split">
        <div className="pay-split-teacher"><span>{w.payTeacher}</span><strong>{money(amount)}</strong><small>{how}</small></div>
        <div className={`pay-split-school ${revenue - amount < 0 ? "negative" : ""}`}><span>{w.paySchool}</span><strong>{money(revenue - amount)}</strong><small>{w.payHowSchool(money(revenue), money(amount), money(revenue - amount))}</small></div>
      </div>
    </> : <p className="form-hint">{w.payNone}</p>}
    {features.sessions && <>
      <div className="info-grid pay-left">
        <div><span>{w.paid}</span><strong className="money-ok">{money(sumOf(made))}</strong></div>
        <div><span>{left < 0 ? w.advance : w.left}</span><strong className={left > 0 ? "money-danger" : "money-ok"}>{money(Math.abs(left))}</strong></div>
      </div>
      <div className="drawer-section-head"><h4>{w.payments}</h4><Button small icon="wallet" onClick={() => { if (!blocked()) setForm("new"); }}>{w.payAction}</Button></div>
      {made.length ? <div className="document-list">{made.map((item) => <div className="document-row" key={item.id}>
        <span className="document-icon"><Icon name="wallet" size={16} /></span>
        <div><strong>{money(item.amount)}</strong><span>{[formatDate(item.paid_on), labelOf(t.v.method, item.method), item.note, item.created_by_name].filter(Boolean).join(" · ")}</span></div>
        <button type="button" className="row-menu" onClick={() => setForm(item)} aria-label={t.common.edit} title={t.common.edit}><Icon name="edit" size={15} /></button>
        <button type="button" className="row-menu" onClick={() => { void remove(item); }} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={15} /></button>
      </div>)}</div> : <p className="form-hint">{w.payNoPayment}</p>}
      {form && <TeacherPaymentForm teacher={teacher} month={month} payment={form === "new" ? undefined : form} onClose={() => setForm(null)} />}
    </>}
  </div>;
}

const KINDS: TeacherDocument["kind"][] = ["cv", "diploma", "id", "contract", "other"];
const BUCKET = "teacher-documents";
const TYPES = ["application/pdf", "image/jpeg", "image/png"];

// CV, diplomas, ID, contract: in the private teacher-documents bucket (0038), director only.
export function TeacherDocuments({ teacher }: { teacher: Teacher }) {
  const t = useAppT();
  const w = t.teachers;
  const { school, notify, ask, save, blocked } = useData();
  const [editing, setEditing] = useState<TeacherDocument | null>(null);
  const [docs, setDocs] = useState<TeacherDocument[]>([]);
  const [kind, setKind] = useState<TeacherDocument["kind"]>("cv");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const load = () => supabase.from("teacher_documents").select("id, teacher_id, kind, name, file_path, created_at").eq("teacher_id", teacher.id).order("created_at")
    .then(({ data, error }) => { if (error) notify(friendlyError(error, t.errors), true); else setDocs((data ?? []) as TeacherDocument[]); });
  useEffect(() => { void load(); }, [teacher.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    if (!TYPES.includes(file.type)) return notify(w.docBadType, true);
    if (file.size > 5 * 1024 * 1024) return notify(w.docTooBig, true);
    setBusy(true);
    const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-60);
    const path = `${school.id}/${teacher.id}/${Date.now()}-${safe}`;
    const stored = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type });
    if (stored.error) { setBusy(false); return notify(friendlyError(stored.error, t.errors), true); }
    const { error } = await supabase.from("teacher_documents").insert({ school_id: school.id, teacher_id: teacher.id, kind, name: file.name.slice(0, 120), file_path: path });
    if (error) { await supabase.storage.from(BUCKET).remove([path]); notify(friendlyError(error, t.errors), true); }
    else { notify(w.docAdded); await load(); }
    setBusy(false);
  };
  const open = async (doc: TeacherDocument) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(doc.file_path, 60);
    if (error || !data) return notify(friendlyError(error ?? { message: "" }, t.errors), true);
    window.open(data.signedUrl, "_blank", "noopener");
  };
  const remove = async (doc: TeacherDocument) => {
    if (!(await ask({ title: w.docDeleteTitle(doc.name), danger: true, confirmLabel: t.common.del }))) return;
    const { error } = await supabase.from("teacher_documents").delete().eq("id", doc.id);
    if (error) return notify(friendlyError(error, t.errors), true);
    await supabase.storage.from(BUCKET).remove([doc.file_path]);
    notify(w.docDeleted);
    await load();
  };
  return <div className="drawer-section">
    <h4>{w.docsTitle}</h4>
    <p className="form-hint">{w.docsHint}</p>
    {docs.length ? <div className="document-list">{docs.map((doc) => <div className="document-row" key={doc.id}>
      <span className="document-icon"><Icon name="file" size={15} /></span>
      <div><strong>{w.docKinds[doc.kind]}</strong><span>{doc.name} · {formatDate(doc.created_at.slice(0, 10))}</span></div>
      <button type="button" className="row-menu" onClick={() => { void open(doc); }} aria-label={w.docOpen} title={w.docOpen}><Icon name="download" size={15} /></button>
      <button type="button" className="row-menu" onClick={() => { if (!blocked()) setEditing(doc); }} aria-label={t.track.docEdit} title={t.track.docEdit}><Icon name="edit" size={15} /></button>
      <button type="button" className="row-menu" onClick={() => { void remove(doc); }} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={15} /></button>
    </div>)}</div> : <p className="form-hint">{w.docEmpty}</p>}
    <div className="inline-add">
      <select className="field" aria-label={w.docKind} value={kind} onChange={(event) => setKind(event.target.value as TeacherDocument["kind"])}>
        {KINDS.map((item) => <option key={item} value={item}>{w.docKinds[item]}</option>)}
      </select>
      <Button icon="upload" disabled={busy} onClick={() => input.current?.click()}>{busy ? w.docUploading : w.docAdd}</Button>
      <input ref={input} type="file" hidden accept=".pdf,.jpg,.jpeg,.png" onChange={(event) => { void upload(event.target.files?.[0]); }} />
    </div>
    {editing && <FormModal title={t.track.docEdit} subtitle={teacher.full_name} submitLabel={t.common.save} onClose={() => setEditing(null)}
      initial={{ kind: editing.kind, name: editing.name }}
      fields={[
        { key: "kind", label: w.docKind, type: "select", required: true, options: KINDS.map((item) => ({ value: item, label: w.docKinds[item] })) },
        { key: "name", label: t.track.docName, required: true, full: true },
      ]}
      onSubmit={async (values) => {
        const ok = await save(() => supabase.from("teacher_documents").update({ kind: values.kind, name: values.name.trim().slice(0, 120) }).eq("id", editing.id), t.track.docEdited);
        if (ok) await load();
        return ok;
      }} />}
  </div>;
}
