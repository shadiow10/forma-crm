// Click feel for every button on the site: it squeezes in while pressed, springs back with a small
// overshoot when released, and a light purple ring ripples out from its edge. Done with the Web
// Animations API so it never fights the buttons' own CSS (their transforms, shadows, transitions).
// Off for reduced motion and for disabled buttons.
const BUTTONS = "button, .button, .cl-btn, .lp-btn, [role='button'], [role='tab'], .nav-item, .bottom-nav a, a.settings-logout";
const SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";
const RING = "188, 166, 255"; // --p-violet

export function installPressEffect() {
  if (typeof window === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let pressed: HTMLElement | null = null;
  let squeeze: Animation | null = null;

  const isOff = (el: HTMLElement) =>
    (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";

  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const el = (event.target as Element | null)?.closest<HTMLElement>(BUTTONS);
    if (!el || isOff(el)) return;
    pressed = el;
    squeeze = el.animate([{ scale: "1" }, { scale: "0.94" }], { duration: 110, easing: "ease-out", fill: "forwards" });
  }, { passive: true });

  const release = () => {
    const el = pressed;
    if (!el) return;
    pressed = null;
    squeeze?.cancel();
    squeeze = null;
    el.animate([{ scale: "0.94" }, { scale: "1.04" }, { scale: "1" }], { duration: 420, easing: SPRING });
    el.animate(
      [
        { outline: `2px solid rgba(${RING}, 0.9)`, outlineOffset: "0px" },
        { outline: `2px solid rgba(${RING}, 0)`, outlineOffset: "9px" },
      ],
      { duration: 480, easing: "ease-out" },
    );
  };
  document.addEventListener("pointerup", release, { passive: true });
  document.addEventListener("pointercancel", release, { passive: true });
}
