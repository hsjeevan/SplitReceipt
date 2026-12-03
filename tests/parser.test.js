// Run with: node tests/parser.test.js
// Pulls parseReceipt() out of SplitReceipt.js and checks it against made-up receipts
// shaped like Apple Live Text output (names and prices often come out in separate columns).
const fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "SplitReceipt.js"), "utf8");
const start = src.indexOf("const MONEY ="), end = src.indexOf("// ─────────────────────────── WIDGET");
const { parseReceipt, receiptDate, tidy } = new Function(src.slice(start, end) + ";return { parseReceipt, receiptDate, tidy }")();

const cases = [
  { name: "same-line items with tip",
    text: "Luigi Pizza\nMargherita 14.00\nGarlic Knots 6.50\nCoke 2.50\nSubtotal 23.00\nTax 2.07\nTip 4.00\nTotal 29.07",
    want: { total: 29.07, tax: 2.07, tip: 4, items: 3, sum: 23 } },
  { name: "column layout (names, then prices)",
    text: "Corner Cafe\n123 Main St\nServer: Sam\n1 Masala Dosa\n1\nIdly Sambar\n1 Mango Lassi\n$12.99\n$9.50\n$4.50\nSubtotal\nTax\nTotal\n$26.99\n$1.89\n$28.88\nVISA CREDIT",
    want: { total: 28.88, tax: 1.89, tip: 0, items: 3, sum: 26.99 } },
  { name: "grocery with POS codes and a discount",
    text: "Fresh Mart\nBANANAS\n0.54 lb @ $0.59/lb\nMILK 1 GAL\nBREAD\nSUBTOTAL\nFOOD TAX\nTOTAL\n0.32 TE\n4.29 TE\n3.49 TE\n-0.50\n7.60\n0.53\n8.13",
    want: { total: 8.13, tax: 0.53, tip: 0, items: 3, sum: 7.6 } },
  { name: "gratuity counted as tip",
    text: "Ramen House\nSpicy Miso\nGyoza\n$18.00\n$8.00\nSubtotal\n$26.00\nSales Tax\n$2.02\nGratuity 18%\n$4.68\nTotal\n$32.70",
    want: { total: 32.70, tax: 2.02, tip: 4.68, items: 2, sum: 26 } },
];

let fail = 0;
for (const c of cases) {
  const r = parseReceipt(c.text), sum = +r.items.reduce((a, b) => a + b.price, 0).toFixed(2);
  const got = { total: r.total, tax: r.tax, tip: r.tip, items: r.items.length, sum };
  const ok = Object.keys(c.want).every(k => Math.abs(got[k] - c.want[k]) < 0.01);
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", c.name, ok ? "" : JSON.stringify({ got, want: c.want, items: r.items }));
}
// quantities, dates and name casing
const q = parseReceipt("Cafe\n2 Coffee 8.00\nMuffin x3 9.00\nSubtotal 17.00\nTotal 17.00");
const qOk = q.items.map(i => i.qty).join() === "2,3" && q.items[0].name === "Coffee";
if (!qOk) fail++; console.log(qOk ? "PASS" : "FAIL", "quantities", qOk ? "" : JSON.stringify(q.items));
const now = new Date(2026, 11, 2);
for (const [t, want] of [["2/22/26 12:09 PM", "2026-02-22"], ["Date 22/11/2026", "2026-11-22"], ["Nov 28, 2026", "2026-11-28"], ["02-Nov-2024 8:15:30P", "2024-11-02"], ["16DEC24", "2024-12-16"], ["Sep 19,2025 01:42 PM", "2025-09-19"], ["Date : 22-04-2024", "2024-04-22"], ["Call 404-555-1234", "null"], ["1/5/2027", "null"]]) {
  const got = String(receiptDate(t, now)), ok = got === want;
  if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", "date " + t, ok ? "" : got);
}
const tc = tidy("CHICKEN BBQ PIZZA"), tcOk = tc === "Chicken BBQ Pizza";
if (!tcOk) fail++; console.log(tcOk ? "PASS" : "FAIL", "title case keeps short codes", tcOk ? "" : tc);
// looksLikeReceipt(): shared images must look like a receipt
{
  const lr = new Function(src.slice(start, end) + ";return looksLikeReceipt")();
  const ok = (name, cond) => { console.log((cond ? "PASS " : "FAIL ") + name); if (!cond) fail++; };
  const rc = "Burger Spot\nBurger 9.50\nFries 3.00\nSoda 2.00\nSubtotal 14.50\nTax 1.16\nTotal 15.66";
  ok("receipt looks like a receipt", lr(rc, parseReceipt(rc)));
  const chat = "See you at 7?\nSure! Bring snacks\nRunning 10 mins late";
  ok("chat screenshot is not a receipt", !lr(chat, parseReceipt(chat)));
  const meme = "WHEN THE WEEKEND\nFINALLY ARRIVES";
  ok("meme text is not a receipt", !lr(meme, parseReceipt(meme)));
  ok("empty text is not a receipt", !lr("", null));
}
process.exit(fail ? 1 : 0);
