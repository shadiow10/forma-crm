// node client/src/lib/sessions.check.mjs — checks the sessions of a day: timetable, changes, extras.
import assert from "node:assert/strict";
import { occurrencesOn, sessionClash } from "./sessions.ts";

const group = (id, extra = {}) => ({ id, name: `G${id}`, status: "Ouvert", days: ["Lun"], start_time: "14:00:00", end_time: "16:00:00", room: "A1", teacher_id: 5, starts_on: "2026-03-01", ends_on: null, ...extra });
const session = (id, group_id, session_date, extra = {}) => ({ id, group_id, session_date, extra: false, start_time: null, end_time: null, room: null, teacher_id: null, cancelled: false, reason: null, ...extra });
const MONDAY = "2026-03-02";

assert.deepEqual(occurrencesOn(MONDAY, [group(1)], []).map((o) => [o.slot, o.start_time, o.room, o.cancelled]), [[0, "14:00:00", "A1", false]]);
assert.equal(occurrencesOn("2026-03-03", [group(1)], []).length, 0, "not a Tuesday group");
assert.equal(occurrencesOn("2026-02-23", [group(1)], []).length, 0, "before its first class");
assert.equal(occurrencesOn(MONDAY, [group(1, { status: "Annulé" })], []).length, 0);
assert.equal(occurrencesOn(MONDAY, [group(1)], [session(9, 1, MONDAY, { cancelled: true })])[0].cancelled, true, "cancelled that day only");
assert.equal(occurrencesOn("2026-03-09", [group(1)], [session(9, 1, MONDAY, { cancelled: true })])[0].cancelled, false);
assert.equal(occurrencesOn(MONDAY, [group(1)], [session(9, 1, MONDAY, { room: "B2", teacher_id: 6 })])[0].room, "B2");

const extra = session(10, 1, MONDAY, { extra: true, start_time: "09:00:00", end_time: "10:00:00" });
const day = occurrencesOn(MONDAY, [group(1), group(2, { room: "B2", teacher_id: 7 })], [extra]);
assert.deepEqual(day.map((o) => [o.group.id, o.slot]), [[1, 10], [1, 0], [2, 0]], "two sessions the same day, in order");
assert.equal(occurrencesOn("2026-03-03", [group(1)], [{ ...extra, session_date: "2026-03-03" }]).length, 1, "on a day without class");

const inA1 = (other) => other.room === "A1";
assert.equal(sessionClash(day, "new", "15:00", "17:00", inA1)?.slot, 0);
assert.equal(sessionClash(day, "new", "16:00", "17:00", inA1), undefined, "one ends when the other starts");
assert.equal(sessionClash(day, `1|${MONDAY}|0`, "15:00", "17:00", inA1), undefined, "never with itself");
assert.ok(sessionClash(day.map((o) => ({ ...o, end_time: null })), "new", "14:00", "17:00", inA1), "no end time: it still starts then");
assert.equal(sessionClash(day.map((o) => ({ ...o, cancelled: true })), "new", "15:00", "17:00", inA1), undefined, "a cancelled one frees the room");
console.log("sessions: ok");
