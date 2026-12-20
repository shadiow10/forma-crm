import { useCallback, useEffect, useState } from "react";
import { useAppT } from "../appCopy";
import { friendlyError, useData } from "../data";
import type { AttendanceStatus } from "../lib/queries";
import { fetchAll } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { Badge, Button, DAYS, EmptyState, Icon, PageHeader, Panel, downloadCSV, formatDate, initialsBadge, todayISO } from "../ui";
import { useRoster } from "./Groups";
import { CardScanner } from "./StudentCard";
import { DateInput } from "../DateInput";
import { checkDate } from "../lib/validate";

// A card scanned up to this many minutes after the session starts counts as present; later, late.
const LATE_AFTER = 15;
const minutesSince = (date: string, time: string) => Math.floor((Date.now() - new Date(`${date}T${time.slice(0, 5)}`).getTime()) / 60000);

const CLASSES: Record<AttendanceStatus, string> = { P: "present", L: "late", A: "absent", E: "excused" };
const SYMBOLS: Record<AttendanceStatus, string> = { P: "✓", L: "~", A: "×", E: "E" };

export function Attendance({ initialGroupId }: { initialGroupId?: number }) {
  const t = useAppT();
  const a = t.attendance;
  const LABELS = a.labels as Record<AttendanceStatus, string>;
  const { groups, school, attendanceRate, notify, reload, blocked, studentById } = useData();
  const [scanning, setScanning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const usable = groups.filter((group) => group.status !== "Annulé");
  const [groupId, setGroupId] = useState<number | undefined>(initialGroupId ?? usable[0]?.id);
  const [date, setDate] = useState(todayISO());
  const [marks, setMarks] = useState<Record<number, AttendanceStatus>>({});
  const [saving, setSaving] = useState<number | "all" | null>(null);
  const roster = useRoster(groupId);
  const group = groups.find((item) => item.id === groupId);

  const loadMarks = useCallback(async () => {
    if (!groupId) return;
    const { data, error } = await supabase.from("attendance").select("student_id, status").eq("group_id", groupId).eq("session_date", date);
    if (error) return notify(friendlyError(error, t.errors));
    setMarks(Object.fromEntries((data ?? []).map((row) => [row.student_id, row.status as AttendanceStatus])));
    setLoaded(true);
  }, [groupId, date, notify, t]);
  useEffect(() => { setMarks({}); setLoaded(false); void loadMarks(); }, [loadMarks]);

  // Optimistic: the roll call is the most repeated action, so the choice shows at once (well under
  // the 400 ms Doherty threshold) and is undone only if the server refuses it.
  const mark = async (studentIds: number[], status: AttendanceStatus) => {
    if (!groupId || blocked()) return;
    const previous = Object.fromEntries(studentIds.map((id) => [id, marks[id]]));
    setMarks((prev) => ({ ...prev, ...Object.fromEntries(studentIds.map((id) => [id, status])) }));
    if (studentIds.length > 1) setSaving("all");
    const { error } = await supabase.from("attendance").upsert(studentIds.map((student_id) => ({ school_id: school.id, group_id: groupId, student_id, session_date: date, status })));
    if (studentIds.length > 1) setSaving(null);
    if (error) {
      setMarks((prev) => {
        const next = { ...prev };
        for (const id of studentIds) if (next[id] === status) { if (previous[id]) next[id] = previous[id]; else delete next[id]; }
        return next;
      });
      return notify(friendlyError(error, t.errors));
    }
    void reload(); // refresh attendance rates
    return true;
  };

  // A scanned card: present up to LATE_AFTER minutes after the start, late after that. A student
  // already marked keeps their mark (the teacher's choice, or an earlier scan, wins).
  const scan = async (studentId: number) => {
    const name = roster.find((student) => student.id === studentId)?.full_name ?? studentById.get(studentId)?.full_name ?? "?";
    if (!roster.some((student) => student.id === studentId)) return a.scanNotInGroup(name);
    if (marks[studentId]) return a.scanAlready(name, LABELS[marks[studentId]]);
    const late = group?.start_time ? minutesSince(date, group.start_time) : 0;
    const status: AttendanceStatus = late > LATE_AFTER ? "L" : "P";
    if (!(await mark([studentId], status))) return;
    return status === "L" ? a.scanLate(name, late) : a.scanPresent(name);
  };

  // No scan and no mark: absent, once the session is over (a past day, or today after the end
  // time) and the roll was taken (at least one mark: a session nobody attended is left alone).
  const isToday = date === todayISO();
  const ended = !isToday || (group?.end_time ? minutesSince(date, group.end_time) >= 0 : false);
  const missing = roster.filter((student) => !marks[student.id]);
  const rollTaken = roster.some((student) => marks[student.id]);
  const autoKey = loaded && ended && rollTaken && missing.length ? `${groupId}|${date}|${missing.map((student) => student.id).join(",")}` : "";
  useEffect(() => {
    if (!autoKey) return;
    const ids = autoKey.split("|")[2].split(",").map(Number);
    void mark(ids, "A").then((ok) => { if (ok) notify(a.autoAbsent(ids.length)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoKey]);

  const exportSheet = async () => {
    if (!group) return;
    try {
      const rows = await fetchAll<{ student_id: number; session_date: string; status: AttendanceStatus }>(
        () => supabase.from("attendance").select("student_id, session_date, status").eq("group_id", group.id), ["session_date", "student_id"]);
      const dates = [...new Set(rows.map((row) => row.session_date))];
      const byKey = new Map(rows.map((row) => [`${row.student_id}|${row.session_date}`, row.status]));
      downloadCSV(`${a.csvFile}-${group.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`, [
        [t.common.student, ...dates.map((day) => formatDate(day)), a.csvRate],
        ...roster.map((student) => [student.full_name, ...dates.map((day) => { const status = byKey.get(`${student.id}|${day}`); return status ? LABELS[status] : ""; }), `${attendanceRate(student.id, group.id) ?? "—"}%`]),
      ]);
    } catch (error) {
      notify(friendlyError(error as { message: string }, t.errors));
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

  return <>
    <PageHeader eyebrow={a.eyebrow} title={a.title} description={a.description} actionLabel={a.action} actionIcon="download" onAction={exportSheet} />
    <div className="attendance-controls">
      <div><label htmlFor="attendance-group">{a.group}</label><select id="attendance-group" className="select" value={groupId} onChange={(event) => setGroupId(Number(event.target.value))}>{usable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      <div><label htmlFor="attendance-date">{a.date}</label><DateInput id="attendance-date" className="select" value={date} min="2000-01-01" max={todayISO()} placeholder={t.common.datePlaceholder} calendarLabel={t.common.openCalendar}
        onChange={(next) => { if (!checkDate(next, "2000-01-01", todayISO())) setDate(next); }} /></div>
      <div className="attendance-legend">{(Object.keys(LABELS) as AttendanceStatus[]).map((status) => <span key={status}><i className={`presence ${CLASSES[status]}`}>{SYMBOLS[status]}</i> {LABELS[status]} · {counts[status]}</span>)}</div>
    </div>
    <Panel className="table-panel attendance-panel">
      <div className="attendance-head">
        <div><h3>{group?.name}</h3><p>{formatDate(date, "long")} · {t.common.students(roster.length)}{group && !group.days.includes(weekday) ? a.warnDay(t.v.day[weekday]) : ""}</p></div>
        {roster.length > 0 && <Button icon="scan" onClick={() => (isToday ? setScanning(true) : notify(a.scanOnlyToday))}>{a.scanAction}</Button>}
        {unmarked.length > 0 && <Button variant="outline" icon="check" disabled={saving !== null} onClick={() => mark(unmarked.map((student) => student.id), "P")}>{a.markRest(unmarked.length)}</Button>}
        {unmarked.length > 0 && <Button variant="outline" icon="close" disabled={saving !== null} onClick={() => mark(unmarked.map((student) => student.id), "A")}>{a.markRestAbsent(unmarked.length)}</Button>}
        {roster.length > 0 && !unmarked.length && <Badge tone="success" dot>{a.complete}</Badge>}
      </div>
      {/* One block per student, with the four choices written out in full (validated). */}
      {roster.length ? <div className="roll-list">{roster.map((student) => {
        const rate = attendanceRate(student.id, groupId);
        return <div className="roll-card" key={student.id}>
          <div className="roll-who">{initialsBadge(student.full_name)}<div><strong>{student.full_name}</strong>
            <span>{marks[student.id] ? LABELS[marks[student.id]] : a.unmarked} · {a.colRate} : <b className={rate !== null && rate < 75 ? "text-danger" : ""}>{rate === null ? "—" : `${rate}%`}</b></span></div></div>
          <div className="roll-choices" role="group" aria-label={student.full_name}>{(Object.keys(LABELS) as AttendanceStatus[]).map((status) => <button type="button" key={status}
            className={`roll-choice ${CLASSES[status]} ${marks[student.id] === status ? "selected" : ""}`} aria-pressed={marks[student.id] === status}
            aria-label={`${student.full_name} : ${LABELS[status]}`} disabled={saving === "all"}
            onClick={() => mark([student.id], status)}><span className="roll-symbol" aria-hidden="true">{SYMBOLS[status]}</span>{LABELS[status]}</button>)}</div>
        </div>;
      })}</div> : <EmptyState title={a.emptyRoster} text={a.emptyRosterText} />}
    </Panel>
    <p className="form-hint"><Icon name="clock" size={13} /> {a.scanRule}</p>
    <p className="form-hint"><Icon name="lock" size={13} /> {a.hint}</p>
    {scanning && <CardScanner continuous title={a.scanTitle} hint={a.scanReady} onFound={scan} onClose={() => setScanning(false)} />}
  </>;
}
