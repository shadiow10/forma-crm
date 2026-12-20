import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { DATE_MAX, DATE_MIN, ISO_DATE, isoToDmy } from "./lib/validate";

// A date typed as dd/mm/yyyy whatever the browser's language (the browser's own date box follows
// the browser, so an English one asks mm/dd/yyyy). Slashes are added while typing; the calendar
// button still opens the browser's picker. onChange receives an ISO date (yyyy-mm-dd) once 8 digits
// are typed, and the text as typed before that, so an unfinished date can be refused, not lost.
const typed = (raw: string) => {
  const d = raw.replace(/\D/g, "").slice(0, 8);
  return d.length > 4 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
};
const toIso = (text: string) => {
  const d = text.replace(/\D/g, "");
  return d.length === 8 ? `${d.slice(4, 8)}-${d.slice(2, 4)}-${d.slice(0, 2)}` : text;
};

export function DateInput({ value, onChange, min = DATE_MIN, max = DATE_MAX, id, disabled, invalid, label, placeholder = "dd/mm/yyyy", calendarLabel, className = "field" }: {
  value: string; onChange: (value: string) => void; min?: string; max?: string; id?: string; disabled?: boolean; invalid?: boolean; label?: string; placeholder?: string; calendarLabel?: string; className?: string;
}) {
  const [draft, setDraft] = useState(isoToDmy(value));
  const sent = useRef(value);
  const picker = useRef<HTMLInputElement>(null);
  // A new value from outside (a reset, the calendar) replaces what is shown.
  useEffect(() => { if (value !== sent.current) { sent.current = value; setDraft(isoToDmy(value)); } }, [value]);
  const emit = (text: string) => { setDraft(text); const next = toIso(text); sent.current = next; onChange(next); };
  const openPicker = () => {
    const input = picker.current;
    if (!input) return;
    try { input.showPicker(); } catch { input.focus(); input.click(); }
  };
  return <span className="date-input" dir="ltr">
    <input id={id} className={className} inputMode="numeric" autoComplete="off" placeholder={placeholder} maxLength={10}
      value={draft} disabled={disabled} aria-invalid={invalid || undefined} aria-label={label}
      onChange={(event) => emit(typed(event.target.value))} />
    <button type="button" className="date-input-button" disabled={disabled} onClick={openPicker} aria-label={calendarLabel} title={calendarLabel} tabIndex={-1}><Icon name="calendar" size={16} /></button>
    <input ref={picker} type="date" className="date-input-picker" tabIndex={-1} aria-hidden="true" min={min} max={max}
      value={ISO_DATE.test(value) ? value : ""} onChange={(event) => { if (event.target.value) emit(isoToDmy(event.target.value)); }} />
  </span>;
}
