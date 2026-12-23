import { useCallback, useEffect, useState } from "react";
import { useAppT } from "../appCopy";
import { Drawer, FormModal, useShowMore } from "../appUI";
import { friendlyError, useData } from "../data";
import { fetchAll } from "../lib/queries";
import { matches as textMatches } from "../lib/search";
import { supabase } from "../lib/supabase";
import { Badge, Button, EmptyState, Icon, MetricCard, PageHeader, Panel, RecordCard, RecordList, downloadCSV, formatDate, formatDateTime, todayISO } from "../ui";
import type { Tone } from "../ui";

// Complaints and incidents (0045, ISO 9001 §10.2): what was reported, what was done, by whom and
// when, until it is closed. The office records and follows them; nothing is ever deleted.
export const COMPLAINT_SOURCES = ["Parent", "Étudiant", "Formateur", "Interne", "Autre"] as const;
export const COMPLAINT_CATEGORIES = ["Paiement", "Pédagogie", "Planning", "Locaux", "Comportement", "Accueil", "Autre"] as const;
export const COMPLAINT_STATUSES = ["Ouvert", "En cours", "Résolu", "Sans suite"] as const;
type Status = (typeof COMPLAINT_STATUSES)[number];
const CLOSED: string[] = ["Résolu", "Sans suite"];
const isClosed = (status: string) => CLOSED.includes(status);
const toneOf = (status: string): Tone => (status === "Ouvert" ? "warning" : status === "En cours" ? "info" : status === "Résolu" ? "success" : "neutral");

export type Complaint = {
  id: number; student_id: number | null; source: string; category: string; subject: string; details: string | null;
  status: Status; created_at: string; reported_by_name: string | null; closed_at: string | null; closed_by_name: string | null;
};
type Step = { id: number; complaint_id: number; body: string; old_status: string | null; new_status: string | null; author_name: string | null; created_at: string };

const DAY = 86_400_000;
const daysBetween = (from: string, to: string | number = Date.now()) => Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY));

export function Complaints({ openStudent }: { openStudent: (id: number) => void }) {
  const t = useAppT();
  const c = t.complaints;
  const { school, studentById, notify } = useData();
  const [complaints, setComplaints] = useState<Complaint[]>();
  const [steps, setSteps] = useState<Step[]>([]);
  const [view, setView] = useState<"open" | "closed" | "all">("open");
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    // fetchAll: the API gives at most 1,000 rows a time, and the latest follow-ups would be cut.
    try {
      const [list, follow] = await Promise.all([
        fetchAll<Complaint>(() => supabase.from("complaints").select("id, student_id, source, category, subject, details, status, created_at, reported_by_name, closed_at, closed_by_name").eq("school_id", school.id), ["created_at", "id"]),
        fetchAll<Step>(() => supabase.from("complaint_steps").select("id, complaint_id, body, old_status, new_status, author_name, created_at").eq("school_id", school.id), ["created_at", "id"]),
      ]);
      setComplaints(list.reverse()); // newest first
      setSteps(follow);
    } catch (error) {
      notify(friendlyError(error as { code?: string; message: string }, t.errors), true);
      setComplaints((current) => current ?? []);
    }
  }, [school.id, notify, t]);
  useEffect(() => { void load(); }, [load]);

  const all = complaints ?? [];
  const studentName = (id: number | null) => (id ? studentById.get(id)?.full_name ?? c.deletedStudent : "");
  const matches = (item: Complaint) => {
    return textMatches(query, item.subject, item.details, studentName(item.student_id))
      && (!category || item.category === category)
      && (view === "all" || (view === "open" ? !isClosed(item.status) : isClosed(item.status)));
  };
  const filtered = all.filter(matches);
  const more = useShowMore(filtered);

  // Follow-up figures: what is still open, how long the oldest has waited, how fast they get closed.
  const open = all.filter((item) => !isClosed(item.status));
  const month = todayISO().slice(0, 7);
  const closedThisMonth = all.filter((item) => item.closed_at?.slice(0, 7) === month).length;
  const recentClosed = all.filter((item) => item.status === "Résolu" && item.closed_at && daysBetween(item.closed_at) <= 90);
  const averageDays = recentClosed.length ? Math.round(recentClosed.reduce((sum, item) => sum + daysBetween(item.created_at, item.closed_at!), 0) / recentClosed.length) : null;
  const oldest = open.length ? Math.max(...open.map((item) => daysBetween(item.created_at))) : 0;

  const exportList = () => downloadCSV("reclamations.csv", [
    c.csv,
    ...filtered.map((item) => [formatDateTime(item.created_at), c.statuses[item.status], c.categories[item.category], c.sources[item.source], item.subject, studentName(item.student_id),
      item.reported_by_name ?? "", item.closed_at ? formatDateTime(item.closed_at) : "", item.closed_by_name ?? "",
      steps.filter((step) => step.complaint_id === item.id).map((step) => `${formatDate(step.created_at)} ${step.author_name ?? ""}: ${step.body}`).join(" | ")]),
  ]);

  const selected = all.find((item) => item.id === openId);
  return <>
    <PageHeader eyebrow={c.eyebrow} title={c.title} description={c.description} actionLabel={c.action} onAction={() => setCreating(true)} />
    <div className="metrics-grid metrics-grid-4">
      <MetricCard label={c.mOpen} value={String(open.length)} note={c.mOpenNote(open.filter((item) => item.status === "En cours").length)} icon="warning" highlight={open.length > 0} />
      <MetricCard label={c.mOldest} value={open.length ? c.days(oldest) : "—"} note={c.mOldestNote} icon="clock" />
      <MetricCard label={c.mClosed} value={String(closedThisMonth)} note={c.mClosedNote} icon="checkCircle" />
      <MetricCard label={c.mAverage} value={averageDays === null ? "—" : c.days(averageDays)} note={c.mAverageNote} icon="chart" />
    </div>
    <Panel className="table-panel">
      <div className="filter-bar">
        <div className="search-box"><Icon name="search" size={16} /><input aria-label={c.search} placeholder={c.search} value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <select className="select" aria-label={c.fCategory} value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">{c.allCategories}</option>
          {COMPLAINT_CATEGORIES.map((item) => <option key={item} value={item}>{c.categories[item]}</option>)}
        </select>
        <div className="tabs choice-row" role="group" aria-label={t.common.status}>{(["open", "closed", "all"] as const).map((item) =>
          <button type="button" key={item} className={view === item ? "active" : ""} aria-pressed={view === item} onClick={() => setView(item)}>{c.views[item]}</button>)}</div>
        <button className="text-button" onClick={exportList}><Icon name="download" size={14} /> {t.common.export}</button>
      </div>
      {!complaints ? <p className="muted-copy">{t.common.loading}</p> : filtered.length ? <>
        <RecordList label={c.title}>{more.visible.map((item) => <RecordCard key={item.id} title={item.subject} onOpen={() => setOpenId(item.id)} openLabel={c.open}
          status={<Badge tone={toneOf(item.status)} dot>{c.statuses[item.status]}</Badge>}
          lines={[
            <span key="what">{c.categories[item.category]} · {c.sources[item.source]}{item.student_id ? ` · ${studentName(item.student_id)}` : ""}</span>,
            <span key="when">{c.reported(formatDateTime(item.created_at), item.reported_by_name ?? c.someone)}
              {isClosed(item.status) ? ` · ${c.closedLine(formatDate(item.closed_at!), item.closed_by_name ?? c.someone)}` : ` · ${c.waiting(daysBetween(item.created_at))}`}</span>,
          ]} />)}</RecordList>
        {more.button}
      </> : <EmptyState title={all.length ? c.emptyFiltered : c.empty} text={all.length ? c.emptyFilteredText : c.emptyText} />}
    </Panel>
    {creating && <ComplaintForm onClose={() => setCreating(false)} onSaved={load} />}
    {selected && <ComplaintDrawer complaint={selected} steps={steps.filter((step) => step.complaint_id === selected.id)} onClose={() => setOpenId(null)} onSaved={load}
      openStudent={(id) => { setOpenId(null); openStudent(id); }} />}
  </>;
}

// New complaint, or the details of an open one. Who reported it and when are set by the database.
function ComplaintForm({ complaint, onClose, onSaved, studentId }: { complaint?: Complaint; onClose: () => void; onSaved: () => void; studentId?: number }) {
  const t = useAppT();
  const c = t.complaints;
  const { school, students, save } = useData();
  return <FormModal title={complaint ? c.editTitle : c.newTitle} subtitle={complaint ? undefined : c.newSubtitle} submitLabel={t.common.save} onClose={onClose}
    initial={{ source: complaint?.source ?? "Parent", category: complaint?.category ?? "Autre", student: String(complaint?.student_id ?? studentId ?? ""), subject: complaint?.subject ?? "", details: complaint?.details ?? "" }}
    fields={[
      { key: "source", label: c.fSource, type: "select", required: true, options: COMPLAINT_SOURCES.map((value) => ({ value, label: c.sources[value] })) },
      { key: "category", label: c.fCategory, type: "select", required: true, options: COMPLAINT_CATEGORIES.map((value) => ({ value, label: c.categories[value] })) },
      { key: "student", label: c.fStudent, type: "select", full: true, options: [{ value: "", label: c.noStudent }, ...students.map((student) => ({ value: String(student.id), label: student.full_name }))] },
      { key: "subject", label: c.fSubject, required: true, full: true, placeholder: c.subjectPlaceholder },
      { key: "details", label: c.fDetails, type: "textarea", full: true, placeholder: c.detailsPlaceholder },
    ]}
    validate={(values) => ({ subject: values.subject.trim() && values.subject.trim().length < 3 ? c.subjectShort : values.subject.length > 120 ? c.subjectLong : "" })}
    onSubmit={async (values) => {
      const row = { source: values.source, category: values.category, student_id: values.student ? Number(values.student) : null, subject: values.subject.trim(), details: values.details.trim() || null };
      const ok = await save(() => (complaint ? supabase.from("complaints").update(row).eq("id", complaint.id) : supabase.from("complaints").insert({ ...row, school_id: school.id })), complaint ? c.updated : c.created);
      if (ok) onSaved();
      return ok;
    }} />;
}

// One complaint: what was reported, every follow-up in order, and the next step.
function ComplaintDrawer({ complaint, steps, onClose, onSaved, openStudent }: { complaint: Complaint; steps: Step[]; onClose: () => void; onSaved: () => void; openStudent: (id: number) => void }) {
  const t = useAppT();
  const c = t.complaints;
  const { studentById, save } = useData();
  const [editing, setEditing] = useState(false);
  const [stepping, setStepping] = useState(false);
  const closed = isClosed(complaint.status);
  const student = complaint.student_id ? studentById.get(complaint.student_id) : undefined;
  return <>
    <Drawer title={complaint.subject} eyebrow={c.drawer} onClose={onClose} actions={<>
      {!closed && <Button small variant="outline" icon="edit" onClick={() => setEditing(true)}>{t.common.edit}</Button>}
      <Button small icon={closed ? "arrow" : "plus"} onClick={() => setStepping(true)}>{closed ? c.reopen : c.addStep}</Button>
    </>}>
      <div className="drawer-section">
        <p><Badge tone={toneOf(complaint.status)} dot>{c.statuses[complaint.status]}</Badge> <Badge>{c.categories[complaint.category]}</Badge> <Badge>{c.sources[complaint.source]}</Badge></p>
        {complaint.student_id && <p>{c.fStudent} : {student ? <button className="text-button" onClick={() => openStudent(student.id)}>{student.full_name}</button> : c.deletedStudent}</p>}
        <p className="section-caption">{c.reported(formatDateTime(complaint.created_at), complaint.reported_by_name ?? c.someone)}</p>
        {complaint.details && <p className="complaint-details">{complaint.details}</p>}
        {closed && <p className="section-caption">{c.closedLine(formatDateTime(complaint.closed_at!), complaint.closed_by_name ?? c.someone)}</p>}
      </div>
      <div className="drawer-section complaint-steps">
        <h4>{c.steps}</h4>
        {steps.length ? steps.map((step) => <div className="note-row" key={step.id}>
          <span>{c.stepLine(formatDateTime(step.created_at), step.author_name ?? c.someone)}{step.new_status ? ` · ${c.statusMove(c.statuses[step.old_status as Status] ?? "", c.statuses[step.new_status as Status])}` : ""}</span>
          <p>{step.body}</p>
        </div>) : <p className="section-caption">{c.noSteps}</p>}
      </div>
    </Drawer>
    {editing && <ComplaintForm complaint={complaint} onClose={() => setEditing(false)} onSaved={onSaved} />}
    {stepping && <FormModal title={closed ? c.reopen : c.addStep} subtitle={complaint.subject} submitLabel={t.common.save} onClose={() => setStepping(false)}
      initial={{ body: "", status: closed ? "Ouvert" : complaint.status === "Ouvert" ? "En cours" : complaint.status }}
      fields={[
        { key: "body", label: closed ? c.fReopenReason : c.fStep, type: "textarea", required: true, full: true, placeholder: c.stepPlaceholder, hint: c.stepHint },
        { key: "status", label: c.fNewStatus, type: "select", required: true, full: true,
          options: (closed ? ["Ouvert", "En cours"] : COMPLAINT_STATUSES).map((value) => ({ value, label: value === complaint.status ? c.keepStatus(c.statuses[value]) : c.statuses[value] })) },
      ]}
      validate={(values) => ({ body: values.body.trim() && values.body.trim().length < 5 ? c.stepShort : "" })}
      onSubmit={async (values) => {
        const ok = await save(() => supabase.rpc("complaint_step", { p_complaint_id: complaint.id, p_body: values.body.trim(), p_status: values.status === complaint.status ? null : values.status }),
          isClosed(values.status) ? c.closedDone : c.stepSaved);
        if (ok) onSaved();
        return ok;
      }} />}
  </>;
}

// A student's complaints, in their record.
export function StudentComplaints({ studentId }: { studentId: number }) {
  const t = useAppT();
  const c = t.complaints;
  const [list, setList] = useState<Complaint[]>();
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => {
    void supabase.from("complaints").select("id, student_id, source, category, subject, details, status, created_at, reported_by_name, closed_at, closed_by_name").eq("student_id", studentId).order("created_at", { ascending: false })
      .then(({ data }) => setList((data as Complaint[] | null) ?? []));
  }, [studentId]);
  useEffect(load, [load]);
  if (!list) return null;
  return <div className="drawer-section">
    <div className="section-title-row"><h4>{c.title}</h4><Button small variant="outline" icon="plus" onClick={() => setCreating(true)}>{c.action}</Button></div>
    {list.length ? list.map((item) => <div className="note-row" key={item.id}>
      <span><Badge tone={toneOf(item.status)} dot>{c.statuses[item.status]}</Badge> {c.categories[item.category]} · {formatDate(item.created_at)}</span>
      <p>{item.subject}</p>
    </div>) : <p className="section-caption">{c.noneForStudent}</p>}
    {creating && <ComplaintForm studentId={studentId} onClose={() => setCreating(false)} onSaved={load} />}
  </div>;
}
