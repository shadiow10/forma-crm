import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAppT } from "./appCopy";
import { Button, COLORS, DAYS, Icon, formatDateTime } from "./ui";
import type { FieldDef, IconName, Option } from "./ui";
import { FILE_TYPES, fileProblem } from "./lib/files";
import { LIMITS, checkDate, checkEmail, checkName, checkPhone, checkText, checkWhole } from "./lib/validate";
import { DateInput } from "./DateInput";

// The pieces only the signed-in app uses. They live apart from ui.tsx so that the app copy
// they read is downloaded with the app, not with the landing page.
const optionValue = (option: Option) => (typeof option === "string" ? option : option.value);
const optionLabel = (option: Option) => (typeof option === "string" ? option : option.label);

export type Question = { title: string; text?: string; confirmLabel?: string; danger?: boolean; icon?: IconName };

// Long lists show 15 items, then 15 more per click on "Afficher plus". Only what is drawn is
// limited: the data is already loaded, so search and filters still look through everything.
const PAGE = 15;
export function useShowMore<T>(items: T[]) {
  const t = useAppT();
  const [limit, setLimit] = useState(PAGE);
  const left = items.length - limit;
  return {
    visible: left > 0 ? items.slice(0, limit) : items,
    button: left > 0 ? <div className="show-more"><Button variant="outline" icon="plus" onClick={() => setLimit((count) => count + PAGE)}>{t.common.showMore(left)}</Button></div> : null,
  };
}
// The same, where a hook can't be placed (a list drawn after an early return): the list, then its button.
export function ShowMore<T>({ items, children }: { items: T[]; children: (visible: T[]) => ReactNode }) {
  const more = useShowMore(items);
  return <>{children(more.visible)}{more.button}</>;
}

// A window takes the focus when it opens, keeps Tab inside, and gives the focus back when it closes.
// On a touch screen the focus goes to the window, not a field, so the keyboard does not jump up.
export function useDialog<T extends HTMLElement>(onEscape?: () => void) {
  const ref = useRef<T>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const before = document.activeElement as HTMLElement | null;
    const stops = () => [...box.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")]
      .filter((item) => item.tabIndex >= 0 && !(item as HTMLButtonElement).disabled && item.getClientRects().length > 0);
    box.tabIndex = -1; // a click on empty space keeps the focus in the window
    box.style.outline = "none";
    const field = window.matchMedia("(pointer: coarse)").matches ? undefined : stops().find((item) => item.matches(".field, .confirm-actions button"));
    (field ?? box).focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && escape.current) { event.stopPropagation(); escape.current(); return; }
      if (event.key !== "Tab" || event.defaultPrevented) return; // a window inside this one already answered
      const items = stops();
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], active = document.activeElement;
      if (event.shiftKey ? active === first || active === box : active === last) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    };
    box.addEventListener("keydown", onKey);
    return () => { box.removeEventListener("keydown", onKey); if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  return ref;
}

export function ConfirmDialog({ question, onAnswer }: { question: Question; onAnswer: (yes: boolean) => void }) {
  const t = useAppT();
  const box = useDialog<HTMLDivElement>(() => onAnswer(false));
  return <div className="drawer-layer confirm-layer" onClick={() => onAnswer(false)}>
    <div ref={box} className={`confirm-box${question.danger ? " danger" : ""}`} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(event) => event.stopPropagation()}>
      <span className="confirm-icon" style={{ background: question.danger ? "var(--p-red-deep)" : COLORS.tealLight, color: question.danger ? "var(--p-white)" : COLORS.teal }}>
        <Icon name={question.icon ?? (question.danger ? "trash" : "warning")} size={19} />
      </span>
      <h2 id="confirm-title">{question.title}</h2>
      {question.text && <p>{question.text}</p>}
      <div className="confirm-actions">
        <Button variant="outline" onClick={() => onAnswer(false)}>{t.common.cancel}</Button>
        <Button variant={question.danger ? "danger" : "primary"} onClick={() => onAnswer(true)}>{question.confirmLabel ?? t.common.confirm}</Button>
      </div>
    </div>
  </div>;
}

// Every typed value is checked by the kind of field it is in; selects and times are not typed.
const checkField = (field: FieldDef, value: string) => {
  if (field.type === "date") return checkDate(value, field.minDate, field.maxDate);
  if (field.type === "number") return checkWhole(value, field.min ?? 0, field.max);
  if (field.type === "email") return checkEmail(value);
  if (field.type === "tel") return checkPhone(value);
  if (field.name) return checkName(value);
  if (field.type === "textarea") return checkText(value, LIMITS.textarea);
  if (!field.type || field.type === "text") return checkText(value, LIMITS.text);
  return null;
};

export function FormModal({ title, subtitle, fields, initial, submitLabel, onClose, onSubmit, validate, derive, children }: {
  title: string; subtitle?: string; fields: FieldDef[] | ((values: Record<string, string>) => FieldDef[]); initial: Record<string, string>; submitLabel: string;
  onClose: () => void; onSubmit: (values: Record<string, string>, files: Record<string, File>) => Promise<boolean> | boolean;
  validate?: (values: Record<string, string>) => Record<string, string>;
  derive?: (key: string, values: Record<string, string>) => { [field: string]: string | undefined }; // other fields a change fills in
  children?: ReactNode; // shown under the fields, e.g. a history
}) {
  const t = useAppT();
  const box = useDialog<HTMLDivElement>();
  const [values, setValues] = useState<Record<string, string>>(initial);
  const visibleFields = typeof fields === "function" ? fields(values) : fields;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState(false);
  // The form closes only with Cancel, × or Escape, never by a click beside it. × and Escape ask
  // first when something was typed, so it is never lost by mistake.
  const [confirmClose, setConfirmClose] = useState(false);
  const dirty = Object.keys(files).length > 0 || Object.keys({ ...initial, ...values }).some((key) => (values[key] ?? "") !== (initial[key] ?? ""));
  const requestClose = () => { if (dirty) setConfirmClose(true); else onClose(); };
  const escape = useRef(() => {});
  escape.current = () => { if (confirmClose) setConfirmClose(false); else requestClose(); };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A question shown by the app above the form answers its own Escape.
      if (event.key !== "Escape" || [...document.querySelectorAll(".confirm-layer")].some((layer) => !layer.closest(".form-close-confirm-wrap"))) return;
      event.stopPropagation();
      escape.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const set = (key: string, value: string) => {
    const next = { ...values, [key]: value };
    const filled = (derive?.(key, next) ?? {}) as Record<string, string>;
    setValues({ ...next, ...filled });
    setErrors((prev) => ({ ...prev, ...Object.fromEntries([key, ...Object.keys(filled)].map((name) => [name, ""])) }));
  };
  const submit = async () => {
    const next: Record<string, string> = {};
    for (const field of visibleFields) {
      if (field.disabled) continue;
      if (field.type === "file") {
        const file = files[field.key];
        const problem = file ? await fileProblem(file) : null;
        if (field.required && !file) next[field.key] = t.common.fileRequired;
        else if (problem) next[field.key] = t.student[problem];
        continue;
      }
      const value = String(values[field.key] ?? "").trim();
      if (field.required && !value) next[field.key] = t.common.required;
      else if (value) {
        const problem = checkField(field, value);
        if (problem) next[field.key] = t.common.wrong(problem);
      }
    }
    Object.assign(next, validate?.(values) ?? {});
    if (Object.values(next).some(Boolean)) { setErrors(next); return; }
    setBusy(true);
    // Only the files of fields still shown: a proof picked before switching to cash is not sent.
    let ok = false;
    try { ok = await onSubmit(values, Object.fromEntries(visibleFields.filter((field) => field.type === "file" && files[field.key]).map((field) => [field.key, files[field.key]]))); }
    finally { setBusy(false); } // whatever happens, the window is never stuck on "Saving…"
    if (ok) onClose();
  };
  // Each label is tied to its field: read out by a screen reader, and a click on it goes to the field.
  const formId = useId();
  const idOf = (field: FieldDef) => `${formId}-${field.key}`;
  const isGroup = (field: FieldDef) => field.type === "days" || field.type === "checks"; // several buttons under one label
  const input = (field: FieldDef) => {
    const id = idOf(field);
    const value = values[field.key] ?? "";
    const invalid = Boolean(errors[field.key]) || undefined;
    if (field.type === "date") return <DateInput id={id} value={value} onChange={(next) => set(field.key, next)} min={field.minDate} max={field.maxDate} disabled={field.disabled} invalid={invalid}
      label={field.label} placeholder={t.common.datePlaceholder} calendarLabel={t.common.openCalendar} />;
    if (field.type === "select") return <select id={id} className="field" aria-invalid={invalid} disabled={field.disabled} value={value} onChange={(event) => set(field.key, event.target.value)}>{(field.options ?? []).map((option) => <option key={optionValue(option)} value={optionValue(option)}>{optionLabel(option)}</option>)}</select>;
    if (field.type === "file") return <label className="field file-field">
      <input id={id} type="file" accept={FILE_TYPES.join(",")} onChange={(event) => { const file = event.target.files?.[0]; setFiles((prev) => { const next = { ...prev }; if (file) next[field.key] = file; else delete next[field.key]; return next; }); setErrors((prev) => ({ ...prev, [field.key]: "" })); }} />
      <Icon name="upload" size={16} /><span>{files[field.key]?.name ?? field.placeholder ?? t.common.chooseFile}</span>
    </label>;
    if (field.type === "textarea") return <textarea id={id} className="field textarea" aria-invalid={invalid} value={value} onChange={(event) => set(field.key, event.target.value)} placeholder={field.placeholder} />;
    if (field.type === "days") {
      const selected = value ? value.split(",") : [];
      const toggle = (day: string) => set(field.key, DAYS.filter((d) => (d === day ? !selected.includes(d) : selected.includes(d))).join(","));
      return <div className="days-picker" role="group" aria-labelledby={`${id}-label`}>{DAYS.map((day) => <button type="button" key={day} className={selected.includes(day) ? "active" : ""} aria-pressed={selected.includes(day)} onClick={() => toggle(day)}>{t.v.day[day]}</button>)}</div>;
    }
    if (field.type === "checks") {
      const selected = value ? value.split(",") : [];
      const toggle = (item: string) => set(field.key, selected.includes(item) ? selected.filter((other) => other !== item).join(",") : [...selected, item].join(","));
      return <div className="check-list" role="group" aria-labelledby={`${id}-label`}>{(field.options ?? []).map((option) => <label key={optionValue(option)}>
        <input type="checkbox" checked={selected.includes(optionValue(option))} onChange={() => toggle(optionValue(option))} />{optionLabel(option)}
      </label>)}</div>;
    }
    return <input id={id} className="field" aria-invalid={invalid} disabled={field.disabled} type={field.type ?? "text"} min={field.type === "number" ? field.min ?? 0 : undefined} step={field.type === "number" ? 1 : undefined}
      autoComplete={field.type === "tel" ? "tel" : field.type === "email" ? "email" : undefined} value={value} onChange={(event) => set(field.key, event.target.value)} placeholder={field.placeholder} />;
  };
  return <div className="drawer-layer"><div ref={box} className="form-modal" role="dialog" aria-modal="true" aria-label={title}>
    <div className="form-modal-head"><div><span className="eyebrow">{subtitle || t.common.form}</span><h2>{title}</h2></div><button className="close-button" onClick={requestClose} aria-label={t.common.close}><Icon name="close" size={20} /></button></div>
    <div className="form-modal-body"><div className="form-modal-grid">{visibleFields.map((field) => <div className={`form-field ${field.full ? "full" : ""}`} key={field.key}>
      <label id={`${idOf(field)}-label`} htmlFor={isGroup(field) ? undefined : idOf(field)}>{field.label}{field.required && " *"}</label>
      {input(field)}
      {field.hint && <span className="field-hint">{field.hint}</span>}
      {errors[field.key] && <span className="field-error">{errors[field.key]}</span>}
    </div>)}</div>{children}</div>
    <div className="form-modal-foot"><Button variant="outline" onClick={onClose}>{t.common.cancel}</Button><Button icon="check" disabled={busy} onClick={submit}>{busy ? t.common.saving : submitLabel}</Button></div>
  </div>{confirmClose && <div className="form-close-confirm-wrap"><ConfirmDialog question={{ title: t.common.closeUnsaved, text: t.common.closeUnsavedText, confirmLabel: t.common.closeUnsavedYes, icon: "warning" }}
    onAnswer={(yes) => { setConfirmClose(false); if (yes) onClose(); }} /></div>}</div>;
}

// `actions`: small buttons shown right under the title, for what is done most often in this drawer.
export function Drawer({ title, eyebrow, actions, children, onClose, full = false }: { title: string; eyebrow?: string; actions?: ReactNode; children: ReactNode; onClose: () => void; full?: boolean }) {
  const t = useAppT();
  const box = useDialog<HTMLElement>();
  return <div className="drawer-layer" onClick={onClose}><aside ref={box} className={full ? "drawer full" : "drawer"} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}><div className="drawer-head"><div><span className="eyebrow">{eyebrow ?? t.common.detail}</span><h2>{title}</h2>{actions && <div className="drawer-head-actions">{actions}</div>}</div><button className="close-button" onClick={onClose} aria-label={t.common.close}><Icon name="close" size={20} /></button></div>{children}</aside></div>;
}



// "Added by Amina on 12 Dec 2026, 10:42 · Changed by Karim on …" (0054). Shows nothing for a record
// saved before that migration with no trace in the activity log.
export function StampLine({ stamp }: { stamp?: { created_at?: string | null; created_by_name?: string | null; updated_at?: string | null; updated_by_name?: string | null } | null }) {
  const c = useAppT().common;
  if (!stamp) return null;
  const parts = [
    stamp.created_by_name && stamp.created_at ? c.addedBy(stamp.created_by_name, formatDateTime(stamp.created_at)) : "",
    stamp.updated_by_name && stamp.updated_at ? c.changedBy(stamp.updated_by_name, formatDateTime(stamp.updated_at)) : "",
  ].filter(Boolean);
  return parts.length ? <p className="stamp-line">{parts.join(" · ")}</p> : null;
}
