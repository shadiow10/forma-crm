// node client/src/lib/validate.check.mjs — checks what form fields accept and refuse.
import assert from "node:assert/strict";
import { checkEmail, checkName, checkPhone, checkText, checkWhole } from "./validate.ts";

for (const ok of ["Mahfoud Djalal", "Aït-Ahmed", "O'Brien", "محفوظ جلال", "Zoé M."]) assert.equal(checkName(ok), null, ok);
for (const bad of ["a", "'; DROP TABLE teachers; --", "<script>", "Ali 2", "-Ali", "x".repeat(81)]) assert.notEqual(checkName(bad), null, bad);

for (const ok of ["0560747930", "0555 12 34 56", "06.12.34.56.78", "07-12-34-56-78", "+213 555 12 34 56", "00213560747930", "021 12 34 56"]) assert.equal(checkPhone(ok), null, ok);
for (const bad of ["056074793", "05607479301", "0860747930", "abc", "0555 12 34 5x", "1' OR '1'='1"]) assert.equal(checkPhone(bad)?.kind, "phone", bad);

assert.equal(checkEmail("islem@example.com"), null);
for (const bad of ["islem", "a@b", "a b@c.com", "a@b.c" + "o".repeat(160)]) assert.notEqual(checkEmail(bad), null, bad);

assert.equal(checkWhole("2000"), null);
assert.equal(checkWhole("0"), null);
for (const bad of ["-1", "2.5", "1e5", "2 000", "abc", "1000000000"]) assert.equal(checkWhole(bad)?.kind, "whole", bad);
assert.equal(checkWhole("0", 1)?.kind, "whole");

assert.equal(checkText("developement web", 120), null);
assert.equal(checkText("x".repeat(121), 120)?.kind, "tooLong");
assert.equal(checkText("a\u0000b", 120)?.kind, "control");
console.log("validate: ok");
