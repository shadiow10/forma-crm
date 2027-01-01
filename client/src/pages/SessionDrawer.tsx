import { useState } from "react";
import type { GoTo } from "../auth";
import { useAppT } from "../appCopy";
import { useData } from "../data";
import { occurrencesOn, sessionClash } from "../lib/sessions";
import type { Occurrence } from "../lib/sessions";
import { sameRoom } from "../lib/rooms";
import { supabase } from "../lib/supabase";
import { Drawer, FormModal } from "../appUI";
import { Badge, Button, formatDate, formatTime, tint, todayISO } from "../ui";
import { DATE_RANGE } from "./forms";
import { timeRange } from "./Groups";

const blank = (value: string | undefined) => value?.trim() || null;

// The sessions of a day this person sees: a teacher standing in for a colleague sees that session of
// the group, not its others.
export function useOccurrences() {
  const { groups, sessions, canEdit, me } = useData();
  return (date: string) => occurrencesOn(date, groups, sessions)
    .filter((item) => canEdit || item.group.teacher_id === me.teacher_id || item.teacher_id === me.teacher_id);
}

// Add a session on top of the timetable, or change one: for that date only.
export function SessionForm({ item, onClose }: { item?: Occurrence; onClose: () => void }) {
  const t = useAppT();
  const s = t.sessions;
  const { groups, sessions, teachers, rooms, school, save } = useData();
  const open = groups.filter((group) => group.status !== "Annulé");
  const groupOf = (values: Record<string, string>) => item?.group ?? open.find((group) => String(group.id) === values.group);
  const first = open[0];
  const ofGroup = (id: string) => { const group = open.find((one) => String(one.id) === id); return { start_time: formatTime(group?.start_time ?? "09:00"), end_time: formatTime(group?.end_time ?? "11:00"), room: group?.room ?? "", teacher: String(group?.teacher_id ?? "") }; };
  const dated = !item || item.slot !== 0; // the timetable's own session keeps its date
  return <FormModal title={item ? s.formEdit : s.formNew} subtitle={item ? `${item.group.name} · ${formatDate(item.date, "long")}` : t.planning.title} submitLabel={item ? t.common.save : s.submitNew} onClose={onClose}
    initial={item ? { date: item.date, start_time: formatTime(item.start_time), end_time: formatTime(item.end_time), room: item.room ?? "", teacher: String(item.teacher_id ?? "") }
      : { group: String(first?.id ?? ""), date: todayISO(), ...ofGroup(String(first?.id ?? "")) }}
    derive={(key, values) => (key === "group" ? ofGroup(values.group) : {})}
    fields={(values) => {
      const group = groupOf(values);
      return [
        ...(item ? [] : [{ key: "group", label: s.fGroup, type: "select" as const, required: true, full: true, hint: s.newHint, options: open.map((one) => ({ value: String(one.id), label: one.name })) }]),
        ...(dated ? [{ key: "date", label: s.fDate, type: "date" as const, required: true, full: true, ...DATE_RANGE }] : []),
        { key: "start_time", label: t.groups.fStart, type: "time", required: true },
        { key: "end_time", label: t.groups.fEnd, type: "time", required: true, hint: item && item.slot === 0 ? s.editHint : undefined },
        // Left empty, the room and the teacher are the group's: "none" is offered only when it has none.
        rooms.length ? { key: "room", label: t.groups.fRoom, type: "select" as const, options: [...(group?.room ? [] : [{ value: "", label: t.rooms.none }]),
          ...[...new Set([...rooms.map((room) => room.name), ...(values.room ? [values.room] : [])])].map((name) => ({ value: name, label: name }))] }
          : { key: "room", label: t.groups.fRoom, placeholder: t.groups.fRoomPlaceholder },
        { key: "teacher", label: t.common.teacher, type: "select", options: [...(group?.teacher_id ? [] : [{ value: "", label: t.students.toAssign }]), ...teachers.map((teacher) => ({ value: String(teacher.id), label: teacher.full_name }))] },
      ];
    }}
    validate={(values) => {
      if (!values.start_time || !values.end_time) return {} as Record<string, string>;
      if (values.end_time <= values.start_time) return { end_time: t.groups.errEnd } as Record<string, string>;
      const day = occurrencesOn(dated ? values.date : item!.date, groups, sessions);
      const clash = (same: (other: Occurrence) => boolean) => { const other = sessionClash(day, item?.key ?? "", values.start_time, values.end_time, same); return other ? s.clash(other.group.name, timeRange(other, t.common.noTime)) : ""; };
      return {
        group: groupOf(values) ? "" : s.errGroup,
        room: values.room ? clash((other) => sameRoom(other.room, values.room)) : "",
        teacher: values.teacher ? clash((other) => String(other.teacher_id) === values.teacher) : "",
      } as Record<string, string>;
    }}
    onSubmit={(values) => {
      const group = groupOf(values)!;
      const row = { start_time: values.start_time, end_time: values.end_time, room: blank(values.room), teacher_id: values.teacher ? Number(values.teacher) : null };
      if (item?.slot === 0) { // only what differs from the group, so the rest keeps following it
        if (values.start_time === formatTime(group.start_time) && values.end_time === formatTime(group.end_time)) Object.assign(row, { start_time: null, end_time: null });
        if (row.room === group.room) row.room = null;
        if (row.teacher_id === group.teacher_id) row.teacher_id = null;
      }
      return save(() => item?.session ? supabase.from("sessions").update({ ...row, ...(item.slot ? { session_date: values.date } : {}) }).eq("id", item.session.id)
        : supabase.from("sessions").insert({ ...row, school_id: school.id, group_id: group.id, session_date: dated ? values.date : item!.date, extra: !item }), item ? s.edited : s.saved);
    }} />;
}

// One session of the timetable: what it is, and what can be done to it alone.
export function SessionDrawer({ item, onClose, openGroup, goTo }: { item: Occurrence; onClose: () => void; openGroup: (id: number) => void; goTo: GoTo }) {
  const t = useAppT();
  const s = t.sessions;
  const { teachers, courses, school, canEdit, features, save, ask, blocked } = useData();
  const [form, setForm] = useState<"edit" | "cancel" | null>(null);
  const { session, group } = item;
  const teacher = teachers.find((one) => one.id === item.teacher_id)?.full_name ?? (item.teacher_id ? "—" : t.common.unassigned);
  const setCancelled = (cancelled: boolean, reason: string | null) => save(() => session ? supabase.from("sessions").update({ cancelled, reason }).eq("id", session.id)
    : supabase.from("sessions").insert({ school_id: school.id, group_id: group.id, session_date: item.date, cancelled, reason }), cancelled ? s.cancelDone : s.restored);
  const remove = async () => {
    if (blocked() || !(await ask({ title: s.removeTitle, text: s.removeText, confirmLabel: t.common.del, danger: true }))) return;
    if (await save(() => supabase.from("sessions").delete().eq("id", session!.id), s.removed)) onClose();
  };
  const change = canEdit && features.sessions;
  return <>
    <Drawer title={group.name} eyebrow={s.drawer} onClose={onClose}>
      <div className="class-drawer-head">
        <span className="class-color-large" style={{ background: tint(group.color) }} />
        <div>
          {item.cancelled ? <Badge tone="danger" dot>{s.cancelled}</Badge> : item.slot !== 0 && <Badge tone="info" dot>{s.extra}</Badge>}
          <p>{formatDate(item.date, "long")} · {timeRange(item, t.common.noTime)}</p>
          <span>{[teacher, item.room || t.common.noRoom, courses.find((course) => course.id === group.course_id)?.name].filter(Boolean).join(" · ")}</span>
          {session?.reason && <p>{session.reason}</p>}
        </div>
      </div>
      <div className="drawer-section"><div className="drawer-actions vertical">
        {!item.cancelled && item.date <= todayISO() && <Button icon="check" onClick={() => { onClose(); goTo("attendance", group.id, { date: item.date, slot: item.slot }); }}>{t.groups.takeAttendance}</Button>}
        {change && !item.cancelled && <Button variant="outline" icon="edit" onClick={() => setForm("edit")}>{s.formEdit}</Button>}
        <Button variant="outline" icon="users" onClick={() => { onClose(); openGroup(group.id); }}>{s.openGroup}</Button>
        {change && (item.cancelled ? <Button variant="soft" icon="check" onClick={() => { void setCancelled(false, null); }}>{s.restore}</Button>
          : <Button variant="danger" icon="close" onClick={() => setForm("cancel")}>{s.cancel}</Button>)}
        {change && item.slot !== 0 && <Button variant="danger" icon="trash" onClick={() => { void remove(); }}>{s.remove}</Button>}
      </div></div>
    </Drawer>
    {form === "edit" && <SessionForm item={item} onClose={() => { setForm(null); }} />}
    {form === "cancel" && <FormModal title={s.cancelTitle} subtitle={`${group.name} · ${formatDate(item.date, "long")}`} submitLabel={s.cancel} onClose={() => setForm(null)} initial={{ reason: "" }}
      fields={[{ key: "reason", label: s.reason, full: true, placeholder: s.reasonPlaceholder, hint: s.cancelHint }]}
      onSubmit={(values) => setCancelled(true, blank(values.reason))} />}
  </>;
}
