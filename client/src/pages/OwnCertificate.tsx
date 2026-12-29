import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useAppT } from "../appCopy";
import { useData } from "../data";
import { supabase } from "../lib/supabase";
import { Button, Icon, variants } from "../ui";
import { BUCKET, shrinkImage } from "./StudentCard";

// The school's own certificate: a picture it uploads, with the student's details printed on top.
//
// Stored as <school>/0/certificate-<time>-<layout>.jpg in the private bucket, beside the logo (0032).
// The bucket only takes pictures and PDFs, so where the texts go is written in the file's name: no
// column and no migration. Saving a new layout stores the same picture under a new name, then
// removes the old one; the newest file is the one in use.
const FIELDS = ["name", "course", "date", "number"] as const;
export type CertField = (typeof FIELDS)[number];
type Spot = { on: boolean; x: number; y: number; size: number }; // all in % of the picture; size: of its width
type Layout = { spots: Record<CertField, Spot>; color: string };
type Design = { path: string; blob: Blob; url: string; layout: Layout };

const DEFAULT: Layout = {
  spots: {
    name: { on: true, x: 50, y: 46, size: 5.2 },
    course: { on: true, x: 50, y: 60, size: 3 },
    date: { on: true, x: 22, y: 86, size: 1.6 },
    number: { on: true, x: 78, y: 86, size: 1.6 },
  },
  color: "#102c51",
};
const clamp = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, value)) * 10) / 10;

const fileName = ({ spots, color }: Layout) =>
  `certificate-${Date.now()}-${FIELDS.map((key) => [spots[key].on ? 1 : 0, ...[spots[key].x, spots[key].y, spots[key].size].map((n) => Math.round(n * 10))].join(".")).join("_")}-${color.slice(1)}.jpg`;
const FILE = /^certificate-(\d+)-((?:[01]\.\d+\.\d+\.\d+_?){4})-([0-9a-f]{6})\.jpg$/;
const readLayout = (name: string): Layout | null => {
  const match = FILE.exec(name);
  if (!match) return null;
  const parts = match[2].split("_").map((part) => part.split(".").map(Number));
  const spots = Object.fromEntries(FIELDS.map((key, i) => [key, { on: parts[i][0] === 1, x: parts[i][1] / 10, y: parts[i][2] / 10, size: parts[i][3] / 10 }]));
  return { spots: spots as Record<CertField, Spot>, color: `#${match[3]}` };
};

// `design`: undefined while loading, null when the school has none.
export function useOwnCertificate() {
  const t = useAppT();
  const c = t.certificates;
  const { school, notify, blocked } = useData();
  const [design, setDesign] = useState<Design | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const folder = `${school.id}/0`;
  const store = () => supabase.storage.from(BUCKET);
  const url = design?.url;
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data } = await store().list(folder, { search: "certificate-", limit: 100 });
      const name = (data ?? []).map((file) => file.name).filter((item) => FILE.test(item)).sort().pop();
      const file = name ? (await store().download(`${folder}/${name}`)).data : null;
      if (!live) return;
      setDesign(name && file ? { path: `${folder}/${name}`, blob: file, url: URL.createObjectURL(file), layout: readLayout(name)! } : null);
    })().catch(() => { if (live) setDesign(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder]);

  const put = async (blob: Blob, layout: Layout, done: string) => {
    const path = `${folder}/${fileName(layout)}`;
    const { error } = await store().upload(path, blob, { contentType: "image/jpeg" });
    if (error) { notify(c.ownBad, true); return false; }
    if (design) await store().remove([design.path]);
    setDesign({ path, blob, url: URL.createObjectURL(blob), layout });
    notify(done);
    return true;
  };
  const run = async (work: () => Promise<boolean>) => {
    if (blocked()) return false;
    setBusy(true);
    try { return await work(); } catch { notify(c.ownBad, true); return false; } finally { setBusy(false); }
  };
  return {
    design, busy,
    // 2400 px on the long side: sharp on an A4 sheet, well under the bucket's 5 MB.
    upload: (file: File) => run(async () => {
      if (!["image/png", "image/jpeg"].includes(file.type)) { notify(c.ownBad, true); return false; }
      return put(await shrinkImage(file, 2400, "image/jpeg"), design?.layout ?? DEFAULT, c.ownSaved);
    }),
    saveLayout: (layout: Layout) => run(async () => (design ? put(design.blob, layout, c.ownPlaced) : false)),
    remove: () => run(async () => {
      if (!design) return false;
      const { error } = await store().remove([design.path]);
      if (error) { notify(c.ownBad, true); return false; }
      setDesign(null);
      notify(c.ownRemoved);
      return true;
    }),
  };
}

type Values = Record<CertField, string>;

// The picture with its texts. Sizes follow the sheet's width (cqw), so screen and paper match.
function Sheet({ url, layout, values, onMove, onRatio }: { url: string; layout: Layout; values: Values; onMove?: (key: CertField, x: number, y: number) => void; onRatio?: (ratio: number) => void }) {
  const t = useAppT();
  const sheet = useRef<HTMLDivElement>(null);
  const grab = useRef<{ dx: number; dy: number } | null>(null);
  const at = (event: PointerEvent) => {
    const box = sheet.current!.getBoundingClientRect();
    return { x: ((event.clientX - box.left) / box.width) * 100, y: ((event.clientY - box.top) / box.height) * 100 };
  };
  const drag = (key: CertField, spot: Spot) => onMove ? {
    tabIndex: 0, role: "group", "aria-label": `${t.certificates.ownFields[key]} — ${t.certificates.ownMove}`,
    onPointerDown: (event: PointerEvent<HTMLSpanElement>) => {
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      const p = at(event);
      grab.current = { dx: spot.x - p.x, dy: spot.y - p.y };
    },
    onPointerMove: (event: PointerEvent) => {
      if (!grab.current) return;
      const p = at(event);
      onMove(key, p.x + grab.current.dx, p.y + grab.current.dy);
    },
    onPointerUp: () => { grab.current = null; },
    onPointerCancel: () => { grab.current = null; },
    onKeyDown: (event: KeyboardEvent) => {
      const step = ({ ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0], ArrowUp: [0, -0.5], ArrowDown: [0, 0.5] } as Record<string, [number, number]>)[event.key];
      if (!step) return;
      event.preventDefault();
      onMove(key, spot.x + step[0], spot.y + step[1]);
    },
  } : {};
  return <div ref={sheet} className={`own-cert ${onMove ? "placing" : ""}`} style={{ color: layout.color }}>
    <img src={url} alt="" draggable={false} onLoad={(event) => onRatio?.(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)} />
    {FIELDS.filter((key) => layout.spots[key].on).map((key) => {
      const spot = layout.spots[key];
      return <span key={key} dir="auto" className={`own-cert-text ${key}`} style={{ left: `${spot.x}%`, top: `${spot.y}%`, fontSize: `${spot.size}cqw` }} {...drag(key, spot)}>{values[key]}</span>;
    })}
  </div>;
}

export function OwnCertificate({ own, values, canEdit }: { own: ReturnType<typeof useOwnCertificate>; values: Values; canEdit: boolean }) {
  const t = useAppT();
  const c = t.certificates;
  const { ask } = useData();
  const { design, busy } = own;
  const [draft, setDraft] = useState<Layout | null>(null); // not null: placing the texts
  const [ratio, setRatio] = useState(1.414);

  const picker = (label: string, primary: boolean) => <label className={`button ${primary ? "button-primary" : "button-outline"}`} style={{ ...(primary ? variants.primary : variants.outline), cursor: "pointer", opacity: busy ? 0.5 : 1 }}>
    <Icon name="upload" size={15} />{busy ? t.common.saving : label}
    <input type="file" hidden accept="image/png,image/jpeg" disabled={busy} onChange={async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file && await own.upload(file)) setDraft(design?.layout ?? DEFAULT);
    }} />
  </label>;

  if (design === undefined) return <p className="form-hint">{t.common.loading}</p>;
  if (!design) return <div className="own-cert-empty">
    <Icon name="upload" size={26} />
    <strong>{c.ownEmpty}</strong>
    <p>{canEdit ? c.ownEmptyText : c.ownAskDirector}</p>
    {canEdit && picker(c.ownAdd, true)}
  </div>;

  const layout = draft ?? design.layout;
  const change = (key: CertField, part: Partial<Spot>) => setDraft((now) => now && { ...now, spots: { ...now.spots, [key]: { ...now.spots[key], ...part } } });
  return <>
    <Sheet url={design.url} layout={layout} values={values} onRatio={setRatio}
      onMove={draft ? (key, x, y) => change(key, { x: clamp(x, 0, 100), y: clamp(y, 0, 100) }) : undefined} />
    {canEdit && (draft ? <div className="own-cert-tools">
      <p className="form-hint">{c.ownPlaceHint}</p>
      {FIELDS.map((key) => {
        const spot = draft.spots[key];
        return <div className="own-cert-row" key={key}>
          <label><input type="checkbox" checked={spot.on} onChange={(event) => change(key, { on: event.target.checked })} />{c.ownFields[key]}</label>
          <div role="group" aria-label={c.ownSize}>
            <button type="button" disabled={!spot.on} aria-label={`${c.ownFields[key]} : ${c.ownSmaller}`} onClick={() => change(key, { size: clamp(spot.size - 0.2, 0.8, 14) })}>A−</button>
            <button type="button" disabled={!spot.on} aria-label={`${c.ownFields[key]} : ${c.ownBigger}`} onClick={() => change(key, { size: clamp(spot.size + 0.2, 0.8, 14) })}>A+</button>
          </div>
        </div>;
      })}
      <div className="own-cert-row"><label>{c.ownColor}<input type="color" value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value.toLowerCase() })} /></label></div>
      <div className="own-cert-actions">
        <Button variant="outline" disabled={busy} onClick={() => setDraft(null)}>{t.common.cancel}</Button>
        <Button icon="check" disabled={busy} onClick={async () => { if (await own.saveLayout(draft)) setDraft(null); }}>{busy ? t.common.saving : t.common.save}</Button>
      </div>
    </div> : <div className="own-cert-actions">
      <Button variant="outline" icon="edit" disabled={busy} onClick={() => setDraft(design.layout)}>{c.ownPlace}</Button>
      {picker(c.ownChange, false)}
      <Button variant="danger" icon="trash" disabled={busy} onClick={async () => { if (await ask({ title: c.ownRemoveAsk, text: c.ownRemoveText, confirmLabel: t.common.del, danger: true })) await own.remove(); }}>{t.common.del}</Button>
    </div>)}
    {/* The printed copy: alone on one A4 sheet, turned the way the picture is. */}
    {createPortal(<div className="print-cert" style={{ ["--ratio" as string]: ratio }}>
      <style>{`@page { size: A4 ${ratio >= 1 ? "landscape" : "portrait"}; margin: 0; }`}</style>
      <Sheet url={design.url} layout={layout} values={values} />
    </div>, document.body)}
  </>;
}
