// Syntax-checks the page's <script> inside SplitReceipt.js. A syntax error there shows a blank app.
const fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "SplitReceipt.js"), "utf8");
const a = src.indexOf("const HTML = String.raw`") + 24, b = src.indexOf("`;", a);
let n = 0, fail = 0;
for (const m of src.slice(a, b).matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  n++;
  try { new Function(m[1]); console.log("PASS page script " + n + " parses"); }
  catch (e) { fail++; console.log("FAIL page script " + n + ": " + e.message); }
}
if (!n) { console.log("FAIL no page script found"); fail++; }
process.exit(fail ? 1 : 0);
