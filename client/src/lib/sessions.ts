import type { Group, Session } from "./queries";

// The sessions of a day (0061): the timetable's own, with what was changed for that date only, then
// the ones added by hand.
export type Occurrence = { key: string; group: Group; session?: Session; date: string; slot: number; start_time: string | null; end_time: string | null; room: string | null; teacher_id: number | null; cancelled: boolean };

const WEEK = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"]; // as stored in groups.days
export const dayOf = (isoDate: string) => WEEK[new Date(`${isoDate}T00:00:00`).getDay()];

const occurrence = (group: Group, date: string, slot: number, session?: Session): Occurrence => ({
  key: `${group.id}|${date}|${slot}`, group, session, date, slot,
  start_time: session?.start_time ?? group.start_time, end_time: session?.start_time ? session.end_time : group.end_time,
  room: session?.room ?? group.room, teacher_id: session?.teacher_id ?? group.teacher_id, cancelled: session?.cancelled ?? false,
});

export function occurrencesOn(date: string, groups: Group[], sessions: Session[]): Occurrence[] {
  const day = dayOf(date);
  const rows = sessions.filter((session) => session.session_date === date);
  const list: Occurrence[] = [];
  for (const group of groups) {
    const mine = rows.filter((session) => session.group_id === group.id);
    const changed = mine.find((session) => !session.extra);
    const planned = group.status !== "Annulé" && group.days.includes(day) && (!group.starts_on || date >= group.starts_on) && (!group.ends_on || date <= group.ends_on);
    // Cancelled, then the timetable changed: still shown, or nobody could restore it.
    if (planned || changed?.cancelled) list.push(occurrence(group, date, 0, changed));
    for (const extra of mine) if (extra.extra) list.push(occurrence(group, date, extra.id, extra));
  }
  return list.sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.group.id - b.group.id);
}

// The first session of that day whose hours cross these ones, in the same room or with the same teacher.
// One without an end time clashes when it starts during these hours.
export function sessionClash(day: Occurrence[], key: string, start: string, end: string, same: (other: Occurrence) => boolean) {
  return day.find((other) => other.key !== key && !other.cancelled && other.start_time && same(other)
    && other.start_time.slice(0, 5) < end && (other.end_time ? start < other.end_time.slice(0, 5) : start <= other.start_time.slice(0, 5)));
}
