import { useLayoutEffect, useRef } from "react";
import { usePage } from "./i18n";

// Kept in the main bundle (it is tiny) so the very first wait can show it too, before the app's own code arrives.

// What each page opens with, the dashboard aside (it has its own outline): buttons in its header (1 unless
// said), an intro that takes two lines on a phone (or everywhere), number cards, then a list or a grid of cards.
type Outline = { buttons?: number; long?: boolean | "always"; cards?: number; filters?: boolean; grid?: "class-cards" | "teacher-grid" | "class-cards short" };
const OUTLINES: Record<string, Outline> = {
  "/etudiants": { buttons: 3, long: true, cards: 4 },
  "/inscriptions": { cards: 4 },
  "/formations": { buttons: 2, long: true, grid: "class-cards short" },
  "/formateurs": { grid: "teacher-grid" },
  "/groupes": { cards: 4, grid: "class-cards" },
  "/planning": {},
  "/salles": { long: true, cards: 3, grid: "class-cards" },
  "/presences": { long: true, filters: true },
  "/paiements": { buttons: 2, long: true, cards: 5 },
  "/statistiques": { long: true, cards: 4 },
  "/certificats": {},
  "/reclamations": { long: "always", cards: 4 },
  "/parametres": { buttons: 0 },
};

const bars = (n: number, cls: string) => Array.from({ length: n }, (_, i) => <i key={i} className={`sk ${cls}`} />);
const panel = (rows: number) => <div className="panel">
  <div className="panel-header"><i className="sk sk-heading" /><i className="sk sk-link" /></div>
  {Array.from({ length: rows }, (_, i) => <div key={i} className="sk-row"><i className="sk sk-avatar" /><i className="sk sk-line" /></div>)}
</div>;

// First visit on this device (nothing cached yet): the outline of the app instead of a line of
// text, so the wait reads as progress and nothing jumps when the data arrives.
// The boxes (app-shell, sidebar, topbar, content-wrap, the grids…) carry the app's own classes: their place,
// columns and zoom come from the same rules as the real page, so the outline stays aligned at every size.
export function AppSkeleton({ label }: { label: string }) {
  const root = useRef<HTMLDivElement>(null);
  const page = usePage();
  useLayoutEffect(() => {
    const node = root.current!;
    shimmerOf(node);
    return () => handOver(node);
  }, []);
  const outline = OUTLINES[window.location.pathname.replace(/\/+$/, "")];
  return <div ref={root} className="app-shell app-skeleton" role="status" aria-busy="true" {...page}>
    <span className="sk-label">{label}</span>
    <div className="sidebar sk-side" aria-hidden="true">
      <i className="sk sk-logo" /><i className="sk sk-school" /><i className="sk sk-lang" />
      <div className="nav-groups">{[4, 6, 3].map((items) => <div key={items} className="nav-group"><i className="sk sk-section" />{bars(items, "sk-nav")}</div>)}</div>
    </div>
    <div className="main-area sk-main" aria-hidden="true">
      <div className="topbar">
        <div className="topbar-left"><i className="sk sk-crumb" /></div>
        <div className="topbar-right"><i className="sk sk-search" /><i className="sk sk-account" /></div>
      </div>
      <div className="content-wrap">{outline ? <>
        <div className="page-header">
          <i className="sk sk-date" /><i className="sk sk-title" /><i className={`sk sk-text ${outline.long === "always" ? "long always" : outline.long ? "long" : ""}`} />
          <div className="page-actions">{bars(outline.buttons ?? 1, "sk-action")}</div>
        </div>
        {outline.cards && <div className={`metrics-grid ${outline.cards === 5 ? "finance-metrics five" : "metrics-grid-4"}`}>{bars(outline.cards, "sk-card")}</div>}
        {outline.filters && <i className="sk sk-filters" />}
        {outline.grid
          ? <div className={outline.grid}>{bars(outline.grid === "teacher-grid" ? 3 : 4, "sk-tile")}</div>
          : <div className="panel sk-list"><i className="sk sk-tools" />{bars(6, "sk-record")}</div>}
      </> : <>
        <div className="page-header"><i className="sk sk-date" /><i className="sk sk-text" /></div>
        <div className="home-tasks"><i className="sk sk-question" /><div className="task-grid">{bars(4, "sk-task")}</div></div>
        <div className="metrics-grid home-metrics">{bars(3, "sk-card")}</div>
        <div className="home-today">{panel(1)}</div>
        <div className="dashboard-grid home-pair">{panel(2)}{panel(5)}</div>
      </>}</div>
    </div>
  </div>;
}

// ── The shimmer reveals the page ──
// One bright line runs down the screen: --sweep, animated in index.css. When the app replaces the skeleton, a copy
// stays on top of it and the same --sweep wipes it away, so the page appears just behind the line.

// Every skeleton on the page's one clock: one that replaces another, or the copy, carries on mid-pass.
const shimmerOf = (node: Element) => {
  const [shimmer] = node.getAnimations();
  if (shimmer) shimmer.startTime = 0;
  return shimmer;
};

// Runs just before React removes the skeleton. What replaced it is known once React is done, still before the next paint.
function handOver(skeleton: HTMLElement) {
  const scrolled = window.scrollY;
  const cover = skeleton.cloneNode(true) as HTMLElement;
  queueMicrotask(() => {
    // Only the app itself is revealed: not an error, a login page, or the next skeleton.
    if (skeleton.isConnected || !document.querySelector(".app-shell:not(.app-skeleton)")) return;
    cover.querySelector(".sk-label")?.remove();
    cover.removeAttribute("role");
    cover.removeAttribute("aria-busy");
    cover.setAttribute("aria-hidden", "true");
    cover.classList.add("sk-cover");
    document.body.append(cover);
    cover.scrollTop = scrolled;
    if (!shimmerOf(cover)) return cover.remove(); // no shimmer (reduced motion): the page simply shows, as before
    // The line is back at the top: this pass uncovers the page, and the next time it is done.
    cover.addEventListener("animationiteration", () => {
      if (cover.classList.contains("sk-reveal")) cover.remove();
      else cover.classList.add("sk-reveal");
    });
  });
}
