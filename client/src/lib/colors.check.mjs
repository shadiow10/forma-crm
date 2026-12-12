// node client/src/lib/colors.check.mjs — whatever three colours a director picks, text stays readable.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLASSTRA, contrast, formatColors, parseColors, shadeHexes } from "./colors.ts";

const steps = ["00", "40", "80", "c0", "ff"];
const all = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
const RED = "#b23a2b", PAID = "#1f6b4f";
let checked = 0;
for (const main of all) for (const accent of all) for (const background of ["#000000", "#ff0000", "#808080", "#f3ebdd", "#ffffff", "#c0ffff"]) {
  const s = shadeHexes({ main, accent, background });
  const at = JSON.stringify({ main, accent, background, s });
  const min = (a, b, least, what) => assert.ok(contrast(a, b) >= least, `${what} ${contrast(a, b).toFixed(2)} ${at}`);
  min(s.umber, s.sand, 12, "text on the page");
  min(s.umber, s.cream, 12, "text on a card");
  min(s.palm, s.sand, 5.4, "icons and links");
  min(s.sand, s.deep, 6.9, "text on a filled box");
  min(s["on-sun"], s.sun, 4.5, "text on the main button");
  min(s["sun-light"], s.deep, 4.5, "accent on a filled box");
  min(RED, s.sand, 4.5, "red on the page");
  min(PAID, s.sand, 4.5, "paid green on the page");
  checked++;
}
// index.css starts from Classtra's own shades: the same ones this file works out.
const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
for (const [name, value] of Object.entries(shadeHexes(CLASSTRA))) assert.equal(css.match(new RegExp(`\\s--${name}: ([^;]+);`))[1], value, `--${name} in index.css`);
assert.deepEqual(parseColors(formatColors(CLASSTRA)), CLASSTRA);
for (const bad of [null, undefined, "", "red", "#fff,#000,#fff", `${formatColors(CLASSTRA)};x`]) assert.equal(parseColors(bad), null);
console.log(`${checked} colour choices stay readable`);
