// Tests for split(): turns a total and per-person weights into cents that add up exactly.
const fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "SplitReceipt.js"), "utf8");
const m = src.match(/function split\(total,ids,weights,payer\)\{[^\n]*\}/);
if (!m) { console.log("FAIL split() not found"); process.exit(1); }
const split = new Function(m[0] + "; return split;")();

let fails = 0;
const sumOf = o => Math.round(Object.values(o).reduce((a, b) => a + b, 0) * 100);
function check(name, ok) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) fails++; }

let r = split(10, [1, 2, 3], [1, 1, 1], 1);
check("equal thirds add up to the total", sumOf(r) === 1000);
check("payer gets the leftover cent", r[1] === 3.34 && r[2] === 3.33 && r[3] === 3.33);

r = split(12.5, [1, 2], [0, 0], 2);
check("all-zero weights split equally (tax-only total)", sumOf(r) === 1250 && r[1] === 6.25 && r[2] === 6.25);

r = split(42.77, [1, 2], [13.99, 28.78], 1);
check("weighted shares add up to the total", sumOf(r) === 4277);

r = split(5, [1, 2, 3], [2, 0, 3], 2);
check("someone with no items owes nothing", r[2] === 0 && sumOf(r) === 500);

process.exit(fails ? 1 : 0);
