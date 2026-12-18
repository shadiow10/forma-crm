import { useId } from "react";

// Classtra logo: a graduation cap on a browser window with an open book inside ("your school,
// online"), on a glossy navy tile. Master files: content and marketing/logo-final-B in the
// Classtra folder. The colours are fixed brand colours, not theme tokens, so the mark looks the
// same everywhere; the tile carries its own background, so it works on light and dark pages.

// App icon (header, footer, sidebar, sign-in pages). Gradient ids are made unique per instance
// because several logos can be on one page.
export const Mark = ({ size = 40 }: { size?: number; onDark?: boolean }) => {
  const id = useId().replace(/:/g, "");
  const tile = `ct-${id}`, cap = `cc-${id}`, page = `cp-${id}`, glow = `cg-${id}`;
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 256 256" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={tile} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#1D4F91" /><stop offset="1" stopColor="#0A1D38" /></linearGradient>
        <linearGradient id={cap} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F6B25C" /><stop offset="1" stopColor="#E88F21" /></linearGradient>
        <linearGradient id={page} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFFFF" /><stop offset="1" stopColor="#DCE6F3" /></linearGradient>
        <radialGradient id={glow} cx=".3" cy=".15" r=".8"><stop offset="0" stopColor="#fff" stopOpacity=".16" /><stop offset=".6" stopColor="#fff" stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="256" height="256" rx="60" fill={`url(#${tile})`} />
      <rect width="256" height="256" rx="60" fill={`url(#${glow})`} />
      <rect x="1.5" y="1.5" width="253" height="253" rx="58.5" fill="none" stroke="#fff" strokeOpacity=".10" strokeWidth="3" />
      <path d="M44 214 Q128 236 212 214" stroke="#000" strokeOpacity=".2" strokeWidth="10" fill="none" strokeLinecap="round" />
      <rect x="40" y="100" width="176" height="114" rx="18" fill={`url(#${page})`} />
      <path d="M58 100 H198 A18 18 0 0 1 216 118 V124 H40 V118 A18 18 0 0 1 58 100 Z" fill="#C9D7EA" />
      <circle cx="60" cy="112" r="5" fill="#B23A2B" />
      <circle cx="76" cy="112" r="5" fill="#E88F21" />
      <circle cx="92" cy="112" r="5" fill="#2E9E73" />
      <path fill="#102C51" d="M124 200 C112 190 94 186 76 188 V146 C94 144 112 148 124 158 Z" />
      <path fill="#1D4F91" d="M132 200 C144 190 162 186 180 188 V146 C162 144 144 148 132 158 Z" />
      <g transform="translate(0 -14)">
        <path fill="#B8691A" d="M96 92 V108 C96 120 160 120 160 108 V92 L128 106 Z" />
        <path fill={`url(#${cap})`} stroke="#F0A040" strokeWidth="8" strokeLinejoin="round" d="M128 46 L184 72 L128 98 L72 72 Z" />
        <path d="M180 74 V100" stroke="#E88F21" strokeWidth="6" strokeLinecap="round" />
        <circle cx="180" cy="107" r="7.5" fill="#2E9E73" />
      </g>
    </svg>
  );
};

// Icon + name. "row" for the nav, "stack" for the footer (icon above the name).
//   default → navy name (light backgrounds)
//   onDark  → white name (dark backgrounds); the icon is the same tile either way
// The name is a brand: it stays Latin, left to right.
export const Logo = ({ stacked = false, onDark = false, size }: { stacked?: boolean; onDark?: boolean; size?: number }) => (
  <span className={`logo classtra ${stacked ? "stack" : ""} ${onDark ? "on-dark" : ""}`}>
    <Mark size={size ?? (stacked ? 48 : 38)} />
    <span className="wm" dir="ltr">Classtra</span>
  </span>
);
