import { useCallback, useEffect, useRef, useState } from "react";
import { useAppT } from "../appCopy";
import { friendlyError, useData } from "../data";
import { occurrencesOn } from "../lib/sessions";
import type { AttendanceStatus } from "../lib/queries";
import { fetchAll } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { Badge, Button, DAYS, EmptyState, Icon, PageHeader, Panel, downloadCSV, formatDate, initialsBadge, todayISO } from "../ui";
import { timeRange, useRoster } from "./Groups";
import { CardScanner } from "./StudentCard";
import { DateInput } from "../DateInput";
import { checkDate } from "../lib/validate";

// A card scanned up to this many minutes after the session starts counts as present; later, late.
const LATE_AFTER = 15;
const minutesSince = (date: string, time: string) => Math.floor((Date.now() - new Date(`${date}T${time.slice(0, 5)}`).getTime()) / 60000);

const CLASSES: Record<AttendanceStatus, string> = { P: "present", L: "late", A: "absent", E: "excused" };
const SYMBOLS: Record<AttendanceStatus, string> = { P: "✓", L: "~", A: "×", E: "E" };

export function Attendance({ initialGroupId, at }: { initialGroupId?: number; at?: { date: string; slot: number } }) {
  const t = useAppT();
  const a = t.attendance;
  const LABELS = a.labels as Record<AttendanceStatus, string>;
  const { groups, school, attendanceRate, notify, reload, blocked, studentById, enrollments, canEdit, ask, sessions, groupSessions, features, me } = useData();
  const [scanning, setScanning] = useState(false);
  const usable = groups.filter((group) => group.status !== "Annulé");
  const [groupId, setGroupId] = useState<number | undefined>(initialGroupId ?? usable[0]?.id);
  const [date, setDate] = useState(at?.date ?? todayISO());
  const [picked, setPicked] = useState(at?.slot ?? 0);
  const [marks, setMarks] = useState<Record<number, AttendanceStatus>>({});
  const [saving, setSaving] = useState<number | "all" | null>(null);
  const roster = useRoster(groupId);
  const group = groups.find((item) => item.id === groupId);
  // The group's sessions that day (0061): usually one; two with a catch-up class. Outside the timetable
  // a register can still be taken, as before (slot 0), unless an added session is what happens that day.
  // A teacher standing in for a colleague only has the session given to them.
  const own = !group || canEdit || group.teacher_id === me.teacher_id;
  const day = group ? occurrencesOn(date, [group], sessions).filter((item) => own || item.teacher_id === me.teacher_id) : [];
  const offTimetable = own && !day.some((item) => !item.slot) && (!day.length || groupSessions.some((item) => item.group_id === groupId && item.session_date === date && !item.slot));
  const slot = day.some((item) => item.slot === picked) || (picked === 0 && offTimetable) ? picked : day[0]?.slot ?? 0;
  const current = day.find((item) => item.slot === slot);
  const closed = !own && !current ? t.sessions.notYours : current?.cancelled ? t.sessions.cancelledNote : "";
  const bySlot = features.sessions ? { slot } : {}; // an older database has one session a day

  // Only the latest request counts: a slow answer for another group or date must not land on this one.
  const request = useRef(0);
  const loadMarks = useCallback(async () => {
    const mine = ++request.current;
    if (!groupId) return;
    const { data, error } = await supabase.from("attendance").select("student_id, status").match({ group_id: groupId, session_date: date, ...(features.sessions ? { slot } : {}) });
    if (mine !== request.current) return;
    if (error) return notify(friendlyError(error, t.errors), true);
    setMarks(Object.fromEntries((data ?? []).map((row) => [row.student_id, row.status as AttendanceStatus])));
  }, [groupId, date, slot, features.sessions, notify, t]);
  useEffect(() => { setMarks({}); void loadMarks(); }, [loadMarks]);

  // Optimistic: the roll call is the most repeated action, so the choice shows at once (well under
  // the 400 ms Doherty threshold) and is undone only if the server refuses it.
  const mark = async (studentIds: number[], status: AttendanceStatus) => {
    if (!groupId || closed || blocked()) return;
    const previous = Object.fromEntries(studentIds.map((id) => [id, marks[id]]));
    setMarks((prev) => ({ ...prev, ...Object.fromEntries(studentIds.map((id) => [id, status])) }));
    if (studentIds.length > 1) setSaving("all");
    const { error } = await supabase.from("attendance").upsert(studentIds.map((student_id) => ({ school_id: school.id, group_id: groupId, student_id, session_date: date, status, ...bySlot })));
    if (studentIds.length > 1) setSaving(null);
    if (error) {
      setMarks((prev) => {
        const next = { ...prev };
        for (const id of studentIds) if (next[id] === status) { if (previous[id]) next[id] = previous[id]; else delete next[id]; }
        return next;
      });
      return notify(friendlyError(error, t.errors), true);
    }
    void reload(); // refresh attendance rates
    return true;
  };

  // A mark set by mistake (the office; the database refuses a teacher). A session is "held" as long as
  // one mark is left, so the last one is asked about first.
  const erase = async (studentId: number) => {
    if (!groupId || blocked()) return;
    if (Object.keys(marks).length === 1 && !(await ask({ title: t.track.eraseLastTitle, text: t.track.eraseLastText, confirmLabel: t.track.erase, danger: true }))) return;
    const old = marks[studentId];
    setMarks((prev) => { const next = { ...prev }; delete next[studentId]; return next; });
    const { error } = await supabase.from("attendance").delete().match({ group_id: groupId, student_id: studentId, session_date: date, ...bySlot });
    if (error) {
      setMarks((prev) => (prev[studentId] ? prev : { ...prev, [studentId]: old }));
      return notify(friendlyError(error, t.errors), true);
    }
    void reload();
  };

  // A scanned card: present up to LATE_AFTER minutes after the start, late after that. A student
  // already marked keeps their mark (the teacher's choice, or an earlier scan, wins).
  const scan = async (studentId: number) => {
    const name = roster.find((student) => student.id === studentId)?.full_name ?? studentById.get(studentId)?.full_name ?? "?";
    if (!roster.some((student) => student.id === studentId)) return a.scanNotInGroup(name);
    if (marks[studentId]) return a.scanAlready(name, LABELS[marks[studentId]]);
    const start = current?.start_time ?? group?.start_time;
    const late = start ? minutesSince(date, start) : 0;
    const status: AttendanceStatus = late > LATE_AFTER ? "L" : "P";
    if (!(await mark([studentId], status))) return;
    return status === "L" ? a.scanLate(name, late) : a.scanPresent(name);
  };

  // Nobody is set absent by itself: opening an old session must not write anything. "Mark the
  // other X absent" does it, on a click.
  const isToday = date === todayISO();
  // Who was in the group that day (group_members_on, BACKEND-ISLEM.md). Until the database can say,
  // the enrolment date tells for whoever may read it; a teacher keeps the whole list.
  const [members, setMembers] = useState<Set<number> | null>(null);
  useEffect(() => {
    setMembers(null);
    if (!groupId || isToday) return;
    let live = true;
    void supabase.rpc("group_members_on", { p_group_id: groupId, p_day: date }).then(({ data, error }) => {
      if (live && !error && data) setMembers(new Set((data as { student_id: number }[]).map((row) => row.student_id)));
    });
    return () => { live = false; };
  }, [groupId, date, isToday]);
  const joinedAfter = (studentId: number) => {
    if (isToday) return false;
    if (members) return !members.has(studentId);
    const since = enrollments.filter((item) => item.student_id === studentId && item.group_id === groupId).map((item) => item.enrolled_on).sort()[0];
    return since !== undefined && since > date;
  };

  const exportSheet = async () => {
    if (!group) return;
    try {
      const all = await fetchAll<{ student_id: number; session_date: string; status: AttendanceStatus; slot?: number }>(
        () => supabase.from("attendance").select(features.sessions ? "student_id, session_date, status, slot" : "student_id, session_date, status").eq("group_id", group.id), ["session_date", ...(features.sessions ? ["slot"] : []), "student_id"]);
      // One column per session; a cancelled one has none.
      const cancelled = new Set(sessions.filter((item) => item.group_id === group.id && item.cancelled).map((item) => `${item.session_date}|${item.extra ? item.id : 0}`));
      const keyOf = (row: { session_date: string; slot?: number }) => `${row.session_date}|${row.slot ?? 0}`;
      const rows = all.filter((row) => !cancelled.has(keyOf(row)));
      const dates = [...new Set(rows.map(keyOf))];
      const byKey = new Map(rows.map((row) => [`${row.student_id}|${keyOf(row)}`, row.status]));
      downloadCSV(`${a.csvFile}-${group.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`, [
        [t.common.student, ...dates.map((day) => formatDate(day.split("|")[0])), a.csvRate],
        ...roster.map((student) => [student.full_name, ...dates.map((day) => { const status = byKey.get(`${student.id}|${day}`); return status ? LABELS[status] : ""; }), `${attendanceRate(student.id, group.id) ?? "—"}%`]),
      ]);
    } catch (error) {
      notify(friendlyError(error as { message: string }, t.errors), true);
    }
  };

  if (!usable.length) return <>
    <PageHeader eyebrow={a.eyebrow} title={a.title} description={a.shortDescription} />
    <Panel><EmptyState title={a.noGroups} text={a.noGroupsText} /></Panel>
  </>;

  const weekday = DAYS[new Date(`${date}T00:00:00`).getDay()];
  const counts = { P: 0, L: 0, A: 0, E: 0 } as Record<AttendanceStatus, number>;
  for (const student of roster) if (marks[student.id]) counts[marks[student.id]] += 1;
  const unmarked = roster.filter((student) => !marks[student.id]);
  const missing = unmarked.filter((student) => !joinedAfter(student.id)); // who can be set absent

  return <>
    <PageHeader eyebrow={a.eyebrow} title={a.title} description={a.description} actionLabel={a.action} actionIcon="download" onAction={exportSheet} />
    <div className="attendance-controls">
      <div><label htmlFor="attendance-group">{a.group}</label><select id="attendance-group" className="select" value={groupId} onChange={(event) => setGroupId(Number(event.target.value))}>{usable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      <div><label htmlFor="attendance-date">{a.date}</label><DateInput id="attendance-date" className="select" value={date} min="2000-01-01" max={todayISO()} placeholder={t.common.datePlaceholder} calendarLabel={t.common.openCalendar}
        onChange={(next) => { if (!checkDate(next, "2000-01-01", todayISO())) setDate(next); }} /></div>
      {day.length + Number(offTimetable) > 1 && <div><label htmlFor="attendance-slot">{t.sessions.pick}</label><select id="attendance-slot" className="select" value={slot} onChange={(event) => setPicked(Number(event.target.value))}>
        {offTimetable && <option value={0}>{t.common.noTime}</option>}
        {day.map((item) => <option key={item.key} value={item.slot}>{[timeRange(item, t.common.noTime), item.cancelled ? t.sessions.cancelled : item.slot ? t.sessions.extra : ""].filter(Boolean).join(" · ")}</option>)}</select></div>}
      <div className="attendance-legend">{(Object.keys(LABELS) as AttendanceStatus[]).map((status) => <span key={status}><i className={`presence ${CLASSES[status]}`}>{SYMBOLS[status]}</i> {LABELS[status]} · {counts[status]}</span>)}</div>
    </div>
    <Panel className="table-panel attendance-panel">
      <div className="attendance-head">
        <div><h3>{group?.name}</h3><p>{formatDate(date, "long")} · {t.common.students(roster.length)}{group && !group.days.includes(weekday) && !current ? a.warnDay(t.v.day[weekday]) : ""}</p></div>
        {roster.length > 0 && !closed && <Button icon="scan" onClick={() => (isToday ? setScanning(true) : notify(a.scanOnlyToday, true))}>{a.scanAction}</Button>}
        {unmarked.length > 0 && !closed && <Button variant="outline" icon="check" disabled={saving !== null} onClick={() => mark(unmarked.map((student) => student.id), "P")}>{a.markRest(unmarked.length)}</Button>}
        {missing.length > 0 && !closed && <Button variant="outline" icon="close" disabled={saving !== null} onClick={() => mark(missing.map((student) => student.id), "A")}>{a.markRestAbsent(missing.length)}</Button>}
        {roster.length > 0 && !unmarked.length && <Badge tone="success" dot>{a.complete}</Badge>}
      </div>
      {closed && <p className="archived-banner" role="status"><Icon name="warning" size={15} />{closed}</p>}
      {unmarked.length > missing.length && <p className="form-hint">{t.track.joinedLater(unmarked.length - missing.length)}</p>}
      {/* One block per student, with the four choices written out in full (validated). */}
      {roster.length ? <div className="roll-list">{roster.map((student) => {
        const rate = attendanceRate(student.id, groupId);
        return <div className="roll-card" key={student.id}>
          <div className="roll-who">{initialsBadge(student.full_name)}<div><strong>{student.full_name}</strong>
            <span>{marks[student.id] ? LABELS[marks[student.id]] : a.unmarked} · {a.colRate} : <b className={rate !== null && rate < 75 ? "text-danger" : ""}>{rate === null ? "—" : `${rate}%`}</b></span></div></div>
          <div className="roll-choices" role="group" aria-label={student.full_name}>{(Object.keys(LABELS) as AttendanceStatus[]).map((status) => <button type="button" key={status}
            className={`roll-choice ${CLASSES[status]} ${marks[student.id] === status ? "selected" : ""}`} aria-pressed={marks[student.id] === status}
            aria-label={`${student.full_name} : ${LABELS[status]}`} disabled={saving === "all" || Boolean(closed)}
            onClick={() => mark([student.id], status)}><span className="roll-symbol" aria-hidden="true">{SYMBOLS[status]}</span>{LABELS[status]}</button>)}
            {canEdit && !closed && marks[student.id] && <button type="button" className="text-button roll-erase" disabled={saving !== null} aria-label={t.track.eraseMark(student.full_name)} onClick={() => { void erase(student.id); }}>{t.track.erase}</button>}</div>
        </div>;
      })}</div> : <EmptyState title={a.emptyRoster} text={a.emptyRosterText} />}
    </Panel>
    <p className="form-hint"><Icon name="clock" size={13} /> {a.scanRule}</p>
    <p className="form-hint"><Icon name="lock" size={13} /> {a.hint}</p>
    {scanning && <CardScanner continuous title={a.scanTitle} hint={a.scanReady} onFound={scan} onClose={() => setScanning(false)} />}
  </>;
}
