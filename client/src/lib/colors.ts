// A school's own colours (0035). The director picks three; every other shade is worked out here, so
// text stays readable whatever was picked. The result is written as CSS variables on <html>: the
// stylesheet's own values (Classtra's) come back as soon as they are removed.
// Red (unpaid, danger) and the green of "paid" are not part of it: they mean the same in every school.
export type SchoolColors = { main: string; accent: string; background: string };
export const CLASSTRA: SchoolColors = { main: "#1d4f91", accent: "#ffb703", background: "#eef3f9" }; // "Ocean"; index.css holds its shades

const SHAPE = /^#[0-9a-f]{6},#[0-9a-f]{6},#[0-9a-f]{6}$/;
export const parseColors = (stored: string | null | undefined): SchoolColors | null => {
  if (!stored || !SHAPE.test(stored)) return null;
  const [main, accent, background] = stored.split(",");
  return { main, accent, background };
};
export const formatColors = ({ main, accent, background }: SchoolColors) => [main, accent, background].join(",").toLowerCase();

type Rgb = number[];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const hex = (color: Rgb) => `#${color.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const mix = (from: Rgb, to: Rgb, share: number): Rgb => from.map((part, i) => Math.round(part + (to[i] - part) * share));
const BLACK = [0, 0, 0], WHITE = [255, 255, 255];
// WCAG luminance and contrast.
const luminance = (color: Rgb) => {
  const [r, g, b] = color.map((part) => { const v = part / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const contrast = (a: string, b: string) => ratio(rgb(a), rgb(b));
// The closest shade of a colour, on the way to black or white, that passes the test.
const shift = (color: Rgb, to: Rgb, passes: (shade: Rgb) => boolean) => {
  for (let share = 0; share < 1; share += 0.02) { const shade = mix(color, to, share); if (passes(shade)) return shade; }
  return to;
};

export const shades = (colors: SchoolColors) => {
  const main = rgb(colors.main);
  const sand = shift(rgb(colors.background), WHITE, (shade) => luminance(shade) >= 0.76); // the page stays light
  const cream = mix(sand, WHITE, 0.6);                                        // cards and fields
  const palm = shift(main, BLACK, (shade) => ratio(shade, sand) >= 5.4);      // icons and links, also on their own pale tint
  const deep = shift(main, BLACK, (shade) => ratio(shade, sand) >= 7);        // filled: current page, key figure
  const umber = shift(main, BLACK, (shade) => ratio(shade, sand) >= 12.5);    // text and borders
  const dark = ratio(umber, rgb(colors.accent)) >= ratio(cream, rgb(colors.accent));
  const onSun = dark ? umber : cream;                                         // text on the accent
  const sun = shift(rgb(colors.accent), dark ? WHITE : BLACK, (shade) => ratio(shade, onSun) >= 4.5);
  const sunLight = shift(sun, WHITE, (shade) => ratio(shade, deep) >= 4.5 && ratio(shade, palm) >= 3); // accent on a filled box
  return { sand, cream, palm, deep, umber, sun, "on-sun": onSun, "sun-light": sunLight };
};
export const shadeHexes = (colors: SchoolColors) => Object.fromEntries(Object.entries(shades(colors)).map(([name, color]) => [name, hex(color)])) as Record<keyof ReturnType<typeof shades>, string>;

const NAMES = ["sand", "cream", "palm", "deep", "umber", "sun", "on-sun", "sun-light"];
export const applyColors = (colors: SchoolColors | null) => {
  const { style } = document.documentElement;
  if (!colors) { for (const name of NAMES) { style.removeProperty(`--${name}`); style.removeProperty(`--${name}-rgb`); } return; }
  for (const [name, color] of Object.entries(shades(colors))) {
    style.setProperty(`--${name}`, hex(color));
    style.setProperty(`--${name}-rgb`, color.join(", "));
  }
};

// Remembered on the device, so the next visit opens in the school's colours before its data arrives.
const KEY = "classtra-colors-";
export const rememberedColors = (schoolId: number) => { try { return localStorage.getItem(KEY + schoolId); } catch { return null; } };
export const rememberColors = (schoolId: number, stored: string | null) => {
  try { if (stored) localStorage.setItem(KEY + schoolId, stored); else localStorage.removeItem(KEY + schoolId); } catch { /* private window */ }
};
