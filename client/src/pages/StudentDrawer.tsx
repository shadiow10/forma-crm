import { useCallback, useEffect, useState } from "react";
import { label as labelOf, useAppT } from "../appCopy";
import { friendlyError, useData } from "../data";
import type { Enrollment, EnrollmentStatus, Payment } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { offLabel } from "../lib/discounts";
import { Drawer, ShowMore, StampLine } from "../appUI";
import { StudentComplaints } from "./Complaints";
import { Badge, Button, EmptyState, Icon, formatDate, formatDateTime, initials, statusTone } from "../ui";
import { EnrollmentEditForm, EnrollmentForm, PaymentDeleteForm, PaymentEditForm, PaymentForm, ProofDialog, StudentForm, refundedOf } from "./forms";
import { PaymentPanel, PaymentStatusBadge, Receipt, paymentChangeNote, usePrintReceipt } from "./Payments";
import { StudentCardDialog, shrinkImage, useSignedUrl } from "./StudentCard";
import { StudentDocuments } from "./StudentDocuments";
import { useSessionCount, useSessionText } from "./Sessions";
import { BUCKET, looksLikeItsType, openFile, studentFiles } from "../lib/files";

type NoteRow = { id: number; body: string; created_at: string; created_by_name?: string | null; updated_at?: string | null; updated_by_name?: string | null };
// Stored values, shown through the copy.
const STATUSES: EnrollmentStatus[] = ["Inscrit", "En cours", "Terminé", "Abandonné"];
export function StudentDrawer({ studentId, onClose }: { studentId: number; onClose: () => void }) {
  const t = useAppT();
  const f = t.student;
  const store = useData();
  const { stamps, studentById, summaryOf, courses, groupById, paymentLog, money, save, notify, isDirector, canEdit, school, balanceOf, attendanceRate, blocked, ask, features } = store;
  const student = studentById.get(studentId);
  const [form, setForm] = useState<"edit" | "enroll" | "pay" | null>(null);
  const [proofFor, setProofFor] = useState<Payment | null>(null);
  const [payFor, setPayFor] = useState<number>();
  const [editEnrollment, setEditEnrollment] = useState<Enrollment | null>(null);
  const [editPayment, setEditPayment] = useState<Payment | null>(null);
  const [removePayment, setRemovePayment] = useState<Payment | null>(null);
  const [editNote, setEditNote] = useState<{ id: number; body: string } | null>(null);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [note, setNote] = useState("");
  const [uploading, setUploading] = useState(false);
  const [receipt, printReceipt] = usePrintReceipt();
  const [seen, setSeen] = useState<number | null>(null); // the payment whose receipt is open
  const [card, setCard] = useState(false);
  const closeCard = useCallback(() => setCard(false), []);
  const photo = useSignedUrl(studentById.get(studentId)?.photo_path);

  const loadExtras = useCallback(async () => {
    // With who wrote and last changed each note (0054); without them on an older database.
    const notesOf = (columns: string) => supabase.from("student_notes").select(columns).eq("student_id", studentId).order("created_at", { ascending: false });
    let { data, error } = await notesOf("id, body, created_at, created_by_name, updated_at, updated_by_name");
    if (error) ({ data, error } = await notesOf("id, body, created_at"));
    if (error) notify(friendlyError(error, t.errors));
    setNotes((data ?? []) as unknown as NoteRow[]);
  }, [studentId, notify, t]);
  useEffect(() => { void loadExtras(); }, [loadExtras]);

  const sessionsOf = useSessionCount(summaryOf(studentId).enrollments);
  const sessionText = useSessionText();
  if (!student) return null; // deleted meanwhile
  const summary = summaryOf(student.id);
  // Every payment, deleted ones included, with its status: nothing leaves the history.
  const studentPayments = paymentLog.filter((payment) => summary.enrollments.some((enrollment) => enrollment.id === payment.enrollment_id)).reverse();
  const lastReceipt = studentPayments.find((payment) => payment.status !== "deleted" && payment.status !== "refund");
  const discountById = new Map(store.discounts.map((discount) => [discount.id, discount]));
  const courseName = (id: number) => courses.find((course) => course.id === id)?.name ?? f.deletedCourse;

  const addNote = async () => {
    if (!note.trim() || blocked()) return;
    const { error } = await supabase.from("student_notes").insert({ school_id: school.id, student_id: student.id, body: note.trim() });
    if (error) return notify(friendlyError(error, t.errors));
    setNote("");
    notify(f.noteAdded);
    void loadExtras();
  };
  // The photo is a new file each time (the bucket has no "replace" right); the old one is removed after.
  const uploadPhoto = async (file: File | undefined) => {
    if (!file || blocked()) return;
    if (!["image/jpeg", "image/png"].includes(file.type) || !(await looksLikeItsType(file))) return notify(f.photoBad);
    setUploading(true);
    const small = await shrinkImage(file, 600, "image/jpeg").catch(() => null); // null: the image is damaged
    if (!small) { setUploading(false); return notify(f.photoBad); }
    const path = `${school.id}/${student.id}/photo-${Date.now()}.jpg`;
    const stored = await supabase.storage.from(BUCKET).upload(path, small, { contentType: "image/jpeg" });
    if (stored.error) { setUploading(false); return notify(f.uploadFailed(stored.error.message)); }
    const old = student.photo_path;
    const ok = await save(() => supabase.from("students").update({ photo_path: path }).eq("id", student.id), f.photoSaved);
    await supabase.storage.from(BUCKET).remove([ok ? old : path].filter((item): item is string => Boolean(item)));
    setUploading(false);
  };
  // Removing the photo: the same two calls the record already makes (clear photo_path, then delete the file).
  const removePhoto = async () => {
    const old = student.photo_path;
    if (!old || blocked() || !(await ask({ title: t.simple.removePhoto, confirmLabel: t.common.remove, danger: true }))) return;
    setUploading(true);
    if (await save(() => supabase.from("students").update({ photo_path: null }).eq("id", student.id), t.simple.photoRemoved)) await supabase.storage.from(BUCKET).remove([old]);
    setUploading(false);
  };
  // Only an enrolment without payments is deleted (0036: payments stay in the history), with the
  // student's seat in its group.
  const hasPayments = (enrollment: Enrollment) => paymentLog.some((payment) => payment.enrollment_id === enrollment.id);
  const deleteEnrollment = async (enrollment: Enrollment) => {
    if (hasPayments(enrollment)) return notify(f.enrollHasPayments, true);
    if (blocked() || !(await ask({ title: f.enrollDeleteTitle(courseName(enrollment.course_id)), text: f.enrollDeleteText, confirmLabel: t.common.del, danger: true }))) return;
    const stillInGroup = enrollment.group_id !== null && summary.enrollments.some((other) => other.id !== enrollment.id && other.group_id === enrollment.group_id);
    await save(async () => {
      const removed = await supabase.from("enrollments").delete().eq("id", enrollment.id);
      if (removed.error || enrollment.group_id === null || stillInGroup) return removed;
      return supabase.from("group_students").delete().eq("group_id", enrollment.group_id).eq("student_id", student.id);
    }, f.enrollDeleted);
  };
  // With payments the bin cannot work: this takes its place.
  const dropOut = async (enrollment: Enrollment) => {
    const { balance: left } = balanceOf(enrollment.id);
    if (blocked() || !(await ask({ title: f.dropOutTitle(courseName(enrollment.course_id)), text: f.dropOutText + (left > 0 ? f.dropOutLeft(money(left)) : ""), confirmLabel: f.dropOut, icon: "warning" }))) return;
    await save(() => supabase.from("enrollments").update({ status: "Abandonné" }).eq("id", enrollment.id), f.statusSaved);
  };
  // Opening a finished or dropped enrolment again: not beside another running one in the same course,
  // and a monthly one is billed again, so its last day goes.
  const setStatus = (enrollment: Enrollment, status: EnrollmentStatus) => {
    const runs = (value: EnrollmentStatus) => value === "Inscrit" || value === "En cours";
    const reopened = runs(status) && !runs(enrollment.status);
    if (reopened && summary.enrollments.some((other) => other.id !== enrollment.id && other.course_id === enrollment.course_id && runs(other.status))) return notify(t.errors.alreadyEnrolled, true);
    void save(() => supabase.from("enrollments").update({ status, ...(reopened && enrollment.ends_on && !features.months ? { ends_on: null } : {}) }).eq("id", enrollment.id), f.statusSaved);
  };
  // The reason is asked in PaymentDeleteForm (0053).
  const deletePayment = (payment: Payment) => { if (refundedOf(payment, paymentLog) > 0) return notify(t.track.deleteBlocked, true); if (!blocked()) setRemovePayment(payment); };
  const saveNote = async () => {
    if (!editNote?.body.trim() || blocked()) return;
    const { error } = await supabase.from("student_notes").update({ body: editNote.body.trim() }).eq("id", editNote.id);
    if (error) return notify(friendlyError(error, t.errors));
    setEditNote(null);
    notify(f.noteEdited);
    void loadExtras();
  };
  const deleteNote = async (id: number) => {
    if (blocked() || !(await ask({ title: f.noteDeleteTitle, confirmLabel: t.common.del, danger: true }))) return;
    const { error } = await supabase.from("student_notes").delete().eq("id", id);
    notify(error ? friendlyError(error, t.errors) : f.noteDeleted);
    void loadExtras();
  };
  const deleteStudent = async () => {
    const sure = await ask({ title: f.deleteTitle(student.full_name), danger: true, confirmLabel: f.deleteConfirm, text: f.deleteText });
    if (!sure) return;
    // The documents, the photo and the payment proofs (with replaced ones) go with the student. Read before the rows are gone.
    const docs = await supabase.from("student_documents").select("file_path").eq("student_id", student.id);
    const paths = [...new Set([...(docs.data ?? []).map((doc) => doc.file_path as string), ...(student.photo_path ? [student.photo_path] : []), ...(await studentFiles(school.id, student.id))])];
    if (await save(() => supabase.from("students").delete().eq("id", student.id), f.deleted(student.full_name))) {
      if (paths.length) await supabase.storage.from(BUCKET).remove(paths);
      onClose();
    }
  };

  // A student with payments is archived, never deleted (0044): their receipts must stay.
  const archiveStudent = async (archive: boolean) => {
    if (archive && !(await ask({ title: f.archiveTitle(student.full_name), confirmLabel: f.archive, text: f.archiveText }))) return;
    await save(() => supabase.rpc("archive_student", { p_student_id: student.id, p_archive: archive }), archive ? f.archived(student.full_name) : f.restored(student.full_name));
  };

  return <>
    <Drawer title={student.full_name} eyebrow={f.drawer} onClose={onClose} full>
    <div className="profile-hero">
      <label className={`profile-avatar large profile-photo ${uploading ? "busy" : ""}`} title={student.photo_path ? f.photoChange : f.photoAdd}>
        {photo ? <img src={photo} alt={student.full_name} /> : initials(student.full_name)}
        <input type="file" hidden accept="image/jpeg,image/png" aria-label={student.photo_path ? f.photoChange : f.photoAdd} disabled={uploading} onChange={(event) => { void uploadPhoto(event.target.files?.[0]); event.target.value = ""; }} />
        <i><Icon name="edit" size={12} /></i>
      </label>
      {student.photo_path && <button type="button" className="photo-remove" onClick={() => { void removePhoto(); }} disabled={uploading} title={t.simple.removePhoto} aria-label={t.simple.removePhoto}><Icon name="trash" size={13} /></button>}
      <div><h2>{student.full_name}</h2><div className="profile-subline"><span>{student.phone}</span><Badge tone={statusTone(summary.status)} dot>{labelOf(t.v.status, summary.status)}</Badge></div><StampLine stamp={stamps[`students:${student.id}`]} /></div>
      <div className="action-stack"><Button variant="outline" icon="edit" onClick={() => setForm("edit")}>{t.common.edit}</Button><Button variant="soft" icon="print" onClick={() => setCard(true)}>{f.card}</Button>{isDirector && (student.archived_at ? <Button variant="soft" icon="check" onClick={() => { void archiveStudent(false); }}>{f.restore}</Button>
        : studentPayments.length ? <Button variant="outline" icon="lock" onClick={() => { void archiveStudent(true); }}>{f.archive}</Button>
        : <Button variant="danger" icon="trash" onClick={deleteStudent}>{t.common.del}</Button>)}</div>
    </div>
    {student.archived_at && <div className="archived-banner"><Icon name="lock" size={15} />{f.archivedBanner(formatDateTime(student.archived_at), student.archived_by_name ?? "")}</div>}

    <div className="profile-summary-grid">
      <div><span>{f.attendance}</span><strong>{summary.attendance === null ? "—" : `${summary.attendance}%`}</strong><small>{summary.attendance === null ? f.noSession : f.sessionsNote}</small></div>
      <div><span>{t.common.paid}</span><strong>{money(summary.paid)}</strong><small>{f.paidLeft(money(summary.balance))}</small></div>
      <div><span>{f.enrollmentsCount}</span><strong>{summary.enrollments.length}</strong><small>{f.inTotal}</small></div>
      <div><span>{f.paymentStatus}</span><strong>{labelOf(t.v.status, summary.paymentStatus)}</strong><small>{f.onActive}</small></div>
    </div>

    <div className="drawer-section profile-section">
      <h4>{f.personal}</h4>
      <div className="info-grid">
        <div><span>{t.common.phone}</span><strong>{student.phone}</strong></div>
        <div><span>{t.common.email}</span><strong>{student.email || f.notGiven}</strong></div>
        <div><span>{f.dob}</span><strong>{formatDate(student.dob, "long")}</strong></div>
        <div><span>{t.track.emergencyPhone}</span><strong>{student.parent_phone ? <a href={`tel:${student.parent_phone}`}>{student.parent_phone}</a> : f.notGiven}{student.parent_name ? ` · ${student.parent_name}` : ""}</strong></div>
        <div><span>{t.track.staff}</span><strong>{student.staff || t.track.staffNone}</strong></div>
        <div><span>{f.createdOn}</span><strong>{formatDate(student.created_at, "long")}</strong></div>
      </div>
    </div>

    <div className="drawer-section profile-section">
      <div className="drawer-section-head"><div><h4>{f.enrollments}</h4><span className="section-caption">{f.enrollmentsCaption}</span></div><Button icon="plus" onClick={() => setForm("enroll")}>{t.dash.newEnrollment}</Button></div>
      {summary.enrollments.length ? <ShowMore items={[...summary.enrollments].reverse()}>{(list) => <div className="registration-list">{list.map((enrollment) => {
        const { paid, balance } = balanceOf(enrollment.id);
        const sessions = enrollment.status === "Abandonné" ? null : sessionsOf(enrollment);
        const group = enrollment.group_id ? groupById.get(enrollment.group_id) : undefined;
        const rate = group ? attendanceRate(student.id, group.id) : null;
        return <div className="registration-card" key={enrollment.id}>
          <div className="registration-card-head">
            <div><strong>{courseName(enrollment.course_id)}</strong><span>{group ? group.name : t.common.noGroup}{rate !== null ? f.presence(rate) : ""}</span></div>
            <select className="compact-select" aria-label={f.statusLabel} value={enrollment.status} onChange={(event) => setStatus(enrollment, event.target.value as EnrollmentStatus)}>
              {STATUSES.map((status) => <option key={status} value={status}>{labelOf(t.v.status, status)}</option>)}
            </select>
            <button type="button" className="row-menu" onClick={() => setEditEnrollment(enrollment)} aria-label={f.enrollEdit} title={f.enrollEdit}><Icon name="edit" size={15} /></button>
            {isDirector && !hasPayments(enrollment) && <button type="button" className="row-menu" onClick={() => { void deleteEnrollment(enrollment); }} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={15} /></button>}
          </div>
          <div className="registration-meta">
            <span>{f.enrolledOn} <strong>{formatDate(enrollment.enrolled_on)}</strong></span>
            <span>{t.common.total} <strong>{money(enrollment.total)}</strong></span>
            {enrollment.discount_id !== null && discountById.get(enrollment.discount_id) && <span>{t.enrollForm.discount} <strong>{discountById.get(enrollment.discount_id)!.name} · {offLabel(discountById.get(enrollment.discount_id)!, money)}</strong></span>}
            <span>{t.common.paid} <strong>{money(paid)}</strong></span>
            <span>{f.left} <strong className={balance > 0 ? "money-danger" : "money-ok"}>{money(balance)}</strong></span>
            {sessions && <span>{t.track.sessions} <strong>{sessionText(sessions)}</strong></span>}
          </div>
          {enrollment.notes && <p className="muted-copy">{enrollment.notes}</p>}
          <StampLine stamp={stamps[`enrollments:${enrollment.id}`]} />
          <div className="registration-actions">
            {balance > 0 && enrollment.status !== "Abandonné" && <Button variant="soft" icon="wallet" onClick={() => { setPayFor(enrollment.id); setForm("pay"); }}>{t.payments.collect}</Button>}
            {isDirector && hasPayments(enrollment) && enrollment.status !== "Abandonné" && <Button variant="outline" icon="close" onClick={() => { void dropOut(enrollment); }}>{f.dropOut}</Button>}
          </div>
        </div>;
      })}</div>}</ShowMore> : <EmptyState title={f.emptyEnrollments} text={f.emptyEnrollmentsText} />}
    </div>

    <div className="drawer-section profile-section">
      {/* Its own small button, apart from the profile's main actions: the newest payment's receipt. */}
      <div className="drawer-section-head"><h4>{f.payments}</h4>{lastReceipt && <Button small variant="outline" icon="print" onClick={() => printReceipt([lastReceipt.id])}>{f.printLastReceipt}</Button>}</div>
      {studentPayments.length ? <ShowMore items={studentPayments}>{(list) => <div className="document-list">{list.map((payment) => <div className="document-row payment-row" key={payment.id} onClick={(event) => { const button = (event.target as Element).closest("button"); if (!button || button.classList.contains("payment-open")) setSeen(payment.id); }}>
        <span className="document-icon"><Icon name="wallet" size={16} /></span>
        <div><button type="button" className="payment-open" title={t.payments.seeReceipt}><strong className={payment.status === "deleted" ? "money-deleted" : undefined}>{money(payment.amount)}</strong></button><span>{formatDate(payment.paid_on)} · {labelOf(t.v.method, payment.method)} · {courseName(summary.enrollments.find((enrollment) => enrollment.id === payment.enrollment_id)!.course_id)}{payment.status === "ok" ? "" : ` · ${paymentChangeNote(payment, t, money)}`}</span>
          <span>{refundedOf(payment, paymentLog) > 0 && `${t.track.refunded(money(refundedOf(payment, paymentLog)))} · `}{t.payments.recordedLine(formatDateTime(payment.created_at), payment.recorded_by_name ? t.payments.receipt.who(payment.recorded_by_name, payment.recorded_by_role ? t.roles[payment.recorded_by_role] : "—") : null)}</span></div>
        <PaymentStatusBadge payment={payment} />
        {payment.proof_path && payment.status !== "deleted" && <Button small variant="outline" icon="file" onClick={async () => { if (!(await openFile(payment.proof_path!))) notify(f.docMissing); }}>{t.payments.viewProof}</Button>}
        {canEdit && payment.status !== "deleted" && payment.status !== "refund" && <Button small variant="outline" icon="upload" onClick={() => setProofFor(payment)}>{payment.proof_path ? t.payments.changeProof : t.payments.addProof}</Button>}
        {isDirector && payment.status !== "deleted" && payment.status !== "refund" && <button type="button" className="row-menu" onClick={() => setEditPayment(payment)} aria-label={t.payments.editTitle} title={t.payments.editTitle}><Icon name="edit" size={15} /></button>}
        {isDirector && payment.status !== "deleted" && <button type="button" className="row-menu" onClick={() => deletePayment(payment)} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={15} /></button>}
      </div>)}</div>}</ShowMore> : <EmptyState title={f.emptyPayments} text={f.emptyPaymentsText} />}
    </div>

    <StudentDocuments studentId={student.id} />

    <div className="drawer-section">
      <h4>{f.notes}</h4>
      <textarea className="field textarea" value={note} onChange={(event) => setNote(event.target.value)} placeholder={f.notePlaceholder} />
      <div className="drawer-note-footer"><span>{f.noteVisible}</span><Button icon="check" disabled={!note.trim()} onClick={addNote}>{f.addNote}</Button></div>
      <ShowMore items={notes}>{(list) => list.map((item) => <div className="note-row" key={item.id}>
        <div className="note-row-head"><span>{formatDate(item.created_at)}</span>{editNote?.id !== item.id && <span className="note-row-actions">
          <button type="button" className="row-menu" onClick={() => setEditNote({ id: item.id, body: item.body })} aria-label={t.common.edit} title={t.common.edit}><Icon name="edit" size={14} /></button>
          <button type="button" className="row-menu" onClick={() => { void deleteNote(item.id); }} aria-label={t.common.del} title={t.common.del}><Icon name="trash" size={14} /></button>
        </span>}</div>
        {editNote?.id === item.id ? <>
          <textarea className="field textarea" value={editNote.body} onChange={(event) => setEditNote({ id: item.id, body: event.target.value })} aria-label={t.common.edit} />
          <div className="drawer-note-footer"><Button variant="outline" onClick={() => setEditNote(null)}>{t.common.cancel}</Button><Button icon="check" disabled={!editNote.body.trim()} onClick={() => { void saveNote(); }}>{f.noteSave}</Button></div>
        </> : <p>{item.body}</p>}
        <StampLine stamp={item} />
      </div>)}</ShowMore>
    </div>

    {canEdit && <StudentComplaints studentId={student.id} />}

  </Drawer>
    {form === "edit" && <StudentForm student={student} onClose={() => setForm(null)} />}
    {form === "enroll" && <EnrollmentForm studentId={student.id} onClose={() => setForm(null)} />}
    {form === "pay" && <PaymentForm enrollmentId={payFor} onClose={() => setForm(null)} />}
    {editEnrollment && <EnrollmentEditForm enrollment={editEnrollment} onClose={() => setEditEnrollment(null)} />}
    {editPayment && <PaymentEditForm payment={editPayment} onClose={() => setEditPayment(null)} />}
    {removePayment && <PaymentDeleteForm payment={removePayment} onClose={() => setRemovePayment(null)} />}
    {seen !== null && <PaymentPanel paymentId={seen} onClose={() => setSeen(null)} />}
    {receipt && <Receipt paymentIds={receipt} />}
    {proofFor && <ProofDialog payment={proofFor} studentId={student.id} onClose={() => setProofFor(null)} />}
    {card && <StudentCardDialog student={student} onClose={closeCard} onPickPhoto={(file) => { void uploadPhoto(file); }} busy={uploading} />}
  </>;
}
