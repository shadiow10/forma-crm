// What a form field may hold. Each check returns null when the value is fine, or the reason it is
// not, which FormModal turns into a message that shows the expected shape. Empty values are not
// checked here: "required" is FormModal's job.

export const LIMITS = { name: 80, text: 120, textarea: 2000, email: 160, address: 200, number: 100_000_000 } as const;

export type Problem =
  | { kind: "name" }
  | { kind: "phone" }
  | { kind: "email" }
  | { kind: "whole"; min: number; max: number }
  | { kind: "tooLong"; max: number }
  | { kind: "control" }
  | { kind: "date"; min: string; max: string };

// Letters of any script (Latin, Arabic…), with spaces, hyphens, apostrophes and dots between them.
const NAME = /^\p{L}[\p{L}\p{M} .'’-]*$/u;
// Algerian numbers, written with or without spaces, dots or dashes: a mobile is 0 + 5/6/7 + 8 digits,
// a landline 0 + 2/3/4 + 7 digits. +213 or 00213 may replace the leading 0.
const PHONE = /^(?:\+213|00213|0)(?:[567]\d{8}|[234]\d{7})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const checkName = (value: string, max: number = LIMITS.name): Problem | null =>
  value.length < 2 || !NAME.test(value) ? { kind: "name" } : value.length > max ? { kind: "tooLong", max } : null;

export const checkPhone = (value: string): Problem | null => (PHONE.test(value.replace(/[\s.\-()]/g, "")) ? null : { kind: "phone" });

export const checkEmail = (value: string): Problem | null =>
  !EMAIL.test(value) ? { kind: "email" } : value.length > LIMITS.email ? { kind: "tooLong", max: LIMITS.email } : null;

export const checkWhole = (value: string, min = 0, max: number = LIMITS.number): Problem | null =>
  /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max ? null : { kind: "whole", min, max };

export const checkText = (value: string, max: number): Problem | null =>
  CONTROL.test(value) ? { kind: "control" } : value.length > max ? { kind: "tooLong", max } : null;

// Dates are kept as ISO (yyyy-mm-dd) inside the app and typed as dd/mm/yyyy, whatever the browser's
// language. An unfinished date ("04/11") stays as typed, so it is refused here, never saved empty.
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isoToDmy = (iso: string) => (ISO_DATE.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);
// A real day: 31/02 or 30/13 are not.
export const isRealDate = (iso: string) => {
  if (!ISO_DATE.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
// Default limits; a field may narrow them (a date of birth or a payment is never in the future).
export const DATE_MIN = "1900-01-01";
export const DATE_MAX = "2100-12-31";
export const checkDate = (value: string, min: string = DATE_MIN, max: string = DATE_MAX): Problem | null =>
  isRealDate(value) && value >= min && value <= max ? null : { kind: "date", min, max };
