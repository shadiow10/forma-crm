// Springy end of scroll: past the top or bottom, the content follows the wheel a little (harder
// the further it goes), then springs back with a small overshoot. Works for the page itself and for
// the sidebar menu, each on its own. Phones already do this, so only the mouse wheel and trackpad
// are handled. Off for reduced motion.
const PAGE_CONTENT = ".content-wrap, .lp > main";
const INNER = ".nav-groups"; // inner scroll areas that bounce too: their children move
const MAX = 90; // the furthest the content can be pulled, in px
const SPRING = "transform 0.6s cubic-bezier(0.34, 1.56, 0.64, 1)"; // overshoots, then settles

export function installScrollBounce() {
  if (typeof window === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let offset = 0;
  let timer: number | undefined;
  let moving: HTMLElement[] = [];

  const set = (value: number, spring: boolean) => {
    for (const el of moving) {
      el.style.transition = spring ? SPRING : "none";
      el.style.transform = value ? `translate3d(0, ${value}px, 0)` : "";
    }
  };
  const release = () => {
    set(0, true);
    offset = 0;
  };

  window.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const from = event.target as Element | null;
    // Pop-ups keep their own scrolling.
    if (from?.closest(".drawer-layer, .form-modal, [role='dialog'], [role='alertdialog']")) return;
    if (document.body.style.overflow === "hidden") return;

    const inner = from?.closest<HTMLElement>(INNER) ?? null;
    if (!inner && from?.closest(".sidebar")) return; // the rest of the sidebar does not scroll
    const box = inner ?? (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
    const height = inner ? inner.clientHeight : window.innerHeight;
    if (inner && inner.scrollHeight <= inner.clientHeight + 1) return; // nothing to scroll there
    const atTop = box.scrollTop <= 0;
    const atBottom = Math.ceil(box.scrollTop + height) >= box.scrollHeight - 1;
    if (!(event.deltaY < 0 && atTop) && !(event.deltaY > 0 && atBottom)) {
      if (offset) release();
      return;
    }

    const targets = inner ? [...inner.children] as HTMLElement[] : [...document.querySelectorAll<HTMLElement>(PAGE_CONTENT)].slice(0, 1);
    if (!targets.length) return;
    if (offset && targets[0] !== moving[0]) release(); // switched area mid-bounce
    moving = targets;
    // Wheel in "lines" mode (Firefox) reports small numbers: scale them to pixels.
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const resistance = 1 - Math.min(Math.abs(offset) / MAX, 1);
    offset = Math.max(-MAX, Math.min(MAX, offset - delta * 0.35 * resistance));
    set(offset, false);
    window.clearTimeout(timer);
    timer = window.setTimeout(release, 110);
  }, { passive: true });
}
