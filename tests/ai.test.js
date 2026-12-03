// Tests for parseAI(): reads Apple Intelligence's JSON reply from the Scan Receipt shortcut.
const fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "SplitReceipt.js"), "utf8");
const start = src.indexOf("function parseAI("), end = src.indexOf("// ─────────────────────────── WIDGET");
const parseAI = new Function(src.slice(start, end) + ";return parseAI")();

let fails = 0;
function check(name, ok) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) fails++; }

const plain = '{"store":"Corner Cafe","date":"2026-11-30","items":[{"name":"Dosa","qty":1,"price":12.99},{"name":"Lassi","qty":2,"price":9}],"tax":1.89,"tip":0,"total":23.88}';
let r = parseAI(plain);
check("plain JSON", r && r.items.length === 2 && r.total === 23.88 && r.date === "2026-11-30");
check("adds up → checked", r && r.checked === true);

r = parseAI("Here you go:\n```json\n" + plain + "\n```\nHope that helps!");
check("code fences and chatter", r && r.items.length === 2 && r.store === "Corner Cafe");

r = parseAI('{"items":[{"name":"Tea","qty":"1","price":"$4.50"}],"tax":"0.36","tip":null,"total":"4.86"}');
check("string numbers", r && r.items[0].price === 4.5 && r.tax === 0.36 && r.tip === 0 && r.checked);

r = parseAI('{"items":[{"name":"Refund","price":-3},{"name":"Free","price":0},{"name":"Soup","price":7}],"total":7}');
check("negative and zero prices dropped", r && r.items.length === 1 && r.items[0].name === "Soup");

r = parseAI('{"items":[{"name":"X","qty":999,"price":1}],"total":5,"date":"yesterday"}');
check("qty capped, bad date ignored, mismatch unchecked", r && r.items[0].qty === 50 && !r.date && !r.checked);

check("garbage → null", parseAI("Sorry, I can't read that.") === null && parseAI("{not json}") === null && parseAI('{"items":[]}') === null && parseAI(undefined) === null);

r = parseAI('{"store":"Shell","category":"Gas/fuel","items":[{"name":"Fuel","price":40}],"total":40}');
check("category kept", r && r.category === "Gas/fuel");

r = parseAI('{"items":[{"name":"Pizza","price":20},{"name":"Soda","price":3}],"tax":1.84,"discount":"5.00","total":19.84}');
check("discount read and counted in the check", r && r.discount === 5 && r.checked);

process.exit(fails ? 1 : 0);
