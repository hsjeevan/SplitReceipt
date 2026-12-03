// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: receipt;
// ─────────────────────────────────────────────────────────────
//  SplitReceipt: scan a receipt with Apple OCR, split it, post it to Splitwise.
//  https://github.com/hsjeevan/SplitReceipt
//
//  Made by hsjeevan. © 2026 hsjeevan. All rights reserved.
//  Released under the MIT License (see LICENSE).
//
//  Setup: see the README. The app walks you through the Splitwise key on first run,
//  and Settings → Install / update adds the "Scan Receipt" shortcut.
// ─────────────────────────────────────────────────────────────

const KC_SW = "splitreceipt_splitwise_key";
const SHORTCUT = "Scan Receipt";
const NAME = Script.name();
const SCAN_URL = "shortcuts://run-shortcut?name=" + encodeURIComponent(SHORTCUT);
// Import (or update) the companion Shortcut straight from the repo.
const SHORTCUT_FILE = "https://raw.githubusercontent.com/hsjeevan/SplitReceipt/main/shortcut/Scan%20Receipt.shortcut";
const INSTALL_URL = SHORTCUT_FILE;   // Safari downloads the signed .shortcut and hands it to Shortcuts
const OPEN_URL = "scriptable:///run/" + encodeURIComponent(NAME);
const fm = FileManager.local();
const CACHE = fm.joinPath(fm.documentsDirectory(), "splitreceipt-cache.json");
const STATE = fm.joinPath(fm.documentsDirectory(), "splitreceipt-state.json");
const SETTINGS = fm.joinPath(fm.documentsDirectory(), "splitreceipt-settings.json");
const PHOTO = fm.joinPath(fm.documentsDirectory(), "splitreceipt-photo.txt");
const q = args.queryParameters || {};

const readJSON = p => { try { return fm.fileExists(p) ? JSON.parse(fm.readString(p)) : null; } catch (e) { return null; } };
const writeJSON = (p, v) => fm.writeString(p, JSON.stringify(v));

if (q.reset && Keychain.contains(KC_SW)) Keychain.remove(KC_SW);

// ---------- Splitwise ----------
async function sw(path, body) {
  const r = new Request("https://secure.splitwise.com/api/v3.0/" + path);
  r.headers = { Authorization: "Bearer " + Keychain.get(KC_SW), "Content-Type": "application/json" };
  r.timeoutInterval = 20;
  if (body) { r.method = "POST"; r.body = JSON.stringify(body); }
  const j = await r.loadJSON();
  if (r.response.statusCode >= 400) {
    const e = new Error("Splitwise " + r.response.statusCode + ": " + JSON.stringify(j.errors || j.error || j));
    e.auth = r.response.statusCode === 401; throw e;
  }
  return j;
}
// Same call as multipart form data, so a file (the receipt photo) can go with it.
async function swMultipart(path, fields, file) {
  const r = new Request("https://secure.splitwise.com/api/v3.0/" + path);
  r.headers = { Authorization: "Bearer " + Keychain.get(KC_SW) };
  r.method = "POST"; r.timeoutInterval = 60;
  for (const [k, v] of Object.entries(fields)) r.addParameterToMultipart(k, String(v));
  if (file) r.addFileDataToMultipart(file, "image/jpeg", "receipt", "receipt.jpg");
  const j = await r.loadJSON();
  if (r.response.statusCode >= 400) throw new Error("Splitwise " + r.response.statusCode + ": " + JSON.stringify(j.errors || j.error || j));
  return j;
}

async function loadData() {
  const [me, friends, groups, expenses, categories] = await Promise.all([
    sw("get_current_user").then(j => j.user),
    sw("get_friends").then(j => j.friends),
    sw("get_groups").then(j => j.groups.filter(g => g.id !== 0)),
    sw("get_expenses?limit=200").then(j => j.expenses || []).catch(() => []),
    sw("get_categories").then(j => j.categories || []).catch(() => []),
  ]);
  // most recent shared expense per person
  const last = {};
  for (const e of expenses) {
    if (e.deleted_at) continue;
    const t = Date.parse(e.date || e.created_at) || 0;
    for (const u of e.users || []) {
      const id = u.user_id || (u.user && u.user.id);
      if (id && (!last[id] || last[id] < t)) last[id] = t;
    }
  }
  const when = f => last[f.id] || Date.parse(f.updated_at) || 0;
  friends.sort((a, b) => when(b) - when(a));
  groups.sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0));
  const cur = me.default_currency || "USD";
  const bal = f => (f.balance || []).filter(b => b.currency_code === cur).reduce((s, b) => s + parseFloat(b.amount), 0);
  const mine = e => (e.users || []).find(u => (u.user_id || (u.user && u.user.id)) === me.id) || {};
  const now = new Date();
  const thisMonth = expenses.filter(e => { const d = new Date(e.date || e.created_at);
    return !e.deleted_at && !e.payment && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(); });
  const data = {
    me: { id: me.id, name: me.first_name, full: [me.first_name, me.last_name].filter(Boolean).join(" "),
      email: (me.email || "").replace(/^(.).*?(.)?@/, (m, a, b) => a + "•••" + (b || "") + "@"), cur },
    people: [me, ...friends].map(u => ({
      id: u.id,
      name: u.id === me.id ? "You" : [u.first_name, u.last_name].filter(Boolean).join(" "),
      pic: (u.picture && (u.picture.medium || u.picture.small)) || "",
      bal: u.id === me.id ? 0 : +bal(u).toFixed(2),
      recent: u.id !== me.id && !!last[u.id],
    })),
    groups: groups.map(g => ({ id: g.id, name: g.name, members: g.members.map(m => m.id) })),
    // Splitwise's own categories, flattened: {id, name, parent}
    cats: categories.flatMap(c => (c.subcategories || []).map(s => ({ id: s.id, name: s.name, parent: c.name }))),
    // recent splits for the widget: what, when and how much. Never names.
    splits: expenses.filter(e => !e.deleted_at && !e.payment).slice(0, 8).map(e => ({
      d: e.description || "Expense",
      t: Date.parse(e.date || e.created_at) || 0,
      a: +parseFloat(e.cost || 0).toFixed(2),
      c: e.currency_code || cur,
      n: +parseFloat(mine(e).net_balance || 0).toFixed(2),
    })),
    month: thisMonth.length,
    spent: +thisMonth.filter(e => (e.currency_code || cur) === cur).reduce((t, e) => t + parseFloat(mine(e).owed_share || 0), 0).toFixed(2),
    at: Date.now(),
  };
  writeJSON(CACHE, data);
  return data;
}

// ---------- receipt parsing (tuned on real Apple OCR / Live Text output) ----------
// Apple's OCR often reads a receipt column by column: all item names, then all prices,
// mixed with card-terminal noise. Instead of trusting line order, this parser anchors on
// the arithmetic every receipt obeys:  subtotal + tax (+ tip) = total,  and  items sum to the subtotal.

const MONEY = String.raw`-?\$?\s?\d{1,5}(?:[.,]\s?\d{2})`;
// a line that is only a price, possibly with POS codes around it:  "$6.99", "F $6.99 Tx1", "8.99 TE", "$3.89 101", "·13.99"
const PRICE_LINE = new RegExp(String.raw`^(?:[A-Z]{1,2}\s+)?(${MONEY}|\$\.\d{2})(?:\s+[A-Za-z0-9]{1,4})?$`);
const TRAIL = new RegExp(String.raw`(${MONEY})(?:\s+[A-Z]{1,2})?\s*$`);
const toNum = s => { s = s.replace(/[$\s]/g, "").replace(/,(\d{2})$/, ".$1"); return parseFloat(s.startsWith(".") ? "0" + s : s); };
const near = (a, b) => Math.abs(a - b) < 0.015;
const sum = a => a.reduce((x, y) => x + y, 0);

const LABEL_SUB = /^sub\s*-?\s*tota?l/i;
const LABEL = /^(sub\s*-?\s*tota?l|total|tax|lax|sales\s+[tl]ax|food\s+tax|[sc]?gst|vat|hst|tip|gratuity|service|bill\s+total|check\s+total|grand\s+total|amount\s+due|balance)\b|\d%|\b(sales|food|state|local)\s+[tl]ax\b/i;
const TIP = /tip|gratuity|service/i;
const NOISE = new RegExp([
  String.raw`\d{3}[\s.)-]+\d{3}[\s.-]\d{4}`,             // phone
  String.raw`www\.|https?:|\.com\b|@\w`,                  // web / email
  String.raw`\b\d{1,2}[:/-]\d{1,2}([:/-]\d{2,4})?\b|\b\d{1,2}\.\d{1,2}\.\d{2,4}\b`,  // dates & times
  String.raw`\b[A-Z]{2}\s+\d{5}\b|,\s*[A-Z]{2}\b\s*\d{0,5}$`, // "IL 62701", "Springfield, IL"
  String.raw`^\d+\s+\w+.*\b(st|street|rd|road|ave|blvd|boulevard|pkwy|parkway|dr|drive|ln|lane|ct|hwy|suite|ste)\b`,
  String.raw`^(server|cashier|clerk|check|table|guest|order|ordered|receipt|store|terminal|register|trans|transaction|invoice|bill|pax|date|time|ref|reference|approval|auth|aid|mid|card|visa|mastercard|amex|discover|debit|credit|cash|change|tendered|payment|input|application|device|powered|thank|customer|your|welcome|dine in|walk in|take ?out|pick-?up|item count|pos-?\d|note|\*\*)`,
  String.raw`\s@\s|/\s*lb|\blb\b|\bfor \$`,                // "0.54 lb @ $2.49/lb", "3 FOR $1.00"
].join("|"), "i");

function cleanLine(l) {
  return l.replace(/\t+/g, " ").replace(/^[^\w$\-]+/, "").replace(/(\d)\.\s+(\d{2})\b/, "$1.$2").trim();
}

function parseReceipt(text) {
  // 1. normalise lines; glue a lone quantity ("1") onto the name on the next line
  let raw = text.split(/\r?\n/).map(cleanLine).filter(Boolean);
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    if (/^\d{1,2}$/.test(raw[i]) && raw[i + 1] && /[a-z]{3}/i.test(raw[i + 1]) && !PRICE_LINE.test(raw[i + 1])) { lines.push(raw[i] + " " + raw[++i]); continue; }
    lines.push(raw[i]);
  }

  // 2. split into prices (in reading order), inline "name  price" rows, labels and name candidates
  const prices = [], inline = [], names = [], labels = [];
  let firstLabelAt = -1;
  lines.forEach((line, idx) => {
    const pm = line.match(PRICE_LINE);
    if (pm) { prices.push(toNum(pm[1])); return; }
    if (LABEL.test(line) && line.length < 40) {
      if (firstLabelAt < 0) firstLabelAt = idx;
      const m = line.match(TRAIL);
      labels.push({ text: line, value: m ? toNum(m[1]) : null });
      if (m) prices.push(toNum(m[1]));
      return;
    }
    if (NOISE.test(line)) return;
    const m = line.match(TRAIL);
    const letters = (line.match(/[a-z]/gi) || []).length, digits = (line.match(/\d/g) || []).length;
    if (m && /[a-z]{2}/i.test(line.slice(0, m.index))) { inline.push({ name: line.slice(0, m.index).trim(), price: toNum(m[1]), idx }); return; }
    if (letters >= 3 && letters > digits && firstLabelAt < 0) names.push({ text: line, idx });
  });

  const out = { items: [], tax: 0, tip: 0, total: 0, store: "", checked: false };
  out.store = storeName(lines);

  // 3. find the summary block: sub + extras (tax, tip, round-off) = total, as consecutive prices
  // collect every candidate; prefer one whose preceding prices add up to the subtotal, then the latest one
  const winFor = i => { for (let st = i - 1, acc = 0; st >= 0; st--) { acc += prices[st]; if (near(acc, prices[i])) return prices.slice(st, i); } return null; };
  let anchor = null, best = -1;
  for (let i = 0; i < prices.length; i++) {
    for (let k = i + 2; k <= Math.min(i + 4, prices.length - 1); k++) {
      const fixed = prices.slice(i + 1, k);
      // allow a small "round off" that OCR read without its minus sign
      const ok = near(prices[i] + sum(fixed), prices[k]) ||
        fixed.some((v, j) => Math.abs(v) < 1 && near(prices[i] + sum(fixed) - 2 * v, prices[k]) && (fixed[j] = -v, true));
      if (!ok || prices[k] <= 0 || prices[i] <= 0 || fixed.some(v => v > prices[i] || Math.abs(v) < 0.005)) continue;
      const w = winFor(i), score = (w ? 1000 : 0) + k;
      if (score > best) { best = score; anchor = { i, k, sub: prices[i], extras: fixed, total: prices[k], win: w }; }
    }
  }
  // inline-only receipts ("Burger 12.00" on one line) usually have labelled totals
  const subLab = labels.find(l => LABEL_SUB.test(l.text) && l.value != null);
  const inlineOk = inline.length && subLab && near(sum(inline.map(x => x.price)), subLab.value);
  if ((!anchor || inlineOk) && inline.length) {
    const lab = re => labels.find(l => re.test(l.text) && l.value != null);
    const sub = lab(LABEL_SUB), tot = labels.filter(l => /total|due|balance/i.test(l.text) && !LABEL_SUB.test(l.text) && l.value != null).pop();
    labels.filter(l => l.value != null && !LABEL_SUB.test(l.text) && !/total|due|balance/i.test(l.text))
      .forEach(l => TIP.test(l.text) ? out.tip += l.value : out.tax += l.value);
    out.total = tot ? tot.value : (sub ? sub.value : sum(inline.map(x => x.price))) + out.tax + out.tip;
    out.items = inline.filter(x => x.price > 0).map(x => ({ name: tidy(x.name), price: x.price, qty: qtyOf(x.name) }));
    out.checked = !!sub && near(sum(out.items.map(x => x.price)), sub.value);
    return finish(out);
  }
  if (!anchor) {
    // last resort: the largest amount is the total
    const vals = prices.concat(inline.map(x => x.price)).filter(v => v > 0);
    if (vals.length) { out.total = Math.max(...vals); out.items = [{ name: out.store || "Bill", price: out.total }]; }
    return finish(out);
  }

  out.total = anchor.total;
  // label the extras using the label lines that sit between subtotal and total
  const extraLabels = labels.filter(l => !LABEL_SUB.test(l.text) && !/^(total|bill total|check total|grand total|amount due|balance)/i.test(l.text));
  anchor.extras.forEach((v, j) => {
    const lab = extraLabels[j] ? extraLabels[j].text : "";
    if (TIP.test(lab)) out.tip += v; else out.tax += v;
  });

  // 4. item prices: the run of prices right before the subtotal whose sum equals the subtotal
  const before = prices.slice(0, anchor.i);
  let win = anchor.win;
  out.checked = !!win;
  if (!win) win = before.slice(-Math.max(1, Math.min(before.length, names.length)));   // best effort; UI flags the mismatch
  // fold discounts (negative lines) into the item above them
  const vals = [];
  win.forEach(v => { if (v < 0 && vals.length) vals[vals.length - 1] += v; else vals.push(v); });

  // 5. names: prefer lines that start with a quantity (restaurant POS), else the names nearest the prices
  let cand = names.filter(n => !inline.some(x => x.idx === n.idx));
  const dedup = [];
  cand.forEach(n => { if (!dedup.length || dedup[dedup.length - 1].text !== n.text) dedup.push(n); });
  cand = dedup.filter(n => !garbled(n.text));
  const qty = cand.filter(n => /^\d{1,2}\s+[a-z]/i.test(n.text));
  let picked;
  if (qty.length === vals.length) picked = qty;
  else if (cand.length >= vals.length) picked = cand.slice(cand.length - vals.length);
  else picked = cand;                                   // fewer names than prices
  // when there are more prices than names, pair from the top and leave the rest unnamed
  vals.forEach((p, j) => {
    const nm = picked[j] ? picked[j].text : "Item " + (j + 1);
    if (Math.abs(p) >= 0.005) out.items.push({ name: tidy(nm), price: +p.toFixed(2), qty: qtyOf(nm) });
  });
  if (!out.items.length) out.items = [{ name: out.store || "Bill", price: anchor.sub }];
  return finish(out);
}

// Store name: "shopping at X" footer > a line naming a venue (cafe, market…) > the line above the street address > first sensible line
const ADDRESS = /^(\d{1,6}(?:st|nd|rd|th)?[A-Z]?\s+.*?\b(st|street|rd|road|ave|avenue|blvd|boulevard|pkwy|parkway|dr|drive|ln|lane|ct|court|way|hwy|highway|plaza|pl|sq|cir|ter|trl)\b\.?|po box\b)|\b\d{6}\b\s*$|\b(street|road|avenue|boulevard|blvd|parkway|pkwy|drive|highway)\.?$/i;
const VENUE = /\b(cafe|café|restaurant|kitchen|grill|bar|bistro|diner|bakery|pizza|pizzeria|market|mart|bazaar|store|ramen|sushi|tacos?|bbq|deli|coffee|tea house|bhavan|vilas|sweets)\b/i;
const NOT_NAME = /^(tax invoice|invoice|receipt|holdings|customer|guest|order|table|server|cashier|clerk|dine in|walk in|take ?out|pick-?up|g pay|apple pay|pay|visa|discover|mastercard|amex|debit|credit|welcome|thank)/i;
function cleanStore(l) {
  return l.replace(/^(we?l?n?come|come)\s+to\s+/i, "").replace(/\s+-\s+[\w .]+$/, "").replace(/[!.,:;]+$/, "").trim().slice(0, 40);
}
function okName(l) {
  const letters = (l.match(/[a-z]/gi) || []).length;
  return letters >= 4 && !/^\d+\s/.test(l) && !/:\s*$/.test(l) && !/^(name|card|account|amount|date|time|approval|reference|mode|aid|mid)\b/i.test(l) && letters > (l.match(/\d/g) || []).length * 2 && !/[!?]$/.test(l) && !NOT_NAME.test(l) &&
    !NOISE.test(l) && !ADDRESS.test(l) && !PRICE_LINE.test(l) && !LABEL.test(l);
}
function storeName(lines) {
  lines = lines.filter(l => !/:\s*$/.test(l));   // form labels ("Name:", "Card Type:") are never the store
  for (const l of lines) {
    const m = l.match(/(?:shopping|dining|eating)\s+at\s+([A-Za-z][\w'’ &.-]{2,30}?)[!.]*$/i);
    if (m && !/^us\b/i.test(m[1])) return cleanStore(m[1]);
  }
  const top = lines.slice(0, 15);
  const venue = top.find(l => VENUE.test(l) && okName(cleanStore(l)));
  if (venue) return cleanStore(venue);
  const a = top.findIndex(l => ADDRESS.test(l));
  const byCustomer = i => lines.slice(Math.max(0, i - 2), i).some(l => /customer|bill to|sold to|ship to|name/i.test(l));   // never the buyer's own name
  for (let i = a - 1; i >= 0; i--) if (okName(cleanStore(lines[i])) && !byCustomer(i)) return cleanStore(lines[i]);
  const first = top.find((l, i) => okName(cleanStore(l)) && !byCustomer(i));
  return first ? cleanStore(first) : "";
}

// Quantity printed with the item: "2 Masala Dosa", "2x Naan", "Naan x2", "2 @ 3.50"
function qtyOf(n) {
  const m = n.match(/^(\d{1,2})\s*(?:[xX×@]\s*)?(?=[A-Za-z])/) || n.match(/\s[xX×]\s?(\d{1,2})\s*$/);
  const q = m ? parseInt(m[1], 10) : 1;
  return q >= 1 && q <= 50 ? q : 1;
}
// OCR noise that only looks like a name: no real word, almost no vowels, or mostly symbols
function garbled(t) {
  const words = t.match(/[A-Za-z]{3,}/g) || [];
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  const vowels = (t.match(/[aeiouyAEIOUY]/g) || []).length;
  const symbols = (t.match(/[^\w\s&'/().-]/g) || []).length;
  return !words.length || letters < 3 || vowels / letters < 0.15 || symbols > t.length * 0.25;
}
function tidy(n) {
  n = n.replace(/^\d{1,2}\s*[xX×@]?\s*(?=[A-Za-z])/, "").replace(/\s[xX×]\s?\d{1,2}\s*$/, "").replace(/[.\-:$=]+$/, "").replace(/\s{2,}/g, " ").trim();
  if (n === n.toUpperCase()) n = titleCase(n);
  return (n.length > 1 ? n : "Item").slice(0, 40);
}
// "CHICKEN BBQ PIZZA" -> "Chicken BBQ Pizza": shouted words get title case; short codes (BBQ, IPA) and words with digits (V2) stay
function titleCase(n) { return n.split(/(\s+)/).map(w => (/^[A-Z&'-]{1,3}$/.test(w)||/\d/.test(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(""); }
// Receipt date as YYYY-MM-DD: 2/22/26, 22/02/2026, 2026-02-22, Feb 22 2026, 22 Feb. Null when missing or implausible.
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?";
const MON3 = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
// Receipt date as YYYY-MM-DD. Handles 2/22/26, 22-04-2024, 2026-02-22, 2026/02/22, Feb 22 2026, Sep 19,2025,
// 02-Nov-2024, 16DEC24, 22 Feb. Old receipts are fine (back to 2000); dates more than 2 days ahead are ignored.
function receiptDate(text, now = new Date()) {
  const ok = d => d && !isNaN(d) && d.getFullYear() >= 2000 && d <= new Date(now.getTime() + 2 * 864e5);
  const fmtD = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const yr = y => (y ? (+y < 100 ? 2000 + +y : +y) : now.getFullYear());
  const make = (y, mo, da) => { const d = new Date(y, mo - 1, da); return mo >= 1 && mo <= 12 && d.getDate() === da && ok(d) ? fmtD(d) : null; };
  const found = [];   // [position in text, date]
  let m, re;
  re = /\b(20\d\d)[\/.-](\d{1,2})[\/.-](\d{1,2})\b/g;
  while ((m = re.exec(text))) { const r = make(+m[1], +m[2], +m[3]); if (r) found.push([m.index, r]); }
  re = /\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4}|\d{2})(?![\d:])/g;
  while ((m = re.exec(text))) {
    const a = +m[1], b = +m[2];
    // US order (month first) unless the first number can't be a month, or a '-' / '.' date reads day-first
    const r = a > 12 ? make(yr(m[3]), b, a) : make(yr(m[3]), a, b) || make(yr(m[3]), b, a);
    if (r) found.push([m.index, r]);
  }
  re = new RegExp("\\b" + MONTH + "[\\s-]*(\\d{1,2})(?:st|nd|rd|th)?(?:[\\s,.-]+(\\d{4}|\\d{2})(?![\\d:]))?", "gi");
  while ((m = re.exec(text))) { const r = make(yr(m[3]), MON3.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]); if (r) found.push([m.index, r]); }
  re = new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*" + MONTH + "(?:[\\s,.-]*(\\d{4}|\\d{2})(?![\\d:]))?", "gi");
  while ((m = re.exec(text))) { const r = make(yr(m[3]), MON3.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]); if (r) found.push([m.index, r]); }
  if (!found.length) return null;
  found.sort((x, y) => x[0] - y[0]);   // the first date printed on the receipt is the purchase date
  return found[0][1];
}
function finish(out) {
  out.tax = +out.tax.toFixed(2); out.tip = +out.tip.toFixed(2); out.total = +(+out.total).toFixed(2);
  return out;
}

// A shared image (WhatsApp, Files…) could be anything: only treat it as a receipt when
// prices and a total were found, or the usual receipt words are there.
function looksLikeReceipt(text, r) {
  text = String(text || "");
  if (r && r.items.length && r.total > 0) return true;
  const words = (text.match(/\b(sub-?total|total|tax|amount due|balance due|change due|cash|visa|mastercard|receipt|qty)\b/gi) || []).length;
  const prices = (text.match(/\d+[.,]\d{2}\b/g) || []).length;
  return words >= 2 && prices >= 2;
}

// Apple Intelligence's reply (from the Scan Receipt shortcut's re-read branch): JSON, maybe
// wrapped in code fences or chatter. Returns the same shape as parseReceipt(), or null.
function parseAI(raw) {
  raw = String(raw || "");
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let j; try { j = JSON.parse(raw.slice(a, b + 1)); } catch (e) { return null; }
  if (!j || typeof j !== "object") return null;
  const num = v => { const n = typeof v === "number" ? v : parseFloat(String(v == null ? "" : v).replace(/[^\d.-]/g, "")); return isFinite(n) ? n : 0; };
  const items = (Array.isArray(j.items) ? j.items : []).map(i => ({
    name: String((i && i.name) || "").trim().slice(0, 80),
    qty: Math.min(50, Math.max(1, Math.round(num(i && i.qty)) || 1)),
    price: +num(i && i.price).toFixed(2),
  })).filter(i => i.price > 0).slice(0, 60);
  if (!items.length) return null;
  const out = { items, tax: Math.max(0, +num(j.tax).toFixed(2)), tip: Math.max(0, +num(j.tip).toFixed(2)), discount: Math.max(0, +num(j.discount).toFixed(2)), total: Math.max(0, +num(j.total).toFixed(2)), store: String(j.store || "").trim().slice(0, 60), category: String(j.category || "").trim().slice(0, 40), checked: false };
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(j.date || ""))) out.date = j.date;
  const s = items.reduce((x, i) => x + i.price, 0) + out.tax + out.tip - out.discount;
  out.checked = out.total > 0 && Math.abs(s - out.total) < 0.015;
  return out;
}

// ─────────────────────────── WIDGET ───────────────────────────
const fmt = (n, cur) => {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: cur || "USD" }).format(n); }
  catch (e) { return (cur || "$") + " " + n.toFixed(2); }
};
const COLORS = ["#1cc29f", "#5b8def", "#f6a04d", "#e05d8b", "#8d6be8", "#3fb6d3", "#e5c143", "#ef6a5a"];

async function buildWidget() {
  const fam = config.widgetFamily || "medium";
  let data = null;
  if (Keychain.contains(KC_SW)) { try { data = await loadData(); } catch (e) { data = readJSON(CACHE); } }
  const w = new ListWidget();
  const g = new LinearGradient();
  g.colors = [new Color("#0f3b31"), new Color("#0a1f1a")];
  g.locations = [0, 1];
  w.backgroundGradient = g;
  w.setPadding(14, 14, 14, 14);
  const smallScan = (readJSON(SETTINGS) || {}).smallTap !== "open";
  w.url = OPEN_URL;   // medium/large: the background opens the app; the buttons scan or add
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  const MUTED = new Color("#8fb8ab");

  const head = w.addStack(); head.centerAlignContent();
  const ic = head.addImage(SFSymbol.named("doc.text.viewfinder").image);
  ic.imageSize = new Size(16, 16); ic.tintColor = new Color("#1cc29f");
  head.addSpacer(6);
  const t = head.addText("Split Receipt"); t.font = Font.semiboldSystemFont(13); t.textColor = Color.white();
  head.addSpacer();

  if (!data) {
    w.addSpacer();
    const m = w.addText("Tap to set up"); m.font = Font.boldSystemFont(18); m.textColor = Color.white();
    w.url = OPEN_URL;
    return w;
  }
  const ago = ts => {
    const d = Math.floor((Date.now() - ts) / 864e5);
    return d <= 0 ? "today" : d === 1 ? "yesterday" : d < 7 ? d + "d ago" : d < 35 ? Math.floor(d / 7) + "w ago" : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
  };
  const money = (v, c) => { try { return new Intl.NumberFormat(undefined, { style: "currency", currency: c || "USD" }).format(v); } catch (e) { return (c || "") + " " + v.toFixed(2); } };
  const button = (parent, label, symbol, url, primary) => {
    const b = parent.addStack(); b.centerAlignContent();
    b.setPadding(7, 10, 7, 10); b.cornerRadius = 12;
    b.backgroundColor = primary ? new Color("#1cc29f") : new Color("#ffffff", 0.1);
    b.url = url;
    const i = b.addImage(SFSymbol.named(symbol).image); i.imageSize = new Size(13, 13); i.tintColor = Color.white();
    b.addSpacer(5);
    const tx = b.addText(label); tx.font = Font.semiboldSystemFont(12); tx.textColor = Color.white(); tx.lineLimit = 1;
    return b;
  };
  const splitRow = (parent, s) => {
    const r = parent.addStack(); r.centerAlignContent();
    const l = r.addStack(); l.layoutVertically();
    const n = l.addText(s.d); n.font = Font.semiboldSystemFont(13); n.textColor = Color.white(); n.lineLimit = 1;
    const m = l.addText(ago(s.t)); m.font = Font.systemFont(11); m.textColor = MUTED; m.lineLimit = 1;
    r.addSpacer();
    const v = r.addStack(); v.layoutVertically();
    const tot = v.addText(money(s.a || 0, s.c)); tot.font = Font.semiboldRoundedSystemFont(13); tot.textColor = Color.white(); tot.rightAlignText();
    if (s.n) { const nt = v.addText((s.n > 0 ? "+" : "−") + money(Math.abs(s.n), s.c)); nt.font = Font.mediumSystemFont(10); nt.rightAlignText();
      nt.textColor = new Color(s.n > 0 ? "#1cc29f" : "#ff8a80"); }
  };
  const splits = data.splits || [];
  const cur = (data.me && data.me.cur) || "USD";
  const stat = (parent, size) => {
    const s = parent.addStack(); s.layoutVertically();
    const v = s.addText(money(data.spent || 0, cur)); v.font = Font.boldRoundedSystemFont(size || 26); v.textColor = new Color("#1cc29f"); v.minimumScaleFactor = 0.6; v.lineLimit = 1;
    const l = s.addText("your share · " + (data.month || 0) + (data.month === 1 ? " split" : " splits") + " this month"); l.font = Font.mediumSystemFont(10); l.textColor = MUTED; l.lineLimit = 2;
  };

  if (fam === "small") {
    // a small widget has a single tap target
    w.url = smallScan ? SCAN_URL : OPEN_URL;
    w.addSpacer(8);
    stat(w, 22);
    w.addSpacer();
    const b = w.addStack(); b.centerAlignContent(); b.setPadding(8, 10, 8, 10); b.cornerRadius = 12;
    b.backgroundColor = new Color("#1cc29f");
    const i = b.addImage(SFSymbol.named(smallScan ? "camera.fill" : "plus.circle.fill").image); i.imageSize = new Size(14, 14); i.tintColor = Color.white();
    b.addSpacer(6);
    const tx = b.addText(smallScan ? "Scan receipt" : "Open"); tx.font = Font.semiboldSystemFont(13); tx.textColor = Color.white(); tx.lineLimit = 1;
    b.addSpacer();
    return w;
  }
  w.addSpacer(10);
  const body = w.addStack();
  const left = body.addStack(); left.layoutVertically();
  stat(left);
  left.addSpacer();
  button(left, "Scan receipt", "camera.fill", SCAN_URL, true);
  left.addSpacer(6);
  button(left, "Add manually", "square.and.pencil", OPEN_URL + "?mode=manual", false);
  body.addSpacer(14);
  const right = body.addStack(); right.layoutVertically();
  const rt = right.addText("RECENT SPLITS"); rt.font = Font.semiboldSystemFont(10); rt.textColor = MUTED;
  right.addSpacer(6);
  const big = fam === "large" || fam === "extraLarge";
  if (!splits.length) { const e = right.addText("Nothing yet — scan your first receipt"); e.font = Font.systemFont(12); e.textColor = MUTED; }
  splits.slice(0, big ? 6 : 3).forEach(s => { splitRow(right, s); right.addSpacer(big ? 9 : 5); });
  return w;
}

if (config.runsInWidget) {
  Script.setWidget(await buildWidget());
  Script.complete();
  return;
}

// ─────────────────────────── APP ───────────────────────────
const settings = Object.assign({ attach: true, smallTap: "scan" }, readJSON(SETTINGS) || {});
const MARK = "---SPLITRECEIPT-IMAGE---";
const sleep = ms => new Promise(r => Timer.schedule(ms, false, r));

// A scan arrives as "<ocr text>\n---SPLITRECEIPT-IMAGE---\n<base64 jpeg>", either as the
// Run Script parameter. Nothing goes through the clipboard.
function splitScan(raw) {
  if (Array.isArray(raw)) raw = raw.length === 1 ? raw[0] : raw.join("\n");   // Shortcuts may wrap the value in a list
  if (raw && typeof raw === "object") return { text: String(raw.text || ""), b64: String(raw.image || "").replace(/\s/g, "") };
  raw = String(raw || "");
  const i = raw.indexOf(MARK);
  if (i < 0) return { text: raw, b64: "" };
  return { text: raw.slice(0, i), b64: raw.slice(i + MARK.length).replace(/\s/g, "") };
}
const foundMsg = r => !r.items.length ? "Couldn't find prices — add the items yourself."
  : "Found " + r.items.length + " item" + (r.items.length > 1 ? "s" : "") + (r.checked ? " · ✓ they add up to the receipt" : " · check them against the photo");

// The shortcut's re-read branch asks for the saved photo first: hand it back with no UI.
const PHOTO_ASK = "SPLITRECEIPT-PHOTO", AI_MARK = "SPLITRECEIPT-AI";
const INBOX = fm.joinPath(fm.documentsDirectory(), "splitreceipt-inbox.txt");
let param = args.shortcutParameter;
if (Array.isArray(param)) param = param.join("\n");
if (param && typeof param === "object") param = String(param.text || "") + "\n" + MARK + "\n" + String(param.image || "");
if (typeof param === "string" && param.trim() === PHOTO_ASK) {
  Script.setShortcutOutput(fm.fileExists(PHOTO) ? fm.readString(PHOTO) : "");
  Script.complete();
  return;
}
// Handed a scan by the shortcut: save it, end at once so the shortcut finishes (Run Script waits
// for the script, and requests stalled while it waited), then reopen as a normal app run.
if (typeof param === "string" && param.trim()) {
  fm.writeString(INBOX, param);
  Safari.open("scriptable:///run/" + encodeURIComponent(Script.name()) + "?inbox=1");
  Script.complete();
  return;
}
if (q.inbox && fm.fileExists(INBOX)) { param = fm.readString(INBOX); fm.remove(INBOX); }
const rawParam = param;

let data = null, loadErr = "", refreshing = null;
const cached = Keychain.contains(KC_SW) ? readJSON(CACHE) : null;
if (cached && cached.me && cached.people) {
  // Show the app at once from the saved friends and groups; fetch fresh ones while it's open.
  data = cached;
  refreshing = loadData().then(d => ({ d }), e => ({ e }));
}
else if (Keychain.contains(KC_SW)) {
  try { data = await loadData(); }
  catch (e) {
    if (e.auth) loadErr = "Your Splitwise key stopped working. Connect again.";
    else { data = readJSON(CACHE); if (data) data.offline = true; loadErr = String(e.message || e); }
  }
}

// What did we get launched with?
let receipt = null, notice = "", photo = "", ocrText = "";
let incoming = null, ai = null;
if (typeof rawParam === "string" && rawParam.trimStart().startsWith(AI_MARK)) {
  const back = splitScan(rawParam.trimStart().slice(AI_MARK.length));   // newer shortcuts send the photo back too
  ai = parseAI(back.text);
  if (back.b64.length > 100) { photo = back.b64; fm.writeString(PHOTO, photo); }
  notice = !ai ? "Apple Intelligence couldn't read this receipt"
    : "✨ Apple Intelligence found " + ai.items.length + " item" + (ai.items.length > 1 ? "s" : "") + (ai.checked ? " · ✓ they add up" : " · check them against the photo");
  if (ai) notice += back.b64.length > 100 ? " · photo ✓" : " · no photo received";
  if (ai) { ai.keep = true; receipt = ai; }
}
else if (typeof rawParam === "string" && rawParam.trim()) {
  // the scan the shortcut handed over (saved to the inbox file, then reopened)
  incoming = splitScan(rawParam);
}
else if (q.source === "clip") notice = "This shortcut is out of date. Update it in Settings → Install / update.";
const SHARED = "SPLITRECEIPT-SHARED";
if (incoming && incoming.text.trimStart().startsWith(SHARED)) {
  incoming.text = incoming.text.trimStart().slice(SHARED.length).replace(/^\s*\n/, "");
  const r = incoming.text.trim() ? parseReceipt(incoming.text) : null;
  if (!looksLikeReceipt(incoming.text, r)) { incoming = null; notice = "This doesn't look like a receipt — your current split is unchanged"; }
}
if (incoming) {
  ocrText = incoming.text;
  if (incoming.b64.length > 100) { photo = incoming.b64; fm.writeString(PHOTO, photo); }
  if (ocrText.trim()) { receipt = parseReceipt(ocrText); receipt.date = receiptDate(ocrText); notice = foundMsg(receipt); }
  else notice = "No text came back from the scan.";
}
// The draft (and its photo) is restored automatically, so going to the shortcut and back,
// "Enter manually", or an accidental close never loses what was entered.
let draft = readJSON(STATE);
if (draft && Date.now() - (draft.at || 0) > 12 * 36e5) { draft = null; fm.fileExists(STATE) && fm.remove(STATE); }
if (incoming && !photo && fm.fileExists(PHOTO)) fm.remove(PHOTO);              // a new scan replaces the old photo
if (draft && !incoming && fm.fileExists(PHOTO)) photo = fm.readString(PHOTO);
if (draft && !incoming && draft.ocr) ocrText = draft.ocr;

const boot = {
  data, loadErr, receipt, notice, ocr: ocrText, draft, settings, hasPhoto: !!photo,
  // after a scan, carry over who/what the user had already picked
  carry: !!receipt && !!draft, ai: !!ai, manual: q.mode === "manual",
};

const HTML = String.raw`<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<style>
:root{--bg:#f2f4f3;--card:#fff;--ink:#101a16;--mute:#6f7d77;--line:#e3e8e6;--acc:#1cc29f;--acc2:#0b9b7d;--neg:#e5584a;--chip:#eef2f0;--shadow:0 8px 24px rgba(16,26,22,.07)}
@media (prefers-color-scheme:dark){:root{--bg:#0b100e;--card:#161d1a;--ink:#eef4f1;--mute:#8c9a94;--line:#26302c;--chip:#1e2723;--shadow:none}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;font:16px -apple-system,system-ui;background:var(--bg);color:var(--ink);padding-bottom:150px;-webkit-user-select:none;user-select:none}
input,textarea,.sel{-webkit-user-select:text;user-select:text}
button{font:inherit;color:inherit;cursor:pointer}
.hide{display:none!important}
/* header: starts below Scriptable's own Close/Share buttons so nothing sits under them */
.hero{background:linear-gradient(160deg,#17b893,#0b7a63);color:#fff;padding:calc(env(safe-area-inset-top) + 64px) 18px 26px;border-radius:0 0 26px 26px}
.hi{display:flex;align-items:center;gap:12px}
.hi .me{width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.25) center/cover;display:grid;place-items:center;font-weight:800;flex:none}
.hi h1{margin:0;font-size:22px;font-weight:800;letter-spacing:-.3px}
.hi p{margin:2px 0 0;font-size:13px;opacity:.85}
.gear{margin-left:auto;width:44px;height:44px;border-radius:22px;border:0;background:rgba(255,255,255,.16);color:#fff;font-size:19px;flex:none}
.start{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:18px}
.big{border:0;border-radius:18px;padding:16px 12px;min-height:84px;text-align:left;font-weight:700;font-size:15px;background:rgba(255,255,255,.16);color:#fff;display:flex;flex-direction:column;justify-content:space-between;gap:8px}
.big.main{background:#fff;color:#0b7a63}
.big small{font-weight:500;font-size:12px;opacity:.8}
.big .ic{font-size:22px}
.pill{border:0;border-radius:12px;padding:10px 14px;font-weight:700;font-size:14px;background:var(--chip);min-height:44px}
.pill.go{background:var(--acc);color:#fff}
.card{background:var(--card);margin:14px 16px;border-radius:20px;padding:16px;box-shadow:var(--shadow)}
.lbl{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--mute);margin:0 0 10px;display:flex;justify-content:space-between;align-items:center;gap:10px}
.lbl a{color:var(--acc2);text-transform:none;letter-spacing:0;font-weight:600;font-size:14px;padding:6px 0}
input[type=date]{-webkit-appearance:none;appearance:none;display:block;min-width:0;max-width:100%;text-align:left;line-height:20px}
input::-webkit-date-and-time-value{text-align:left}
input,select,textarea{width:100%;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:12px;padding:12px;font-size:16px;outline:none;min-height:44px}
input:focus,textarea:focus{border-color:var(--acc)}
.grid{display:grid;grid-template-columns:1fr 84px;gap:10px;margin-top:10px}
.photo{display:flex;gap:12px;align-items:center}
.photo img{width:72px;height:96px;object-fit:cover;object-position:top;border-radius:12px;background:var(--chip);flex:none}
.photo .t{flex:1;font-size:14px;color:var(--mute);line-height:1.4}
.photo .t b{color:var(--ink);display:block;font-size:15px}
.row2{display:flex;gap:8px;margin-top:10px}
.row2 .pill{flex:1}
.seg{display:flex;background:var(--chip);border-radius:12px;padding:3px;margin-bottom:12px}
.seg button{flex:1;border:0;background:none;padding:10px;border-radius:10px;font-weight:600;font-size:14px;color:var(--mute);min-height:40px}
.seg button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.08)}
.people{display:flex;gap:6px;overflow-x:auto;padding:4px 2px 6px;margin:0 -4px;scrollbar-width:none}
.people::-webkit-scrollbar{display:none}
.p{flex:none;width:64px;text-align:center;font-size:11px;color:var(--mute);position:relative;border:0;background:none;padding:0}
.av{width:48px;height:48px;margin:0 auto 4px;border-radius:50%;background:center/cover;display:grid;place-items:center;font-weight:800;color:#fff;font-size:15px;outline:3px solid transparent;outline-offset:2px;transition:.15s}
.p.on .av{outline-color:var(--acc)} .p.on{color:var(--ink);font-weight:600}
.p.on:after{content:"✓";position:absolute;top:30px;right:6px;background:var(--acc);color:#fff;width:18px;height:18px;border-radius:50%;font-size:11px;line-height:18px;border:2px solid var(--card)}
.p.me:after{content:"";display:none}
.p .r{display:block;font-size:9px;color:var(--acc2);font-weight:700;height:11px}
.item{padding:12px 0;border-top:1px solid var(--line)}
.item:first-child{border:0;padding-top:2px}
.item .row{display:flex;gap:8px;align-items:center}
.item input{border:0;background:none;padding:4px 0;font-size:16px;border-radius:0;min-height:34px}
.item input.n{font-weight:600;flex:1;min-width:0}
.item input.pr{width:84px;text-align:right;font-variant-numeric:tabular-nums;font-weight:700}
.item.flag input.n{color:var(--neg)}
.qty{display:flex;margin-right:4px;align-items:center;background:var(--chip);border-radius:10px;flex:none}
.qty button{border:0;background:none;width:30px;height:32px;font-size:18px;font-weight:700;color:var(--acc2)}
.qty span{min-width:22px;text-align:center;font-size:13px;font-weight:700}
.del{border:0;background:none;color:var(--mute);font-size:22px;width:32px;height:36px}
.who{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center}
.w{width:32px;height:32px;border:0;padding:0;border-radius:50%;display:grid;place-items:center;font-size:10px;font-weight:800;color:#fff;opacity:.25;background:center/cover;transition:.12s}
.w.on{opacity:1}
.w.all{width:auto;padding:0 12px;border-radius:16px;background:var(--chip);color:var(--mute);opacity:1;font-size:12px}
.w.all.on{background:var(--acc);color:#fff}
.unitbtn{margin-left:auto;border:0;background:none;color:var(--acc2);font-size:13px;font-weight:600;padding:6px 0}
.units{margin-top:6px;padding-left:10px;border-left:2px solid var(--line)}
.unit{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;color:var(--mute)}
.unit .who{margin:0}
.unit .w{width:28px;height:28px}
.empty{color:var(--mute);text-align:center;padding:18px 8px;font-size:14px;line-height:1.5}
.add{width:100%;margin-top:8px;border:1.5px dashed var(--line);background:none;color:var(--acc2);border-radius:14px;padding:12px;font-size:15px;font-weight:600;min-height:46px}
.tips{display:flex;gap:6px;margin-top:10px}
.tips button{flex:1;border:0;border-radius:10px;padding:10px 0;background:var(--chip);font-weight:600;font-size:13px;min-height:40px}
.tips button.on{background:var(--acc);color:#fff}
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#extras .two{grid-template-columns:1fr 1fr 1fr}
.mini{font-size:12px;color:var(--mute);margin:0 0 6px}
.bd{display:flex;align-items:center;gap:10px;padding:8px 0}
.bd .av{width:34px;height:34px;font-size:11px;margin:0;outline:0}
.bd .nm{flex:1;font-weight:600;font-size:15px}
.bd small{color:var(--mute);font-weight:500;font-size:12px}
.bd .bar{height:5px;border-radius:3px;background:var(--chip);margin-top:5px;overflow:hidden}
.bd .bar i{display:block;height:100%;border-radius:3px}
.bd b{font-variant-numeric:tabular-nums;font-size:16px}
.paid{display:flex;align-items:center;gap:10px;margin-top:8px}.paid .nm{flex:1;font-weight:600;font-size:15px}.paid input{width:110px;text-align:right}
.warn{background:rgba(229,88,74,.12);color:var(--neg);border-radius:12px;padding:10px 12px;font-size:13px;margin-top:10px}
.bar-bottom{position:fixed;left:0;right:0;bottom:0;padding:12px 16px calc(12px + env(safe-area-inset-bottom));background:linear-gradient(rgba(0,0,0,0),var(--bg) 30%);display:flex;align-items:center;gap:12px;z-index:5}
.tot{flex:none;padding-left:4px}
.tot small{display:block;font-size:12px;color:var(--mute);font-weight:600}
.tot b{font-size:24px;font-weight:800;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.btn{flex:1;border:0;border-radius:18px;padding:16px;font-weight:700;font-size:16px;background:var(--acc);color:#fff;box-shadow:0 10px 28px rgba(28,194,159,.35);min-height:54px}
.btn:disabled{opacity:.45;box-shadow:none}
.btn.wide{width:100%;flex:none}
.sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.42);opacity:0;pointer-events:none;transition:.2s;z-index:20}
.sheet{position:fixed;left:0;right:0;bottom:0;background:var(--card);border-radius:26px 26px 0 0;padding:10px 20px calc(20px + env(safe-area-inset-bottom));transform:translateY(105%);transition:.28s cubic-bezier(.2,.9,.3,1);max-height:88vh;overflow:auto;z-index:21}
.sheet.show{transform:none}
.sheet-bg.show{opacity:1;pointer-events:auto}
.grab{width:38px;height:5px;border-radius:3px;background:var(--line);margin:0 auto 14px}
.sheet h2{margin:0 0 4px;font-size:22px}
.sheet .s{color:var(--mute);font-size:14px;margin-bottom:12px}
.set{width:100%;display:flex;align-items:center;gap:12px;border:0;background:var(--chip);border-radius:14px;padding:14px;margin-top:8px;text-align:left;font-size:15px;font-weight:600;min-height:52px}
.set small{display:block;font-weight:500;color:var(--mute);font-size:12px;margin-top:2px}
.set .ic{width:22px;text-align:center}
.set.danger{color:var(--neg)}
.sw{margin-left:auto;width:50px;height:30px;border-radius:15px;background:var(--line);position:relative;flex:none;transition:.2s}
.sw:after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.2)}
.sw.on{background:var(--acc)} .sw.on:after{left:23px}
.seg{margin-left:auto;display:flex;background:var(--line);border-radius:10px;padding:2px;flex:none}.seg button{border:0;background:none;white-space:nowrap;padding:6px 10px;border-radius:8px;font-size:13px;font-weight:600;color:var(--mute)}.seg button.on{background:var(--card,#fff);color:inherit;box-shadow:0 1px 3px rgba(0,0,0,.15)}.set .go{margin-left:auto;color:var(--mute)}
.sec{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--mute);margin:18px 2px 2px}
.acct{display:flex;align-items:center;gap:12px;padding:6px 0 4px}
.acct .av{width:46px;height:46px;margin:0;outline:0}
.done{position:fixed;inset:0;background:var(--bg);display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:30px;z-index:15}
.done .ck{width:88px;height:88px;border-radius:50%;background:var(--acc);color:#fff;font-size:46px;display:grid;place-items:center;animation:pop .45s cubic-bezier(.2,1.6,.4,1)}
@keyframes pop{from{transform:scale(.3);opacity:0}}
.done h2{margin:18px 0 6px;font-size:26px}
.done p{color:var(--mute);margin:0 0 22px}
.done .btn{width:100%;max-width:340px;flex:none}
.done .pill{width:100%;max-width:340px;margin-top:10px}
.toast{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 64px);transform:translate(-50%,-20px);opacity:0;pointer-events:none;background:#101a16;color:#fff;padding:12px 18px;border-radius:14px;font-size:14px;font-weight:600;transition:.3s;z-index:40;max-width:90%;text-align:center}
.toast.show{transform:translate(-50%,0);opacity:1}
/* photo viewer: content starts below Scriptable's buttons; Back is a big pill at the bottom */
#viewer{position:fixed;inset:0;background:#000;z-index:30;display:none;flex-direction:column}
#viewer .stage{flex:1;overflow:hidden;position:relative;margin-top:calc(env(safe-area-inset-top) + 58px);touch-action:manipulation;-webkit-user-select:auto;user-select:auto}
#viewer img{position:absolute;left:0;top:0;width:100%;transform-origin:0 0;-webkit-user-select:auto;user-select:auto;-webkit-touch-callout:default}
.chosen{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.chip{display:flex;align-items:center;gap:6px;background:var(--chip);border-radius:20px;padding:4px 10px 4px 4px;font-size:14px;font-weight:600}
.chip .av{width:28px;height:28px;margin:0;font-size:10px;outline:0}
.addp{border:1.5px dashed var(--line);background:none;color:var(--acc2);border-radius:20px;padding:8px 14px;font-weight:600;font-size:14px;min-height:38px}
#pick .people{flex-wrap:wrap;overflow:visible;max-height:52vh;overflow-y:auto;gap:4px 2px}
.newbtn.armed{background:#e5484d}
.left{position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;z-index:60;padding:24px}.left.show{display:flex}.left div{background:var(--card);border-radius:20px;padding:20px;font-size:15px;line-height:1.45;color:var(--mute);max-width:320px}.left b{display:block;color:var(--ink);font-size:17px;margin-bottom:6px}
.undobar{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 90px);transform:translate(-50%,20px);opacity:0;pointer-events:none;background:#2a3b35;border:1px solid rgba(255,255,255,.18);box-shadow:0 6px 20px rgba(0,0,0,.35);color:#fff;padding:8px 8px 8px 16px;border-radius:14px;font-size:14px;font-weight:600;transition:.3s;z-index:41;display:flex;gap:12px;align-items:center}.undobar.show{transform:translate(-50%,0);opacity:1;pointer-events:auto}.undobar button{border:0;background:#1cc29f;color:#fff;border-radius:10px;padding:7px 14px;font-weight:700}
.newbtn{border:0;background:rgba(255,255,255,.16);color:#fff;border-radius:14px;padding:6px 12px;font-size:13px;font-weight:600;margin-top:12px}
#viewer .txt{flex:1;overflow:auto;margin-top:calc(env(safe-area-inset-top) + 58px);padding:16px;color:#e8eee9;font:14px/1.55 ui-monospace,Menlo,monospace;white-space:pre-wrap;-webkit-user-select:text;user-select:text}
#viewer .vbar{display:flex;gap:10px;padding:12px 16px calc(14px + env(safe-area-inset-bottom));background:#000}
#viewer .vbar button{flex:1;border:0;border-radius:16px;padding:14px;font-weight:700;background:rgba(255,255,255,.16);color:#fff;min-height:50px}
#viewer .vbar button.on{background:#fff;color:#000}
#viewer .vbar .back{flex:1.3;background:var(--acc);color:#fff}
/* connect */
#connect{padding:calc(env(safe-area-inset-top) + 64px) 20px 40px;display:none}
#connect h1{font-size:28px;margin:6px 0 4px;letter-spacing:-.5px}
#connect .lead{color:var(--mute);margin:0 0 20px;line-height:1.45}
.step{display:flex;gap:12px;margin:12px 0;font-size:15px;line-height:1.4}
.step i{flex:none;width:28px;height:28px;border-radius:50%;background:var(--acc);color:#fff;font-style:normal;font-weight:800;display:grid;place-items:center;font-size:14px}
.keyrow{display:flex;gap:8px;margin-top:16px}
.keyrow input{flex:1;font-family:ui-monospace,Menlo,monospace;font-size:14px}
.err{color:var(--neg);font-size:14px;margin-top:10px;min-height:18px}
.logo{width:64px;height:64px;border-radius:18px;background:linear-gradient(160deg,#17b893,#0b7a63);display:grid;place-items:center;font-size:32px}
</style></head><body>

<!-- ───────── CONNECT ───────── -->
<div id="connect">
 <div class="logo">🧾</div>
 <h1>Welcome to Split Receipt</h1>
 <p class="lead">Scan a receipt, choose who had what, and it lands in Splitwise. First, connect your Splitwise account. It takes about a minute.</p>
 <div class="step"><i>1</i><div>Open <b>Splitwise Apps</b> and sign in.</div></div>
 <div class="step"><i>2</i><div>Register an app with any name (e.g. "Split Receipt"). For the website you can use <span class="sel">https://example.com</span>.</div></div>
 <div class="step"><i>3</i><div>Copy the <b>API key</b> it shows, come back and paste it below.</div></div>
 <button class="pill go" style="width:100%;margin-top:8px" onclick="act('openApps')">Open Splitwise Apps ↗</button>
 <div class="keyrow"><input id="key" placeholder="Paste your API key" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="pill" onclick="act('pasteKey')">Paste</button></div>
 <div class="err" id="kerr"></div>
 <button class="btn wide" id="kgo" onclick="connect()">Connect</button>
 <p class="mini" style="margin-top:14px;text-align:center">Your key stays in the iOS Keychain on this phone. It is only sent to Splitwise.</p>
</div>

<!-- ───────── MAIN ───────── -->
<div id="main" class="hide">
<div class="hero">
 <div class="hi">
  <div class="me" id="meAv"></div>
  <div><h1 id="hello">Hi</h1><p id="sub">Who are we splitting with today?</p></div>
  <button class="gear" onclick="openSettings()" aria-label="Settings">⚙︎</button>
 </div>
 <div class="start">
  <button class="big main" onclick="scan()"><span class="ic">📷</span><span>Scan receipt<br><small>Camera or Photos</small></span></button>
  <button class="big" onclick="manual()"><span class="ic">✍️</span><span>Add manually<br><small>Type items or a total</small></span></button>
 </div>
 <button class="newbtn hide" id="newBtn" onclick="startOver(this)">🗑 Start over</button>
</div>


<div class="card hide" id="photoCard">
 <div class="lbl">Receipt</div>
 <div class="photo"><img id="thumb" onclick="viewPhoto()"><div class="t"><b id="photoMsg">Check the items against the photo</b>Tap a name or price below to fix it. In the photo, press and hold text to copy it.</div></div>
 <div class="row2"><button class="pill" id="viewBtn" onclick="viewPhoto()">🔍 View photo</button><button class="pill hide" id="aiBtn" onclick="act('reread',state())">✨ Re-read</button></div>
 <div class="hide" id="aiHint" style="font-size:12px;opacity:.6;margin-top:6px">Apple Intelligence · sends the photo to Private Cloud Compute</div>
</div>

<div class="card">
 <div class="lbl">Details</div>
 <input id="desc" placeholder="What was it for?" oninput="changed()">
 <input id="note" placeholder="Note (optional), added as a comment" maxlength="200" style="margin-top:10px" oninput="changed()">
 <div class="grid"><select id="group" onchange="pickGroup()"><option value="0">No group</option></select><input id="cur" maxlength="3" style="text-transform:uppercase;text-align:center" oninput="calc()"></div>
 <div class="grid" style="grid-template-columns:1fr 1fr"><select id="cat" onchange="changed()"></select><input id="date" type="date" onchange="calc()"></div>
</div>

<div class="card">
 <div class="lbl">Split with</div>
 <div class="chosen" id="chosen"></div>
</div>

<div class="card" id="itemsCard">
 <div class="seg"><button id="mItems" class="on" onclick="setMode('items')">By item</button><button id="mEven" onclick="setMode('even')">Split evenly</button></div>
 <div id="evenBox" class="hide"><input id="evenAmt" type="number" inputmode="decimal" placeholder="Total amount" oninput="calc()"></div>
 <div id="itemsBox">
  <div id="items"></div>
  <button class="add" onclick="addItem()">＋ Add item</button>
 </div>
</div>

<div class="card" id="extras">
 <div class="lbl">Tax, tip & discount <span style="text-transform:none;letter-spacing:0;font-weight:500">shared by what each person had</span></div>
 <div class="two"><div><p class="mini">Tax</p><input id="tax" type="number" inputmode="decimal" placeholder="0.00" oninput="calc()"></div><div><p class="mini">Tip</p><input id="tip" type="number" inputmode="decimal" placeholder="0.00" oninput="tipPct=null;calc()"></div><div><p class="mini">Discount</p><input id="disc" type="number" inputmode="decimal" placeholder="0.00" oninput="calc()"></div></div>
 <div class="tips" id="tips"></div>
</div>

<div class="card">
 <div class="lbl">Paid by</div>
 <select id="payer" onchange="payerChanged()"></select>
 <div id="paidBox" class="hide"></div>
</div>

<div class="card">
 <div class="lbl">Breakdown</div>
 <div id="sums"></div>
 <div class="warn hide" id="warn"></div>
</div>

<div class="bar-bottom"><div class="tot"><small>Total</small><b id="heroAmt">$0.00</b></div><button class="btn" id="go" onclick="review()">Review</button></div>
</div>

<!-- review -->
<div class="sheet-bg" id="revBg" onclick="closeSheets()"></div>
<div class="sheet" id="rev"><div class="grab"></div><h2 id="shTitle"></h2><div class="s" id="shSub"></div><div id="shList"></div><button class="btn wide" style="margin-top:14px" onclick="send()">Add to Splitwise</button></div>

<!-- people picker: the full friend list only shows while picking -->
<div class="sheet" id="pick"><div class="grab"></div>
 <h2>Split with</h2><div class="s">Only the people you pick stay on screen.</div>
 <input id="q" placeholder="Search friends" oninput="renderPeople()" style="margin-bottom:10px">
 <div class="people" id="people"></div>
 <div class="row2"><button class="pill" onclick="clearPeople()">Just me</button><button class="pill go" onclick="closeSheets()">Done</button></div>
</div>

<!-- settings -->
<div class="sheet" id="settings"><div class="grab"></div>
 <h2>Settings</h2>
 <div class="acct"><div class="av" id="acAv"></div><div><b id="acName"></b><div class="mini" id="acMail" style="margin:2px 0 0"></div></div></div>
 <button class="set" onclick="act('refresh')"><span class="ic">↻</span><span>Refresh friends & groups</span></button>
 <div class="sec">Scanning</div>
 <button class="set" onclick="act('install',state())"><span class="ic">⤓</span><span>Install / update the shortcut<small>If nothing opens, find it in Files → Downloads</small></span></button>
 <button class="set" onclick="act('paste')"><span class="ic">📄</span><span>Paste receipt text…<small>Text you copied from anywhere</small></span></button>
 <button class="set" onclick="toggleSet('attach')"><span class="ic">📎</span><span>Attach photo to Splitwise<small>Uploaded with the expense</small></span><span class="sw" id="sw_attach"></span></button>
 <div class="sec">Widget</div>
 <div class="set"><span class="ic">▦</span><span>Small widget tap<small>Medium and large have both buttons</small></span><span class="seg"><button id="tap_scan" onclick="setTap('scan')">Scan</button><button id="tap_open" onclick="setTap('open')">App</button></span></div>
 <div class="sec">Permissions</div>
 <button class="set" onclick="act('iosSettings',state())"><span class="ic">📋</span><span>Paste permission<small>iOS Settings → Paste from Other Apps → Allow</small></span><span class="go">↗</span></button>
 <div class="sec">Danger zone</div>
 <button class="set danger" id="rsData" onclick="confirmReset('data',this)"><span class="ic">🧹</span><span class="tx">Clear saved app data<small>Drafts, photo and cached friends. Your key stays.</small></span></button>
 <button class="set danger" id="rsKey" onclick="confirmReset('key',this)"><span class="ic">🔑</span><span class="tx">Disconnect Splitwise<small>Removes the API key from this phone</small></span></button>
 <div class="sec">About</div>
 <button class="set" onclick="act('github')"><span class="ic">🧾</span><span>SplitReceipt on GitHub<small>Made by hsjeevan</small></span><span class="go">↗</span></button>
 <p class="mini" style="text-align:center;margin-top:12px">© 2026 hsjeevan. All rights reserved.<br>Released under the MIT License.</p>
 <button class="pill" style="width:100%;margin-top:14px" onclick="closeSheets()">Close</button>
</div>

<!-- photo / text viewer -->
<div id="viewer">
 <div class="stage" id="stage"><img id="big"></div>
  <div class="vbar"><button class="back" onclick="closeViewer()">← Back</button></div>
</div>

<div class="done" id="done"><div class="ck">✓</div><h2>Added to Splitwise</h2><p id="doneSub"></p><p id="doneCheck" style="font-size:14px;margin-top:-14px"></p>
 <button class="btn" onclick="openSW()">Open Splitwise</button>
 <button class="pill hide" id="webBtn" onclick="act('openweb')">Open splitwise.com instead</button>
 <button class="pill" id="undoBtn" onclick="this.disabled=true;this.textContent='Undoing…';act('undo')">↩︎ Undo</button>
 <button class="pill" onclick="newSplit()">Start another split</button></div>
<div class="toast" id="toast"></div>
<div class="left" id="leftMsg"><div><b>Your split is saved</b>Close this screen (✕ at the top) and open SplitReceipt again to carry on.</div></div>
<div class="undobar" id="undoBar">Split cleared<button onclick="undoClear()">Undo</button></div>

<script>
var D=__DATA__;
var P=[],G=[],ME=0,COL=["#1cc29f","#5b8def","#f6a04d","#e05d8b","#8d6be8","#3fb6d3","#e5c143","#ef6a5a"];
var sel=[],items=[],ocrTotal=0,ocrTip=0,mode="items",tipPct=null,paidAmt={},hasPhoto=false,ocrText=D.ocr||"",settings=D.settings||{clip:true},last=null;
function $(i){return document.getElementById(i)}
function show(id,on){$(id).classList.toggle("hide",!on)}
function aiShow(on){show("aiBtn",on);show("aiHint",on)}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function pp(id){for(var i=0;i<P.length;i++)if(P[i].id===id)return P[i];return{id:id,name:"?",pic:""}}
function first(id){return id===ME?"You":pp(id).name.split(" ")[0]}
function ini(n){return n.split(" ").map(function(s){return s[0]||""}).join("").slice(0,2).toUpperCase()}
function color(id){var i=P.indexOf(pp(id));return COL[(i<0?0:i)%COL.length]}
function avStyle(id){var p=pp(id);return p.pic?"background-image:url("+p.pic+")":"background-color:"+color(id)}
function avTxt(id){return pp(id).pic?"":esc(ini(pp(id).name))}
function money(n){try{return new Intl.NumberFormat(undefined,{style:"currency",currency:($("cur").value||"USD").toUpperCase()}).format(n)}catch(e){return(+n).toFixed(2)}}
function r2(n){return Math.round(n*100)/100}
var outbox=[];
function act(a,data){outbox.push(JSON.stringify({a:a,data:data}))}
window.__take=function(){return outbox.length?outbox.shift():""};
function toast(t,ms){var e=$("toast");e.textContent=t;e.classList.add("show");clearTimeout(e._t);e._t=setTimeout(function(){e.classList.remove("show")},ms||2400)}
/* "You" always first, everyone else in the order they were picked */
function meFirst(){sel=[ME].concat(sel.filter(function(id){return id!==ME}))}

/* ───────── connect ───────── */
function showConnect(msg){show("main",false);$("connect").style.display="block";closeSheets();$("done").style.display="none";$("kerr").textContent=msg||"";$("kgo").disabled=false;$("kgo").textContent="Connect"}
function connect(){var k=$("key").value.trim();if(k.length<20){$("kerr").textContent="That doesn't look like a Splitwise API key.";return}$("kerr").textContent="";$("kgo").disabled=true;$("kgo").textContent="Checking…";act("connect",{key:k})}
window.keyPasted=function(k){$("key").value=k||"";if(!k)toast("Clipboard is empty")};
window.connectFailed=function(m){$("kgo").disabled=false;$("kgo").textContent="Connect";$("kerr").textContent=m};

/* ───────── boot / reset ───────── */
var sending=false;
// fresh friends and groups arrived after start(): update the lists, never the form
var CATS=[];
function renderCats(cats){CATS=cats||[];var v=$("cat").value,groups={};CATS.forEach(function(c){(groups[c.parent]=groups[c.parent]||[]).push(c)});
 $("cat").innerHTML="<option value=''>Category</option>"+Object.keys(groups).map(function(g){return"<optgroup label='"+esc(g)+"'>"+groups[g].map(function(c){return"<option value='"+c.id+"'>"+esc(c.name)+"</option>"}).join("")+"</optgroup>"}).join("");
 if(v)$("cat").value=v}
// guess a category from the store name and receipt text; names come from the account's own list
var CAT_GUESS=[[/restaurant|cafe|caf\u00e9|grill|kitchen|pizza|burger|taco|sushi|dosa|biryani|chutney|bistro|bar\b|diner|coffee|bakery|tip|gratuity|server|table/i,/dining|restaurant/i],
 [/grocery|groceries|market|kroger|publix|walmart|costco|aldi|trader joe|whole foods|target|safeway|patel/i,/grocer/i],
 [/\bgas\b|fuel|shell|chevron|exxon|bp\b|gallons?/i,/gas|fuel/i]];
function guessCat(text){for(var i=0;i<CAT_GUESS.length;i++)if(CAT_GUESS[i][0].test(text)){var c=CATS.filter(function(c){return CAT_GUESS[i][1].test(c.name)})[0];if(c)return c.id}
 var g=CATS.filter(function(c){return/^general$/i.test(c.name)})[0];return g?g.id:""}
function aiCat(n){n=String(n||"").toLowerCase().trim();if(!n)return"";var c=CATS.filter(function(c){return c.name.toLowerCase()===n})[0]||CATS.filter(function(c){var m=c.name.toLowerCase();return m.indexOf(n)>=0||n.indexOf(m)>=0})[0];return c?String(c.id):""}
function catName(){var o=$("cat").selectedOptions[0];return o&&o.value?o.text:""}
window.refreshData=function(data){renderCats(data.cats);P=data.people;G=data.groups;var g=$("group").value;
 $("group").innerHTML="<option value='0'>No group</option>"+G.map(function(x){return"<option value='"+x.id+"'>"+esc(x.name)+"</option>"}).join("");
 $("group").value=G.some(function(x){return String(x.id)===g})?g:"0";renderPeople()};
window.start=function(data,opts){
 opts=opts||{};
 P=data.people;G=data.groups;ME=data.me.id;renderCats(data.cats);
 $("connect").style.display="none";show("main",true);
 var me=pp(ME);$("hello").textContent="Hi, "+(data.me.name||"there")+" 👋";
 $("meAv").setAttribute("style",me.pic?"background-image:url("+me.pic+")":"");$("meAv").textContent=me.pic?"":ini(data.me.name||"?");
 $("acAv").setAttribute("style",avStyle(ME));$("acAv").textContent=avTxt(ME);$("acName").textContent=data.me.full||data.me.name;$("acMail").textContent=data.me.email||"";
 $("group").innerHTML="<option value='0'>No group</option>"+G.map(function(g){return"<option value='"+g.id+"'>"+esc(g.name)+"</option>"}).join("");
 resetForm(data.me.cur);
 if(opts.hasPhoto){hasPhoto=true;show("photoCard",true);show("viewBtn",true);aiShow(true)}
 if(opts.draft)applyDraft(opts.draft,!!opts.receipt);
 if(opts.receipt)loadReceipt(opts.receipt);
 if(opts.draft&&opts.draft.ocr&&!opts.receipt)setOcr(opts.draft.ocr);
 if(opts.photo)setPhoto(opts.photo);
 if(opts.manual)setTimeout(manual,300);
 if(opts.notice)setTimeout(function(){toast(opts.notice,3200)},400);
 if(data.offline)setTimeout(function(){toast("Offline — using saved friends",3000)},600);
};
function today(){var d=new Date();return d.getFullYear()+"-"+("0"+(d.getMonth()+1)).slice(-2)+"-"+("0"+d.getDate()).slice(-2)}
function resetForm(cur){$("date").value=today();ocrText="";sel=[ME];items=[];paidAmt={};tipPct=null;ocrTotal=0;ocrTip=0;mode="items";$("desc").value="";$("note").value="";$("cat").value="";$("group").value="0";$("cur").value=cur||"USD";$("tax").value="";$("tip").value="";$("disc").value="";$("evenAmt").value="";hasPhoto=false;$("thumb").removeAttribute("src");$("big").removeAttribute("src");show("photoCard",false);aiShow(false);setMode("items");renderPeople();renderItems()}
var cleared=null;
function startOver(b){if(!b.classList.contains("armed")){b.classList.add("armed");b.textContent="Tap again to clear";clearTimeout(b._t);b._t=setTimeout(function(){b.classList.remove("armed");b.textContent="🗑 Start over"},3000);return}
 clearTimeout(b._t);b.classList.remove("armed");b.textContent="🗑 Start over";cleared=state();resetForm($("cur").value);show("newBtn",false);act("clearDraft",{keep:true});window.scrollTo(0,0);
 var u=$("undoBar");u.classList.add("show");clearTimeout(u._t);u._t=setTimeout(function(){u.classList.remove("show");cleared=null},6000)}
function undoClear(){var u=$("undoBar");u.classList.remove("show");if(!cleared)return;var d=cleared;cleared=null;applyDraft(d,false);if(d.hasPhoto)act("restorePhoto");toast("Restored")}
function newSplit(){$("done").style.display="none";resetForm($("cur").value);show("newBtn",false);act("clearDraft");window.scrollTo(0,0)}

/* ───────── drafts (autosaved, so an accidental close loses nothing) ───────── */
function state(){return{ocr:ocrText,date:$("date").value,sel:sel,items:items,desc:$("desc").value,note:$("note").value,cat:$("cat").value,group:$("group").value,payer:$("payer").value,cur:$("cur").value,mode:mode,tax:$("tax").value,tip:$("tip").value,disc:$("disc").value,even:$("evenAmt").value,paid:paidAmt,ocrTotal:ocrTotal,ocrTip:ocrTip,hasPhoto:hasPhoto}}
var saveT=null;function changed(){var has=items.length||sel.length>1||$("desc").value||$("evenAmt").value||hasPhoto;show("newBtn",!!has);clearTimeout(saveT);saveT=setTimeout(function(){if(has)act("draft",state())},500)}
function applyDraft(d,peopleOnly){
 sel=(d.sel||[ME]).filter(function(id){return id===ME||P.some(function(p){return p.id===id})});meFirst();
 $("desc").value=d.desc||"";$("note").value=d.note||"";$("cat").value=d.cat||"";$("group").value=d.group||"0";$("cur").value=d.cur||$("cur").value;if(d.date)$("date").value=d.date;
 if(!peopleOnly){items=(d.items||[]).map(normItem);$("tax").value=d.tax||"";$("tip").value=d.tip||"";$("disc").value=d.disc||"";$("evenAmt").value=d.even||"";paidAmt=d.paid||{};ocrTotal=d.ocrTotal||0;ocrTip=d.ocrTip||0;setMode(d.mode||"items")}
 renderPeople();if(d.payer)$("payer").value=d.payer;payerChanged();renderItems();
}

/* ───────── receipt / photo ───────── */
function normItem(i){var q=Math.max(1,i.qty|0);var it={name:i.name||"",price:+i.price||0,qty:q,who:(i.who||sel).slice(),byUnit:!!i.byUnit,units:i.units||null};if(it.byUnit&&(!it.units||Array.isArray(it.units)))it.units=mkUnits(it);return it}
window.loadReceipt=function(r){items=r.items.map(function(i){return normItem({name:i.name,price:i.price,qty:i.qty,who:sel.slice()})});$("tax").value=r.tax||"";$("tip").value=r.tip||"";$("disc").value=r.discount||"";tipPct=null;ocrTotal=r.total||0;ocrTip=r.tip||0;var k=r.keep;if(!k||r.date||!$("date").value)$("date").value=r.date||today();if(!k||r.store||!$("desc").value.trim()){$("desc").value="";if(r.store)$("desc").value=r.store.split(/(\s+)/).map(function(w){return(/^[A-Z&'-]{1,3}$/.test(w)||/\d/.test(w))?w:w.charAt(0).toUpperCase()+w.slice(1).toLowerCase()}).join("")}var ac=aiCat(r.category);if(ac)$("cat").value=ac;else if(!k||!$("cat").value)$("cat").value=guessCat((r.store||"")+"\n"+(ocrText||""));$("photoMsg").textContent=r.checked?"✓ Items add up to the receipt":"Check the items against the photo";aiShow(hasPhoto);setMode("items");renderItems();show("photoCard",true);$("thumb").style.display=hasPhoto?"":"none";show("viewBtn",hasPhoto);changed()};
window.clearPhoto=function(){hasPhoto=false;aiShow(false);$("thumb").removeAttribute("src");$("big").removeAttribute("src")};
window.setPhoto=function(b64){aiShow(true);var src="data:image/jpeg;base64,"+b64;$("thumb").src=src;$("big").src=src;hasPhoto=true;show("photoCard",true);show("viewBtn",true);$("thumb").style.display=""};
window.setOcr=function(t){ocrText=t||""};
function scan(){act("scan",state())}
function manual(){setMode("items");if(!items.length)addItem();else document.getElementById("itemsCard").scrollIntoView({behavior:"smooth"})}
/* in-page viewer: WebKit Live Text works on the <img> (press and hold text); Quick Look in Scriptable has no Live Text */
function viewPhoto(){if(hasPhoto)openViewer()}
/* in-page viewer (used when the native Quick Look viewer is unavailable) */
var Z={s:1,x:0,y:0};
function applyZ(){$("big").style.transform="translate("+Z.x+"px,"+Z.y+"px) scale("+Z.s+")"}
window.openViewer=function(){$("viewer").style.display="flex";Z={s:1,x:0,y:0};applyZ()};
function closeViewer(){$("viewer").style.display="none"}
(function(){var st=null,lastTap=0;var el=function(){return $("stage")};
 document.addEventListener("touchstart",function(e){if(!e.target.closest||!e.target.closest("#stage"))return;var t=e.touches;
  if(t.length===2){st={d:Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY),s:Z.s,cx:(t[0].clientX+t[1].clientX)/2,cy:(t[0].clientY+t[1].clientY)/2,x:Z.x,y:Z.y}}
  else if(t.length===1){var now=Date.now();if(now-lastTap<300){var r=el().getBoundingClientRect(),px=t[0].clientX-r.left,py=t[0].clientY-r.top;if(Z.s>1.1)Z={s:1,x:0,y:0};else{Z.s=2.5;Z.x=px-(px-Z.x)*2.5;Z.y=py-(py-Z.y)*2.5}applyZ();st=null;e.preventDefault()}else st=Z.s>1.05?{px:t[0].clientX,py:t[0].clientY,x:Z.x,y:Z.y,s:Z.s,one:1}:null;lastTap=now;return}
  e.preventDefault()},{passive:false});
 document.addEventListener("touchmove",function(e){if(!st)return;var t=e.touches;
  if(t.length===2&&st.d){var r=el().getBoundingClientRect(),d=Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY),s=Math.min(6,Math.max(1,st.s*d/st.d)),cx=st.cx-r.left,cy=st.cy-r.top;Z.s=s;Z.x=cx-(cx-st.x)*s/st.s;Z.y=cy-(cy-st.y)*s/st.s}
  else if(t.length===1&&st.one){Z.x=st.x+t[0].clientX-st.px;Z.y=st.y+t[0].clientY-st.py}
  applyZ();e.preventDefault()},{passive:false});
 document.addEventListener("touchend",function(){if(Z.s<=1.02){Z={s:1,x:0,y:Z.s<=1.02&&Math.abs(Z.y)<200?Math.min(0,Z.y):Z.y};}st=null;applyZ()});
})();

/* ───────── people ───────── */
function pickGroup(){var g=G.filter(function(g){return g.id==$("group").value})[0];if(g){sel=g.members.filter(function(id){return P.some(function(p){return p.id===id})});if(sel.indexOf(ME)<0)sel.unshift(ME);meFirst();items.forEach(function(i){i.who=sel.slice();i.units=i.byUnit?mkUnits(i):null})}renderPeople();renderItems()}
function clearPeople(){sel=[ME];paidAmt={};items.forEach(function(i){i.who=[ME];if(i.units)i.units=mkUnits(i)});renderPeople();renderItems()}
function openPick(){$("q").value="";renderPeople();$("pick").classList.add("show");$("revBg").classList.add("show")}
function tog(id){if(id===ME)return;var k=sel.indexOf(id);if(k>=0){sel.splice(k,1);delete paidAmt[id];items.forEach(function(i){i.who=i.who.filter(function(w){return w!==id});if(i.units)delete i.units[id]})}else{sel.push(id);items.forEach(function(i){if(i.who.length===sel.length-1)i.who.push(id)})}meFirst();renderPeople();renderItems()}
function renderPeople(){
 var q=$("q").value.trim().toLowerCase();
 var list=[ME].concat(sel.filter(function(id){return id!==ME}));
 P.forEach(function(p){if(list.indexOf(p.id)<0)list.push(p.id)});
 if(q)list=list.filter(function(id){return id===ME||pp(id).name.toLowerCase().indexOf(q)>=0});
 $("chosen").innerHTML=sel.map(function(id){return"<span class='chip'><span class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</span>"+esc(first(id))+"</span>"}).join("")+"<button class='addp' onclick='openPick()'>＋ "+(sel.length>1?"Edit":"Add people")+" ▾</button>";
 $("people").innerHTML=list.map(function(id){var p=pp(id),on=sel.indexOf(id)>=0;return"<button class='p "+(on?"on":"")+(id===ME?" me":"")+"' onclick='tog("+id+")'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div>"+esc(id===ME?"You":p.name.split(" ")[0])+"<span class='r'>"+(id===ME?"":p.recent?"RECENT":"")+"</span></button>"}).join("");
 var cur=$("payer").value;
 $("payer").innerHTML=sel.map(function(id){return"<option value='"+id+"'>"+esc(id===ME?"You":pp(id).name)+"</option>"}).join("")+(sel.length>1?"<option value='multi'>Multiple people…</option>":"");
 $("payer").value=cur==="multi"&&sel.length>1?"multi":(sel.indexOf(+cur)>=0?cur:String(ME));
 payerChanged();
}

/* ───────── items with quantities ───────── */
function setMode(m){mode=m;$("mItems").className=m==="items"?"on":"";$("mEven").className=m==="even"?"on":"";show("itemsBox",m==="items");show("evenBox",m==="even");show("extras",m==="items");calc()}
function addItem(){items.push(normItem({name:"",price:0,qty:1,who:sel.slice()}));renderItems();var ins=document.querySelectorAll(".item input.n");if(ins.length)ins[ins.length-1].focus()}
/* split by count: for 5 items, You 2 and Shreya 3. Starts as an even spread, leftovers to the first people */
function mkUnits(it){var ppl=it.who.length?it.who:sel,u={},b=Math.floor(it.qty/ppl.length),r=it.qty-b*ppl.length;ppl.forEach(function(id,k){u[id]=b+(k<r?1:0)});return u}
function took(it){return Object.keys(it.units||{}).reduce(function(a,k){return a+(sel.indexOf(+k)>=0?it.units[k]:0)},0)}
function setQty(i,d){var it=items[i];it.qty=Math.max(1,Math.min(50,it.qty+d));if(it.qty===1){it.byUnit=false;it.units=null}
 if(it.byUnit){var over=took(it)-it.qty;for(var k=sel.length-1;k>=0&&over>0;k--){var id=sel[k],n=it.units[id]||0,cut=Math.min(n,over);it.units[id]=n-cut;over-=cut}}renderItems()}
function byUnit(i){var it=items[i];it.byUnit=!it.byUnit;it.units=it.byUnit?mkUnits(it):null;renderItems()}
function cnt(i,id,d){var it=items[i],n=(it.units[id]||0)+d;if(n<0)return;if(d>0&&took(it)>=it.qty){toast("All "+it.qty+" are taken. Lower someone else first.");return}it.units[id]=n;renderItems()}
function avBtn(on,id,click){return"<button class='w "+(on?"on":"")+"' style='"+avStyle(id)+"' onclick='"+click+"'>"+avTxt(id)+"</button>"}
function renderItems(){
 if(!items.length){$("items").innerHTML="<div class='empty'>No items yet.<br>Scan a receipt, or tap <b>Add item</b>.</div>";return calc()}
 $("items").innerHTML=items.map(function(it,i){
  var qb="<div class='qty'><button onclick='setQty("+i+",-1)' aria-label='Fewer'>−</button><span>×"+it.qty+"</span><button onclick='setQty("+i+",1)' aria-label='More'>+</button></div>";
  var all=it.who.length===sel.length&&sel.length>1,flag=/^Item( \d+)?$/.test(it.name)||!it.name;
  var h="<div class='item"+(flag?" flag":"")+"'><div class='row'><input class='n' value='"+esc(it.name)+"' placeholder='Item name' oninput='items["+i+"].name=this.value;changed()'>"+
   "<input class='pr' type='number' inputmode='decimal' value='"+(it.price||"")+"' placeholder='0.00' oninput='items["+i+"].price=parseFloat(this.value)||0;calc()'><button class='del' onclick='items.splice("+i+",1);renderItems()' aria-label='Remove'>×</button></div>";
  if(it.byUnit){var t=took(it),each=it.price/it.qty;h+="<div class='who'>"+qb+"<span class='mini' style='margin:0 0 0 6px;color:"+(t===it.qty?"var(--acc2)":"var(--neg)")+"'>"+(t===it.qty?"✓ all "+it.qty+" assigned":t+" of "+it.qty+" assigned")+"</span></div><div class='units'>"+sel.map(function(id){var n=it.units[id]||0;return"<div class='unit'><span class='av' style='width:28px;height:28px;margin:0;font-size:10px;outline:0;"+avStyle(id)+"'>"+avTxt(id)+"</span><span style='flex:1;color:var(--ink);font-weight:600;font-size:14px'>"+esc(first(id))+"</span><div class='qty'><button onclick='cnt("+i+","+id+",-1)' aria-label='One less'>−</button><span>"+n+"</span><button onclick='cnt("+i+","+id+",1)' aria-label='One more'>+</button></div><b style='width:70px;text-align:right;font-size:14px;color:var(--ink)'>"+money(each*n)+"</b></div>"}).join("")+"</div>"}
  else{h+="<div class='who'>"+qb+(sel.length>1?"<button class='w all "+(all?"on":"")+"' onclick='allOf("+i+")'>All</button>":"")+sel.map(function(id){return avBtn(it.who.indexOf(id)>=0,id,"tw("+i+","+id+")")}).join("")+"</div>"}
  if(it.qty>1&&it.price)h+="<div class='mini' style='margin:6px 0 0'>"+money(it.price)+" for "+it.qty+" · "+money(it.price/it.qty)+" each</div>";
  if(it.qty>1&&sel.length>1)h+="<div class='who'><button class='unitbtn' onclick='byUnit("+i+")'>"+(it.byUnit?"Share all "+it.qty+" equally instead":"Split by count (e.g. 2 + 3) →")+"</button></div>";
  return h+"</div>"}).join("");
 calc();
}
function allOf(i){items[i].who=items[i].who.length===sel.length?[]:sel.slice();renderItems()}
function tw(i,id){var w=items[i].who,k=w.indexOf(id);k<0?w.push(id):w.splice(k,1);renderItems()}
function assigned(it){return it.byUnit?took(it)===it.qty:it.who.length>0}
function subtotal(){return items.reduce(function(s,i){return s+(assigned(i)?i.price||0:0)},0)}
function renderTips(){$("tips").innerHTML=[0,15,18,20,25].map(function(p){return"<button class='"+(tipPct===p?"on":"")+"' onclick='setTip("+p+")'>"+(p?p+"%":"None")+"</button>"}).join("")}
function setTip(p){tipPct=p;$("tip").value=p?r2(subtotal()*p/100).toFixed(2):"";calc()}

/* ───────── money ───────── */
function split(total,ids,weights,payer){if(!weights.some(function(w){return w>0}))weights=ids.map(function(){return 1});var cents=Math.round(total*100),sumW=weights.reduce(function(a,b){return a+b},0),out={},acc=0;ids.forEach(function(id,k){out[id]=sumW?Math.floor(cents*weights[k]/sumW):0;acc+=out[id]});var order=[payer].concat(ids.filter(function(i){return i!==payer})).filter(function(i){return weights[ids.indexOf(i)]>0});for(var j=0;acc<cents&&order.length;j++){out[order[j%order.length]]++;acc++}Object.keys(out).forEach(function(k){out[k]/=100});return out}
function compute(){
 var multi=$("payer").value==="multi",payer=multi?ME:(+$("payer").value||ME),c;
 if(mode==="even"){var t=r2(parseFloat($("evenAmt").value)||0);c={owed:split(t,sel,sel.map(function(){return 1}),payer),total:t,payer:payer,sub:t}}
 else{var base={};sel.forEach(function(id){base[id]=0});
  items.forEach(function(it){if(!it.price)return;
   if(it.byUnit)sel.forEach(function(id){base[id]+=it.price/it.qty*(it.units[id]||0)});
   else if(it.who.length)it.who.forEach(function(id){if(id in base)base[id]+=it.price/it.who.length})});
  var sub=subtotal(),total=r2(sub+(parseFloat($("tax").value)||0)+(parseFloat($("tip").value)||0)-(parseFloat($("disc").value)||0));
  c={owed:split(total,sel,sel.map(function(id){return base[id]}),payer),total:total,payer:payer,sub:sub}}
 c.multi=multi;c.paid={};if(multi)sel.forEach(function(id){if(paidAmt[id])c.paid[id]=r2(paidAmt[id])});else c.paid[payer]=c.total;
 c.paidSum=r2(Object.keys(c.paid).reduce(function(a,k){return a+c.paid[k]},0));return c}
function payerChanged(){var multi=$("payer").value==="multi";show("paidBox",multi);if(multi)renderPaid();calc()}
function renderPaid(){$("paidBox").innerHTML=sel.map(function(id){return"<div class='paid'><div class='av' style='width:32px;height:32px;margin:0;font-size:11px;"+avStyle(id)+"'>"+avTxt(id)+"</div><span class='nm'>"+esc(id===ME?"You":pp(id).name)+"</span><input type='number' inputmode='decimal' placeholder='0.00' value='"+(paidAmt[id]||"")+"' oninput='paidAmt["+id+"]=parseFloat(this.value)||0;calc()'></div>"}).join("")+"<div id='paidLeft' class='mini' style='margin-top:8px'></div>"}
function calc(){
 if(tipPct)$("tip").value=r2(subtotal()*tipPct/100).toFixed(2);
 renderTips();
 var c=compute(),max=Math.max.apply(null,sel.map(function(id){return c.owed[id]||0}).concat([0.01]));
 $("heroAmt").textContent=money(c.total);
 $("sums").innerHTML=sel.map(function(id){var v=c.owed[id]||0;return"<div class='bd'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><div style='flex:1'><div style='display:flex;justify-content:space-between'><span class='nm'>"+esc(id===ME?"You":pp(id).name)+(c.paid[id]?" <small>paid"+(c.multi?" "+money(c.paid[id]):"")+"</small>":"")+"</span><b>"+money(v)+"</b></div><div class='bar'><i style='width:"+(v/max*100)+"%;background:"+color(id)+"'></i></div></div></div>"}).join("");
 var warns=[],un=items.filter(function(i){return i.price&&!assigned(i)}).length;
 if(mode==="items"&&un)warns.push(un+" item"+(un>1?"s aren't":" isn't")+" assigned to anyone");
 var onReceipt=r2(c.sub+(parseFloat($("tax").value)||0)+ocrTip-(parseFloat($("disc").value)||0));if(mode==="items"&&ocrTotal&&Math.abs(ocrTotal-onReceipt)>0.01)warns.push("The receipt says "+money(ocrTotal)+" but items + tax − discount come to "+money(onReceipt)+".");
 var cur=($("cur").value||"").trim(),curBad=!/^[A-Za-z]{3}$/.test(cur);if(curBad)warns.push("Currency should be a 3-letter code like USD or INR.");
 var g=G.filter(function(g){return g.id==$("group").value})[0],out=g?sel.filter(function(id){return g.members.indexOf(id)<0}):[];
 if(out.length)warns.push(out.map(first).join(", ")+(out.length>1?" aren't":" isn't")+" in "+g.name+". Pick No group or remove them.");
 var pend=mode==="items"&&un>0;if(c.total<0&&!pend)warns.push("The total can't be negative.");
 var neg=pend?[]:sel.filter(function(id){return(c.owed[id]||0)<0});
 if(neg.length)warns.push(neg.map(first).join(", ")+(neg.length>1?"'s shares are":"'s share is")+" below zero. Move the discount to more people.");
 $("warn").innerHTML=warns.map(esc).join("<br>");show("warn",warns.length>0);
 var left=r2(c.total-c.paidSum),paidBad=c.multi&&Math.abs(left)>0.005;
 if(c.multi&&$("paidLeft"))$("paidLeft").textContent=paidBad?(left>0?money(left)+" still to assign":money(-left)+" too much"):"✓ Adds up to "+money(c.total);
 $("go").disabled=sending||c.total<=0||sel.length<2||(mode==="items"&&un>0)||paidBad||curBad||out.length>0||neg.length>0;
 $("go").textContent=sending?"Adding…":sel.length<2?"Pick a friend":c.total<=0?"Add items":paidBad?"Fix who paid":(curBad||out.length||neg.length)?"Fix the warning":"Review";
 changed();
}

/* ───────── review & send ───────── */
function closeSheets(){["rev","settings","pick"].forEach(function(id){$(id).classList.remove("show")});$("revBg").classList.remove("show");disarm()}
function review(){var c=compute();last=c;
 $("shTitle").textContent=$("desc").value||"Receipt split";
 $("shSub").textContent=money(c.total)+((parseFloat($("disc").value)||0)?" (discount −"+money(parseFloat($("disc").value))+")":"")+" · paid by "+(c.multi?Object.keys(c.paid).map(function(k){return first(+k)+" "+money(c.paid[k])}).join(", "):first(c.payer))+($("group").value!="0"?" · "+$("group").selectedOptions[0].text:"")+(catName()?" · "+catName():"")+($("note").value.trim()?" · “"+$("note").value.trim()+"”":"");
 $("shList").innerHTML=sel.map(function(id){var net=r2((c.paid[id]||0)-(c.owed[id]||0));return"<div class='bd'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><span class='nm'>"+esc(id===ME?"You":pp(id).name)+"<br><small>share "+money(c.owed[id]||0)+(c.paid[id]?" · paid "+money(c.paid[id]):"")+"</small></span><b style='color:"+(Math.abs(net)<0.005?"var(--mute)":net>0?"var(--acc2)":"var(--neg)")+"'>"+(Math.abs(net)<0.005?"settled":(net>0?"gets back ":"owes ")+money(Math.abs(net)))+"</b></div>"}).join("");
 $("rev").classList.add("show");$("revBg").classList.add("show")}
function send(){if(sending)return;sending=true;var c=last,details=mode==="items"?items.filter(function(i){return i.price&&assigned(i)}).map(function(i,k){return(i.qty>1?i.qty+"× ":"")+(i.name.trim()||"Item "+(k+1))+" "+i.price.toFixed(2)+" ("+(i.byUnit?sel.filter(function(id){return i.units[id]}).map(function(id){return first(id)+" "+i.units[id]}).join(", "):i.who.map(first).join(", "))+")"}).join("\n"):"Split evenly";
 if(mode==="items"){var tx=parseFloat($("tax").value)||0,tp=parseFloat($("tip").value)||0;if(tx)details+="\nTax "+tx.toFixed(2);if(tp)details+="\nTip "+tp.toFixed(2);var dc=parseFloat($("disc").value)||0;if(dc)details+="\nDiscount -"+dc.toFixed(2)}
 closeSheets();$("go").disabled=true;$("go").textContent="Adding…";
 act("submit",{hasPhoto:hasPhoto,date:$("date").value,desc:$("desc").value.trim()||"Receipt split",note:$("note").value.trim(),cat:+$("cat").value||0,cur:($("cur").value||"USD").toUpperCase(),group:+$("group").value,owed:c.owed,paid:c.paid,total:c.total,details:details+"\n— via SplitReceipt"})}
window.sent=function(ok,msg){sending=false;if(ok){$("doneSub").textContent=msg;$("doneCheck").textContent="Checking Splitwise…";$("doneCheck").style.color="";$("undoBtn").disabled=false;$("undoBtn").textContent="↩︎ Undo";document.querySelector(".done h2").textContent="Added to Splitwise";document.querySelector(".done .ck").textContent="✓";$("done").style.display="flex"}else{toast(msg+" Your split is saved, so you can try again.",5000);calc()}};
window.verified=function(ok,msg){var e=$("doneCheck");e.textContent=msg;e.style.color=ok?"var(--acc2)":"var(--neg)"};
window.undone=function(ok,msg){var b=$("undoBtn");b.textContent=msg;if(ok){document.querySelector(".done h2").textContent="Expense removed";document.querySelector(".done .ck").textContent="↩︎"}else b.disabled=false};
function openSW(){act("open");show("webBtn",true)}

/* ───────── settings ───────── */
function syncSw(){$("sw_attach").className="sw"+(settings.attach!==false?" on":"");var t=settings.smallTap==="open"?"open":"scan";$("tap_scan").className=t==="scan"?"on":"";$("tap_open").className=t==="open"?"on":""}
function setTap(v){settings.smallTap=v;syncSw();act("setting",{smallTap:v});toast(v==="scan"?"Small widget: tap to scan":"Small widget: tap to open the app")}
function toggleSet(k){settings[k]=settings[k]===false;syncSw();var o={};o[k]=settings[k];act("setting",o)}
function openSettings(){syncSw();$("settings").classList.add("show");$("revBg").classList.add("show")}
function disarm(){[["rsData","Clear saved app data"],["rsKey","Disconnect Splitwise"]].forEach(function(a){var b=$(a[0]);if(b.dataset.armed){b.dataset.armed="";b.querySelector(".tx").firstChild.textContent=a[1]}})}
function confirmReset(what,b){if(!b.dataset.armed){disarm();b.dataset.armed="1";b.querySelector(".tx").firstChild.textContent="Tap again to confirm";return}act("reset",{what:what})}

/* boot */
if(D.data)start(D.data,{draft:D.draft,receipt:D.receipt,notice:D.notice,ai:D.ai,manual:D.manual,hasPhoto:D.hasPhoto});
else if(D.notice)setTimeout(function(){toast(D.notice,3200)},400);else showConnect(D.loadErr);
</script></body></html>`;

// ─────────────────────────── NATIVE LOOP ───────────────────────────
const page = HTML.replace("__DATA__", () => JSON.stringify(boot).replace(/</g, "\\u003c"));
const wv = new WebView();
let open = true, lastId = null;
// Show the web view FIRST, then load into it (a page loaded off-screen sometimes never paints on iOS).
wv.present(true).then(() => { open = false; });
await sleep(150);
await wv.loadHTML(page);
for (const ms of [300, 900]) {
  await sleep(ms);
  await wv.evaluateJavaScript("document.body.style.transform='translateZ(0)';void document.body.offsetHeight;document.body.style.transform='';window.scrollBy(0,1);window.scrollBy(0,-1);1").catch(() => {});
}
const js = s => (open ? wv.evaluateJavaScript(s + ";1").catch(() => {}) : Promise.resolve());
const J = v => JSON.stringify(v);
if (photo) await js("setPhoto(" + J(photo) + ")");
if (ocrText) await js("setOcr(" + J(ocrText) + ")");
let fresh = null;
if (refreshing) refreshing.then(r => { fresh = r; });

// Leaving for another app: when a scan started this script the link only opens once the script
// ends, and in either mode the script can stall while the app is in the background. So save the
// split, end the script and ask for a reopen; the split and photo restore automatically.
const leave = async (url, draft, quiet) => {
  if (draft && Object.keys(draft).length) writeJSON(STATE, { ...draft, at: Date.now() });
  if (!quiet) await js("closeSheets();$('leftMsg').classList.add('show')");
  Safari.open(url); open = false;
};
const dropFiles = (...files) => files.forEach(f => { if (fm.fileExists(f)) fm.remove(f); });

while (open) {
  // Poll the page for taps (a pending callback-style evaluateJavaScript stopped the view painting on iOS).
  let raw = "";
  try { raw = await wv.evaluateJavaScript("window.__take ? window.__take() : ''"); }
  catch (e) { if (!open) break; }
  if (!open) break;
  if (fresh) {
    const r = fresh; fresh = null;
    if (r.d) { data = r.d; await js("refreshData(" + J(data) + ")"); }
    else if (r.e && r.e.auth) await js("showConnect(" + J("Your Splitwise key stopped working. Connect again.") + ")");
    else await js("toast('Offline · showing saved friends',2600)");
  }
  if (!raw) { await sleep(250); continue; }
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { continue; }
  const d = msg.data || {};

  switch (msg.a) {
    case "openApps": await Safari.openInApp("https://secure.splitwise.com/apps", false); break;
    case "pasteKey": await js("keyPasted(" + J((Pasteboard.paste() || "").trim()) + ")"); break;
    case "connect": {
      Keychain.set(KC_SW, d.key);
      try { data = await loadData(); await js("start(" + J(data) + ",{notice:" + J("Connected — welcome, " + data.me.name + "!") + "})"); }
      catch (e) { Keychain.remove(KC_SW); await js("connectFailed(" + J("Splitwise didn't accept that key (" + String(e.message || e).slice(0, 80) + ")") + ")"); }
      break;
    }
    case "draft": writeJSON(STATE, { ...d, at: Date.now() }); break;
    case "clearDraft": {
      // "Start over" keeps the photo aside for a few seconds so Undo can bring it back
      const bak = PHOTO + ".bak";
      if (d.keep && fm.fileExists(PHOTO)) { dropFiles(bak); fm.move(PHOTO, bak); }
      dropFiles(STATE, PHOTO); photo = ""; break;
    }
    case "restorePhoto": {
      const bak = PHOTO + ".bak";
      if (fm.fileExists(bak)) { dropFiles(PHOTO); fm.move(bak, PHOTO); photo = fm.readString(PHOTO); await js("setPhoto(" + J(photo) + ")"); }
      break;
    }
    case "github": await Safari.openInApp("https://github.com/hsjeevan/SplitReceipt", false); break;
    case "loadPhoto": if (fm.fileExists(PHOTO)) await js("setPhoto(" + J(fm.readString(PHOTO)) + ")"); break;
    // Links to other apps open only once this script ends (always so when a scan started it),
    // so save the split and end: it is restored on the next open. Scan must end anyway, because
    // the shortcut's Run Script step can't start this script while it is still running.
    case "scan": await leave(SCAN_URL, d, true); break;
    case "reread": await leave(SCAN_URL + "&input=text&text=reread", d, true); break;
    case "paste": {
      const s = splitScan(Pasteboard.paste() || "");
      if (!s.text.trim()) { await js(`toast("Clipboard is empty")`); break; }
      const r = parseReceipt(s.text); r.date = receiptDate(s.text);
      if (s.b64.length > 100) { photo = s.b64; fm.writeString(PHOTO, photo); await js("setPhoto(" + J(photo) + ")"); }
      else { photo = ""; dropFiles(PHOTO); await js("clearPhoto()"); }
      await js("closeSheets();setOcr(" + J(s.text) + ");loadReceipt(" + J(r) + ");toast(" + J(foundMsg(r)) + ",3200)");
      break;
    }
    case "setting": Object.assign(settings, d); writeJSON(SETTINGS, settings); break;
    case "iosSettings": await leave("app-settings:", d); break;
    case "install": await leave(INSTALL_URL, d); break;
    case "refresh":
      try { data = await loadData(); await js("closeSheets();refreshData(" + J(data) + ");toast('Friends & groups refreshed')"); }
      catch (e) { await js("toast(" + J("Couldn't refresh: " + (e.message || e)) + ")"); }
      break;
    case "reset":
      dropFiles(CACHE, STATE, PHOTO, SETTINGS); photo = ""; Object.assign(settings, { attach: true, smallTap: "scan" });
      if (d.what === "key") { Keychain.remove(KC_SW); data = null; await js("showConnect();toast('Disconnected from Splitwise')"); }
      else {
        let note = "App data cleared";
        try { data = await loadData(); } catch (e) { note = "App data cleared · couldn't refresh friends"; }   // keep the data in memory
        await js("closeSheets();start(" + J(data) + ",{notice:" + J(note) + "})");
      }
      break;
    case "undo":
      try {
        const r = lastId ? await sw("delete_expense/" + lastId, {}) : { success: false };
        if (r.success) lastId = null;
        await js(`undone(${!!r.success}, ${J(r.success ? "Removed from Splitwise" : "Couldn't undo")})`);
      } catch (e) { await js(`undone(false, ${J("Couldn't undo: " + (e.message || e))})`); }
      break;
    case "open": await leave("splitwise://"); break;
    // web pages open inside the app, so they work in every launch mode and Done comes back here
    case "openweb": await Safari.openInApp("https://secure.splitwise.com/#/all", false); break;
    case "submit": {
      const paid = d.paid;
      const ids = Object.keys(d.owed).map(Number).filter(id => d.owed[id] > 0 || paid[id] > 0);
      const body = { cost: d.total.toFixed(2), description: d.desc, details: d.details, currency_code: d.cur, group_id: d.group || 0, split_equally: false };
      if (d.date) body.date = d.date + "T12:00:00Z";
      if (d.cat) body.category_id = d.cat;
      ids.forEach((id, i) => {
        body[`users__${i}__user_id`] = id;
        body[`users__${i}__paid_share`] = (paid[id] || 0).toFixed(2);
        body[`users__${i}__owed_share`] = (d.owed[id] || 0).toFixed(2);
      });
      try {
        // attach the receipt photo (skipped when off in Settings, missing, or over ~5 MB)
        let file = null, attach = "";
        if (settings.attach && d.hasPhoto && photo && photo.length < 6.8e6) file = Data.fromBase64String(photo);
        // Our own time limits: after a share-sheet scan a Request can hang with no reply and
        // timeoutInterval never fires. A timed-out post may still have landed, so look for it before posting again.
        const within = (p, s) => Promise.race([p, sleep(s * 1000).then(() => { throw new Error("timeout"); })]);
        const findPosted = async () => {
          try {
            const j = await within(sw("get_expenses?limit=10"), 15);
            return (j.expenses || []).find(e => !e.deleted_at && e.description === body.description &&
              Math.abs(parseFloat(e.cost) - d.total) < 0.005 && Date.now() - Date.parse(e.created_at) < 600000) || null;
          } catch (e) { return null; }
        };
        let res;
        if (file) {
          try { res = await within(swMultipart("create_expense", body, file), 30); attach = "ok"; }
          catch (e) {
            if (/Splitwise 40[13]/.test(String(e.message))) throw e;
            const got = await findPosted();   // already posted? then don't post twice
            res = got ? { expenses: [got] } : null; if (got) attach = "ok";
          }
        }
        if (!res) {
          try { res = await within(sw("create_expense", body), 25); }
          catch (e) {
            if (e.message !== "timeout") throw e;
            const got = await findPosted();
            if (!got) throw new Error("Splitwise didn't answer, and nothing was posted. Tap Add to Splitwise again.");
            res = { expenses: [got] };
          }
          if (file) attach = "retry";
        }
        if (res.errors && Object.keys(res.errors).length) throw new Error(J(res.errors));
        const newId = res.expenses && res.expenses[0] && res.expenses[0].id;
        if (attach === "retry" && newId) { try { await within(swMultipart("update_expense/" + newId, {}, file), 30); attach = "ok"; } catch (e) { attach = "failed"; } }
        dropFiles(STATE, PHOTO); photo = "";
        lastId = res.expenses && res.expenses[0] && res.expenses[0].id;
        let noteMsg = "";
        if (d.note && lastId) { try { await within(sw("create_comment", { expense_id: lastId, content: d.note }), 15); } catch (e) { noteMsg = " · note not added"; } }
        const others = ids.filter(id => id !== data.me.id).length;
        await js(`sent(true, ${J(fmt(d.total, d.cur) + " split with " + others + " " + (others === 1 ? "person" : "people"))})`);
        try {
          const e = (await within(sw("get_expense/" + lastId), 15)).expense;
          const ok = e && !e.deleted_at && Math.abs(parseFloat(e.cost) - d.total) < 0.005 && e.users.length === ids.length;
          const hasReceipt = !!(e && e.receipt && e.receipt.original);
          const note = !file ? "" : hasReceipt ? " · 📎 receipt attached" : " · posted without the photo";
          await js(`verified(${ok}, ${J((ok ? "✓ Verified in Splitwise (#" + lastId + ")" : "Posted, but Splitwise shows different details") + note + noteMsg)})`);
        } catch (e) { await js(`verified(false, "Posted, but couldn't re-check it")`); }
      } catch (e) { await js(`sent(false, ${J("Couldn't add: " + (e.message || e))})`); }
      break;
    }
  }
}
Script.complete();
