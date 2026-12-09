import { useId } from "react";

// Clastra logo: a signing-pen nib (cap, body, breather hole, slit) beside the name. The hole and
// slit are cut out with a mask, so the nib sits cleanly on any background. Colours are the
// palette's (--p-*), so the logo follows the theme like the rest of the page.

function NibShape({ color }: { color: string }) {
  const id = useId().replace(/:/g, "");
  return <>
    <defs>
      <mask id={`nib-${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="64">
        <rect width="48" height="64" fill="#fff" />
        <circle cx="24" cy="34" r="5" fill="#000" />
        <rect x="22.75" y="37" width="2.5" height="27" fill="#000" />
      </mask>
    </defs>
    <g fill={color}>
      <rect x="15" y="0" width="18" height="8" rx="1.6" />
      <path mask={`url(#nib-${id})`} d="M12 12H36Q38.2 12 39 14L44.2 27.6Q45.3 30.6 43.6 33.3L25.6 61.8Q24 64 22.4 61.8L4.4 33.3Q2.7 30.6 3.8 27.6L9 14Q9.8 12 12 12Z" />
    </g>
  </>;
}

// The nib alone, no tile: the header and footer logo.
export const Nib = ({ size = 40, color = "var(--p-violet)" }: { size?: number; color?: string }) => (
  <svg className="mark nib" width={size * 0.75} height={size} viewBox="0 0 48 64" aria-hidden="true" focusable="false">
    <NibShape color={color} />
  </svg>
);

// App icon (sidebar, sign-in pages, favicon): the nib on a rounded square.
// Light backgrounds: white nib on deep purple. Dark ones: deep-purple nib on light purple.
export const Mark = ({ size = 40, onDark = false }: { size?: number; onDark?: boolean }) => (
  <svg className="mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <rect width="64" height="64" rx="15" fill={onDark ? "var(--p-violet)" : "var(--p-deep)"} />
    <g transform="translate(16 8.5) scale(0.73)"><NibShape color={onDark ? "var(--p-deep)" : "var(--p-white)"} /></g>
  </svg>
);

// Nib + name. "row" for the nav, "stack" for the footer (nib above the name).
//   default → light-purple nib, deep-purple name (white backgrounds)
//   onDark  → white nib, white name (deep-purple backgrounds)
// The name is a brand: it stays Latin, left to right.
export const Logo = ({ stacked = false, onDark = false, size }: { stacked?: boolean; onDark?: boolean; size?: number }) => (
  <span className={`logo clastra ${stacked ? "stack" : ""} ${onDark ? "on-dark" : ""}`}>
    <Nib size={size ?? (stacked ? 44 : 34)} color={onDark ? "var(--p-white)" : "var(--p-violet)"} />
    <span className="wm" dir="ltr">Clastra</span>
  </span>
);
