import { useId, useState } from "react";
import { Icon } from "./icons";

// A search field with the app's own suggestion list, in place of the browser's <datalist> (drawn by
// the browser, black on some, unstyled everywhere). It filters as you type (any part of the label,
// accents and case ignored); ↑/↓ and Enter pick, Escape closes. Reusable for any search-and-pick.
export type PickerOption = { value: string; label: string };
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function SearchPicker({ options, query, onQuery, onPick, onEnter, placeholder, label, empty, max = 50 }: {
  options: PickerOption[]; query: string; onQuery: (text: string) => void; onPick: (option: PickerOption) => void;
  onEnter?: () => void; // Enter with the list closed (e.g. "Add" once a choice is made)
  placeholder?: string; label?: string; empty: string; max?: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const chosen = options.find((option) => option.label === query);
  const shown = (chosen ? options : options.filter((option) => { const text = fold(option.label); return words.every((word) => text.includes(word)); })).slice(0, max);
  const pick = (option: PickerOption) => { onPick(option); setOpen(false); };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (shown.length ? (index + step + shown.length) % shown.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && shown[active]) pick(shown[active]); else onEnter?.();
    } else if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
    }
  };
  return <div className="search-picker">
    <input className="field" type="search" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-label={label}
      aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined} placeholder={placeholder} value={query} autoComplete="off"
      onChange={(event) => { onQuery(event.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
    {open && <ul className="search-picker-list" id={`${id}-list`} role="listbox">
      {shown.length ? shown.map((option, index) => <li key={option.value} id={`${id}-${index}`} role="option" aria-selected={option.label === query}
        className={`${index === active ? "active" : ""}${option.label === query ? " selected" : ""}`}
        onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => pick(option)}>
        <span>{option.label}</span>{option.label === query && <Icon name="check" size={15} />}
      </li>) : <li className="search-picker-empty" role="option" aria-disabled="true" aria-selected="false">{empty}</li>}
    </ul>}
  </div>;
}
