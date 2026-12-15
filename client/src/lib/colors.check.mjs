// node client/src/lib/colors.check.mjs — whatever three colours a director picks, text stays readable.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLASSTRA, contrast, formatColors, logoColors, parseColors, shadeHexes } from "./colors.ts";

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
// Colours read from a logo: pixels as RGBA.
const logo = (...parts) => parts.flatMap(([color, count, alpha = 255]) => Array.from({ length: count }, () => [...[1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)), alpha]).flat());
const hue = (color) => { const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)); return r >= g && r >= b ? "red" : g >= b ? "green" : "blue"; };
// Navy emblem and gold ring on white (a JPG), with black text: navy main, gold accent.
const navyGold = logoColors(logo(["#ffffff", 600], ["#000000", 100], ["#1d3c78", 200], ["#e0a91c", 80]));
assert.ok(navyGold && hue(navyGold.main) === "blue" && contrast(navyGold.main, "#ffffff") > 8 && contrast(navyGold.accent, "#000000") > 8, JSON.stringify(navyGold));
assert.ok(contrast(navyGold.background, "#ffffff") < 1.2, "pale background");
// Mostly yellow, a little dark green: the darker one is the main colour.
const yellowGreen = logoColors(logo(["#ffd400", 500], ["#0f5132", 120]));
assert.ok(yellowGreen && hue(yellowGreen.main) === "green", JSON.stringify(yellowGreen));
// Every colour given must be in the logo (within a few shades): nothing is made up.
const distance = (x, y) => Math.hypot(...[1, 3, 5].map((at) => parseInt(x.slice(at, at + 2), 16) - parseInt(y.slice(at, at + 2), 16)));
const inLogo = (found, ...colors) => [found.main, found.accent].every((color) => colors.some((real) => distance(color, real) <= 12));
assert.ok(inLogo(navyGold, "#1d3c78", "#e0a91c") && inLogo(yellowGreen, "#ffd400", "#0f5132"), JSON.stringify([navyGold, yellowGreen]));
// One hue only (red): no other hue is invented, the accent stays the logo's red. Transparent pixels are left out.
const red = logoColors(logo(["#c62828", 300], ["#00ff00", 900, 0]));
assert.ok(red && inLogo(red, "#c62828"), JSON.stringify(red));
// Two blues (navy and sky): both are kept as they are, not blended into a middle blue.
const blues = logoColors(logo(["#ffffff", 400], ["#14285a", 200], ["#4aa3df", 150]));
assert.ok(blues && blues.main !== blues.accent && inLogo(blues, "#14285a", "#4aa3df"), JSON.stringify(blues));
// Red and yellow with soft edges between them: the orange of the edges is not a colour of the logo.
const edges = logoColors(logo(["#ffffff", 400], ["#c62828", 250], ["#ffd400", 120], ["#d24a22", 6], ["#dd6a1e", 6], ["#e88c18", 6], ["#f2ae10", 6], ["#e2441c", 5], ["#f09a14", 5]));
assert.ok(edges && inLogo(edges, "#c62828", "#ffd400"), JSON.stringify(edges));
// Black and white, empty, all transparent: nothing to read.
for (const none of [logo(["#000000", 200], ["#ffffff", 200], ["#888888", 50]), [], logo(["#ff0000", 10, 0])]) assert.equal(logoColors(none), null);
console.log(`${checked} colour choices stay readable; logo colours read`);
