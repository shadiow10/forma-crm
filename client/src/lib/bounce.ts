// Springy end of scroll: past the top or bottom of the page, the content follows the wheel a
// little (harder the further it goes), then springs back with a small overshoot. Phones already
// do this on their own, so only the mouse wheel and trackpad are handled. Off for reduced motion.
const TARGETS = ".content-wrap, .lp > main";
const MAX = 90; // the furthest the content can be pulled, in px
const SPRING = "transform 0.6s cubic-bezier(0.34, 1.56, 0.64, 1)"; // overshoots, then settles

export function installScrollBounce() {
  if (typeof window === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let offset = 0;
  let timer: number | undefined;
  let el: HTMLElement | null = null;

  const set = (value: number, spring: boolean) => {
    if (!el) return;
    el.style.transition = spring ? SPRING : "none";
    el.style.transform = value ? `translate3d(0, ${value}px, 0)` : "";
  };
  const release = () => {
    set(0, true);
    offset = 0;
  };

  window.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    // Scrolling inside a pop-up, the sidebar or any inner scroll area: leave it alone.
    const from = event.target as Element | null;
    if (from?.closest(".drawer-layer, .sidebar, .nav-groups, .form-modal, [role='dialog'], [role='alertdialog']")) return;
    if (document.body.style.overflow === "hidden") return;

    const root = document.scrollingElement ?? document.documentElement;
    const atTop = root.scrollTop <= 0;
    const atBottom = Math.ceil(root.scrollTop + window.innerHeight) >= root.scrollHeight - 1;
    const pullingDown = event.deltaY < 0 && atTop; // content moves down
    const pullingUp = event.deltaY > 0 && atBottom; // content moves up
    if (!pullingDown && !pullingUp) {
      if (offset) release();
      return;
    }

    el = document.querySelector<HTMLElement>(TARGETS);
    if (!el) return;
    // Wheel in "lines" mode (Firefox) reports small numbers: scale them to pixels.
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const resistance = 1 - Math.min(Math.abs(offset) / MAX, 1);
    offset = Math.max(-MAX, Math.min(MAX, offset - delta * 0.35 * resistance));
    set(offset, false);
    window.clearTimeout(timer);
    timer = window.setTimeout(release, 110);
  }, { passive: true });
}
