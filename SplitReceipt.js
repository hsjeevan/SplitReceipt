// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: receipt;
// ─────────────────────────────────────────────────────────────
//  SplitReceipt — scan a receipt with Apple OCR, split it, post to Splitwise
//
//  ONE-TIME SETUP
//  1. Splitwise API key: secure.splitwise.com/apps → Register your application → API key
//     (the script asks for it on first run and keeps it in the Keychain).
//  2. Shortcut named exactly "Scan Receipt":
//       Choose from Menu  ── Camera → Take Photo   |   Photos → Select Photos
//       Extract Text from [Menu Result]
//       Copy [Extracted Text] to Clipboard
//       Open URLs:  scriptable:///run/SplitReceipt?source=clip
//  3. Widget: add a Scriptable widget (any size) → Script: SplitReceipt.
//
//  Reset the saved key: run with  scriptable:///run/SplitReceipt?reset=1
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
  if (r.response.statusCode >= 400) throw new Error("Splitwise " + r.response.statusCode + ": " + JSON.stringify(j.errors || j.error || j));
  return j;
}

async function loadData() {
  const [me, friends, groups, expenses] = await Promise.all([
    sw("get_current_user").then(j => j.user),
    sw("get_friends").then(j => j.friends),
    sw("get_groups").then(j => j.groups.filter(g => g.id !== 0)),
    sw("get_expenses?limit=200").then(j => j.expenses || []).catch(() => []),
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
  const data = {
    me: { id: me.id, name: me.first_name, cur },
    people: [me, ...friends].map(u => ({
      id: u.id,
      name: u.id === me.id ? "You" : [u.first_name, u.last_name].filter(Boolean).join(" "),
      pic: (u.picture && (u.picture.medium || u.picture.small)) || "",
      bal: u.id === me.id ? 0 : +bal(u).toFixed(2),
      recent: u.id !== me.id && !!last[u.id],
    })),
    groups: groups.map(g => ({ id: g.id, name: g.name, members: g.members.map(m => m.id) })),
    // recent splits for the widget: what and with whom, never amounts
    splits: expenses.filter(e => !e.deleted_at && !e.payment).slice(0, 8).map(e => ({
      d: e.description || "Expense",
      t: Date.parse(e.date || e.created_at) || 0,
      who: (e.users || []).map(u => u.user || {}).filter(u => u.id && u.id !== me.id).map(u => u.first_name).filter(Boolean),
    })),
    month: expenses.filter(e => !e.deleted_at && !e.payment && new Date(e.date || e.created_at).getMonth() === new Date().getMonth()
      && new Date(e.date || e.created_at).getFullYear() === new Date().getFullYear()).length,
    at: Date.now(),
  };
  writeJSON(CACHE, data);
  return data;
}

// ---------- receipt parsing (works with Apple OCR's column-by-column output) ----------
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
    out.items = inline.filter(x => x.price > 0).map(x => ({ name: tidy(x.name), price: x.price }));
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
  cand = dedup;
  const qty = cand.filter(n => /^\d{1,2}\s+[a-z]/i.test(n.text));
  let picked;
  if (qty.length === vals.length) picked = qty;
  else if (cand.length >= vals.length) picked = cand.slice(cand.length - vals.length);
  else picked = cand;                                   // fewer names than prices
  // when there are more prices than names, pair from the top and leave the rest unnamed
  vals.forEach((p, j) => {
    const nm = picked[j] ? picked[j].text : "Item " + (j + 1);
    if (Math.abs(p) >= 0.005) out.items.push({ name: tidy(nm), price: +p.toFixed(2) });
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

function tidy(n) {
  n = n.replace(/^\d{1,2}\s*[xX@]?\s+/, "").replace(/[.\-:$=]+$/, "").replace(/\s{2,}/g, " ").trim();
  if (n === n.toUpperCase()) n = n.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  return (n.length > 1 ? n : "Item").slice(0, 40);
}
function finish(out) {
  out.tax = +out.tax.toFixed(2); out.tip = +out.tip.toFixed(2); out.total = +(+out.total).toFixed(2);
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
  w.url = SCAN_URL;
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
  const withWho = s => s.who.length ? "with " + (s.who.length > 2 ? s.who.slice(0, 2).join(", ") + " +" + (s.who.length - 2) : s.who.join(" & ")) : "just you";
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
    const r = parent.addStack(); r.layoutVertically();
    const n = r.addText(s.d); n.font = Font.semiboldSystemFont(13); n.textColor = Color.white(); n.lineLimit = 1;
    const m = r.addText(withWho(s) + " · " + ago(s.t)); m.font = Font.systemFont(11); m.textColor = MUTED; m.lineLimit = 1;
  };
  const avatars = (parent, people) => {
    const r = parent.addStack(); r.centerAlignContent();
    people.forEach((p, i) => {
      const col = r.addStack(); col.layoutVertically(); col.centerAlignContent();
      const dot = col.addStack(); dot.size = new Size(30, 30); dot.cornerRadius = 15; dot.centerAlignContent();
      dot.backgroundColor = new Color(COLORS[(i + 1) % COLORS.length]);
      const inl = dot.addText(p.name.split(" ").map(x => x[0]).join("").slice(0, 2).toUpperCase());
      inl.font = Font.boldSystemFont(11); inl.textColor = Color.white();
      col.addSpacer(3);
      const nm = col.addText(p.name.split(" ")[0]); nm.font = Font.systemFont(10); nm.textColor = MUTED; nm.lineLimit = 1;
      r.addSpacer(10);
    });
  };
  const splits = data.splits || [];
  const recent = data.people.slice(1).filter(p => p.recent);
  const stat = parent => {
    const s = parent.addStack(); s.layoutVertically();
    const v = s.addText(String(data.month || 0)); v.font = Font.boldRoundedSystemFont(30); v.textColor = new Color("#1cc29f");
    const l = s.addText((data.month === 1 ? "split" : "splits") + " this month"); l.font = Font.mediumSystemFont(11); l.textColor = MUTED;
  };

  if (fam === "small") {
    w.addSpacer();
    if (splits[0]) {
      const l = w.addText("LAST SPLIT"); l.font = Font.semiboldSystemFont(9); l.textColor = MUTED;
      w.addSpacer(2); splitRow(w, splits[0]);
    } else stat(w);
    w.addSpacer();
    const b = w.addStack(); b.addSpacer(); button(b, "Scan", "camera.fill", SCAN_URL, true); b.addSpacer();
    return w;
  }
  w.addSpacer(10);
  const body = w.addStack();
  const left = body.addStack(); left.layoutVertically();
  stat(left);
  left.addSpacer();
  button(left, "Scan receipt", "camera.fill", SCAN_URL, true);
  left.addSpacer(6);
  button(left, "Split manually", "square.and.pencil", OPEN_URL, false);
  body.addSpacer(14);
  const right = body.addStack(); right.layoutVertically();
  const rt = right.addText("RECENT SPLITS"); rt.font = Font.semiboldSystemFont(10); rt.textColor = MUTED;
  right.addSpacer(6);
  const big = fam === "large" || fam === "extraLarge";
  if (!splits.length) { const e = right.addText("Nothing yet — scan your first receipt"); e.font = Font.systemFont(12); e.textColor = MUTED; }
  splits.slice(0, big ? 6 : 3).forEach(s => { splitRow(right, s); right.addSpacer(big ? 9 : 5); });
  if (big && recent.length) {
    w.addSpacer(12);
    const ft = w.addText("SPLIT WITH"); ft.font = Font.semiboldSystemFont(10); ft.textColor = MUTED;
    w.addSpacer(6);
    avatars(w, recent.slice(0, 6));
  }
  return w;
}

if (config.runsInWidget) {
  Script.setWidget(await buildWidget());
  Script.complete();
  return;
}

// ─────────────────────────── APP ───────────────────────────
if (!Keychain.contains(KC_SW)) {
  const a = new Alert();
  a.title = "Connect Splitwise";
  a.message = "Paste your Splitwise API key.\nGet it at secure.splitwise.com/apps → Register your application → API key.";
  a.addSecureTextField("API key", "");
  a.addAction("Save"); a.addCancelAction("Cancel");
  if ((await a.present()) === -1) { Script.complete(); return; }
  Keychain.set(KC_SW, a.textFieldValue(0).trim());
}

let data;
try { data = await loadData(); }
catch (e) {
  const cached = readJSON(CACHE);
  const a = new Alert();
  a.title = "Couldn't reach Splitwise"; a.message = String(e.message || e);
  if (cached) a.addAction("Use saved friends");
  a.addDestructiveAction("Reset API key"); a.addCancelAction("Close");
  const r = await a.present();
  if (cached && r === 0) data = cached;
  else { if (r !== -1) Keychain.remove(KC_SW); Script.complete(); return; }
}

// Restore what the user had set up before jumping to the Shortcut, and pull OCR text from the clipboard.
let saved = readJSON(STATE);
if (saved && Date.now() - saved.at > 30 * 60 * 1000) saved = null;
let receipt = null, notice = "", photo = null;
// The Shortcut puts the OCR text in the clipboard, then a marker, then the photo as base64 JPEG.
function splitClip(raw) {
  const i = raw.indexOf("---SPLITRECEIPT-IMAGE---");
  if (i < 0) return { text: raw, photo: null };
  const b64 = raw.slice(i + 24).replace(/\s/g, "");
  return { text: raw.slice(0, i), photo: b64.length > 100 ? "data:image/jpeg;base64," + b64 : null };
}
const foundMsg = r => !r.items.length ? "Couldn't find prices. Add items manually."
  : "Found " + r.items.length + " item" + (r.items.length > 1 ? "s" : "") + (r.checked ? " · ✓ they add up to the receipt" : " · check them against the photo");
if (q.source === "clip") {
  const clip = splitClip(Pasteboard.paste() || "");
  photo = clip.photo;
  if (clip.text.trim()) {
    receipt = parseReceipt(clip.text);
    notice = foundMsg(receipt);
  } else notice = "No text came back from the Shortcut";
} else saved = null; // fresh launch → fresh form

const boot = { ...data, saved, receipt, notice };

const HTML = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<style>
:root{--bg:#f2f4f3;--card:#fff;--ink:#101a16;--mute:#6f7d77;--line:#e3e8e6;--acc:#1cc29f;--acc2:#0b9b7d;--neg:#ef6a5a;--chip:#eef2f0}
@media (prefers-color-scheme:dark){:root{--bg:#0b100e;--card:#161d1a;--ink:#eef4f1;--mute:#8c9a94;--line:#232c28;--chip:#1e2723}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;-webkit-user-select:none}
input{-webkit-user-select:text}
body{margin:0;font:16px -apple-system,system-ui;background:var(--bg);color:var(--ink);padding-bottom:140px}
.hero{background:linear-gradient(160deg,#17b893,#0b7a63);color:#fff;padding:calc(env(safe-area-inset-top) + 62px) 20px 54px;border-radius:0 0 28px 28px}
.hero .top{display:flex;justify-content:space-between;align-items:center}
.hero h1{margin:0;font-size:15px;font-weight:600;opacity:.85;letter-spacing:.2px}
.close{background:rgba(255,255,255,.18);border:0;color:#fff;width:32px;height:32px;border-radius:50%;font-size:18px}
.hero .amt{font-size:46px;font-weight:800;letter-spacing:-1.5px;margin-top:14px;font-variant-numeric:tabular-nums}
.hero .meta{opacity:.85;font-size:14px;margin-top:2px}
.scan{display:flex;gap:10px;margin:-34px 16px 0;position:relative}
.sbtn{flex:1;border:0;border-radius:18px;padding:16px 10px;font-weight:700;font-size:15px;background:var(--card);color:var(--ink);box-shadow:0 8px 24px rgba(0,0,0,.08);display:flex;align-items:center;justify-content:center;gap:8px}
.sbtn.main{background:#101a16;color:#fff}
@media (prefers-color-scheme:dark){.sbtn.main{background:#eef4f1;color:#101a16}}
.sbtn:active,.btn:active{transform:scale(.97)}
.card{background:var(--card);margin:14px 16px;border-radius:20px;padding:16px}
.lbl{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;color:var(--mute);margin:0 0 10px;display:flex;justify-content:space-between;align-items:center}
.lbl a{color:var(--acc2);text-transform:none;letter-spacing:0;font-weight:600;font-size:13px}
input,select{width:100%;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:12px;padding:11px 12px;font-size:16px;outline:none}
input:focus{border-color:var(--acc)}
.grid{display:grid;grid-template-columns:1fr 88px;gap:10px;margin-top:10px}
.seg{display:flex;background:var(--chip);border-radius:12px;padding:3px;margin-bottom:12px}
.seg button{flex:1;border:0;background:none;padding:9px;border-radius:10px;font-weight:600;font-size:14px;color:var(--mute)}
.seg button.on{background:var(--card);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.08)}
.people{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 6px;margin:0 -4px;scrollbar-width:none}
.people::-webkit-scrollbar{display:none}
.p{flex:none;width:64px;text-align:center;font-size:11px;color:var(--mute);position:relative}
.av{width:48px;height:48px;margin:0 auto 4px;border-radius:50%;background:center/cover;display:grid;place-items:center;font-weight:800;color:#fff;font-size:15px;outline:3px solid transparent;outline-offset:2px;transition:.15s}
.p.on .av{outline-color:var(--acc)} .p.on{color:var(--ink);font-weight:600}
.p.on:after{content:"✓";position:absolute;top:30px;right:6px;background:var(--acc);color:#fff;width:18px;height:18px;border-radius:50%;font-size:11px;line-height:18px;border:2px solid var(--card)}
.p .r{display:block;font-size:9px;color:var(--acc2);font-weight:700;height:11px}
.item{display:flex;gap:10px;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line)}
.item:first-of-type{border:0;padding-top:2px}
.item .body{flex:1;min-width:0}
.item .row{display:flex;gap:8px}
.item input{border:0;background:none;padding:2px 0;font-size:16px;border-radius:0}
.item input.n{font-weight:600}
.item input.pr{width:76px;text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.who{display:flex;gap:5px;flex-wrap:wrap;margin-top:6px}
.w{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:10px;font-weight:800;color:#fff;opacity:.25;background:center/cover;transition:.12s}
.w.on{opacity:1}
.w.all{width:auto;padding:0 10px;border-radius:14px;background:var(--chip);color:var(--mute);opacity:1;font-size:11px}
.w.all.on{background:var(--acc);color:#fff}
.del{border:0;background:none;color:var(--mute);font-size:22px;line-height:1;padding:2px 0 0}
.empty{color:var(--mute);text-align:center;padding:22px 8px;font-size:14px;line-height:1.5}
.add{width:100%;margin-top:6px;border:1.5px dashed var(--line);background:none;color:var(--acc2);border-radius:14px;padding:11px;font-size:14px;font-weight:600}
.tips{display:flex;gap:6px;margin-top:10px}
.tips button{flex:1;border:0;border-radius:10px;padding:8px 0;background:var(--chip);color:var(--ink);font-weight:600;font-size:13px}
.tips button.on{background:var(--acc);color:#fff}
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.bd{display:flex;align-items:center;gap:10px;padding:8px 0}
.bd .av{width:32px;height:32px;font-size:11px;margin:0;outline:0}
.bd .nm{flex:1;font-weight:600;font-size:15px}
.bd .bar{height:5px;border-radius:3px;background:var(--chip);margin-top:5px;overflow:hidden}
.bd .bar i{display:block;height:100%;border-radius:3px}
.bd b{font-variant-numeric:tabular-nums;font-size:16px}
.warn{background:rgba(239,106,90,.12);color:var(--neg);border-radius:12px;padding:10px 12px;font-size:13px;margin-top:10px;display:none}
.bar-bottom{position:fixed;left:0;right:0;bottom:0;padding:14px 16px calc(14px + env(safe-area-inset-bottom));background:linear-gradient(rgba(0,0,0,0),var(--bg) 35%)}
.btn{width:100%;border:0;border-radius:18px;padding:17px;font-weight:700;font-size:17px;background:var(--acc);color:#fff;box-shadow:0 10px 28px rgba(28,194,159,.35)}
.btn:disabled{opacity:.45;box-shadow:none}
.sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.4);opacity:0;pointer-events:none;transition:.2s}
.sheet{position:fixed;left:0;right:0;bottom:0;background:var(--card);border-radius:26px 26px 0 0;padding:10px 20px calc(20px + env(safe-area-inset-bottom));transform:translateY(105%);transition:.28s cubic-bezier(.2,.9,.3,1);max-height:85vh;overflow:auto}
.open .sheet-bg{opacity:1;pointer-events:auto} .open .sheet{transform:none}
.grab{width:38px;height:5px;border-radius:3px;background:var(--line);margin:0 auto 14px}
.sheet h2{margin:0 0 4px;font-size:22px}
.sheet .s{color:var(--mute);font-size:14px;margin-bottom:12px}
.done{position:fixed;inset:0;background:var(--bg);display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:30px}
.done .ck{width:88px;height:88px;border-radius:50%;background:var(--acc);color:#fff;font-size:46px;display:grid;place-items:center;animation:pop .45s cubic-bezier(.2,1.6,.4,1)}
@keyframes pop{from{transform:scale(.3);opacity:0}}
.done h2{margin:18px 0 6px;font-size:26px}
.done p{color:var(--mute);margin:0 0 26px}
.toast{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 60px);transform:translate(-50%,-20px);opacity:0;pointer-events:none;background:#101a16;color:#fff;padding:11px 18px;border-radius:14px;font-size:14px;font-weight:600;transition:.3s;z-index:9;max-width:90%;text-align:center}
.gear{margin-left:auto;background:rgba(255,255,255,.14);border:0;color:#fff;width:34px;height:34px;border-radius:17px;font-size:17px}
.top{display:flex;align-items:center}
#zoomer{position:fixed;inset:0;background:#000;z-index:30;overflow:auto;display:none;-webkit-overflow-scrolling:touch}
#zoomer img{width:100%;display:block;transition:width .2s;margin-top:calc(env(safe-area-inset-top) + 56px);margin-bottom:120px}
#zoomer.big img{width:230%}
#zoomer .x{position:fixed;bottom:calc(env(safe-area-inset-bottom) + 44px);left:50%;transform:translateX(-50%);padding:12px 34px!important;font-size:16px;z-index:31;background:rgba(255,255,255,.2);color:#fff;border:0;border-radius:18px;padding:8px 14px;font-weight:600}
#zoomer .hint{position:fixed;bottom:calc(env(safe-area-inset-bottom) + 14px);left:0;right:0;text-align:center;color:#bbb;font-size:13px}
.paid{display:flex;align-items:center;gap:10px;margin-top:8px}.paid .nm{flex:1}.paid input{width:110px;text-align:right}
.danger{background:#3a1715!important;color:#ff8a7a!important}
.toast.show{transform:translate(-50%,0);opacity:1}
#settings{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:25;display:none;align-items:flex-end}
#settings .pane{background:var(--card,#fff);width:100%;border-radius:22px 22px 0 0;padding:20px 18px calc(env(safe-area-inset-bottom) + 20px)}
#settings button{width:100%;margin-top:10px;padding:14px;border-radius:14px;border:0;font-size:16px;font-weight:600;background:rgba(127,127,127,.15);color:inherit}
</style></head><body>
<div id="settings" onclick="if(event.target===this)closeSettings()"><div class="pane">
 <div style="font-weight:700;font-size:18px">Settings</div>
 <div style="color:var(--mute);font-size:13px;margin-top:4px">Signed in to Splitwise as <span id="meName"></span></div>
 <button onclick="act('install')">⤓ Install / update the Scan Receipt shortcut</button>
 <button onclick="act('refresh')">↻ Refresh friends & groups</button>
 <button class="danger" id="rsData" onclick="confirmReset('data',this)">Clear saved app data</button>
 <button class="danger" id="rsKey" onclick="confirmReset('key',this)">Reset Splitwise API key</button>
 <button onclick="closeSettings()">Close</button>
</div></div>

<div class="hero">
 <div class="top"><h1>Split Receipt</h1><button class="gear" onclick="openSettings()" aria-label="Settings">⚙︎</button></div>
 <div class="amt" id="heroAmt">$0.00</div>
 <div class="meta" id="heroMeta">Scan a receipt to get started</div>
</div>

<div class="scan">
 <button class="sbtn main" onclick="scan()">📷 Scan receipt</button>
 <button class="sbtn" onclick="act('paste')">📋 Paste text</button>
</div>

<div class="card" id="photoCard" style="display:none">
 <div class="lbl">Receipt photo <a onclick="zoom()">Full screen</a></div>
 <img id="photo" onclick="zoom()" style="width:100%;max-height:230px;object-fit:cover;object-position:top;border-radius:12px;display:block">
 <div style="color:var(--mute);font-size:12px;margin-top:8px">Compare with the items below. Tap any name or price to fix it.</div>
</div>

<div id="zoomer" ondblclick="this.classList.toggle('big')"><button class="x" onclick="unzoom()">Done</button><img id="zimg"><div class="hint">Double-tap to zoom · scroll to move around</div></div>

<div class="card">
 <div class="lbl">Details</div>
 <input id="desc" placeholder="What was it for?">
 <div class="grid"><select id="group" onchange="pickGroup()"><option value="0">No group</option></select><input id="cur" maxlength="3" style="text-transform:uppercase;text-align:center"></div>
</div>

<div class="card">
 <div class="lbl">Split with <a onclick="clearPeople()">Clear</a></div>
 <input id="q" placeholder="Search friends" oninput="renderPeople()" style="margin-bottom:12px">
 <div class="people" id="people"></div>
 <div class="lbl" style="margin-top:14px">Paid by</div>
 <select id="payer" onchange="payerChanged()"></select>
 <div id="paidBox" style="display:none"></div>
</div>

<div class="card">
 <div class="seg"><button id="mItems" class="on" onclick="setMode('items')">By item</button><button id="mEven" onclick="setMode('even')">Split evenly</button></div>
 <div id="evenBox" style="display:none"><input id="evenAmt" type="number" inputmode="decimal" placeholder="Total amount" oninput="calc()"></div>
 <div id="itemsBox">
  <div id="items"></div>
  <button class="add" onclick="addItem()">＋ Add item</button>
 </div>
</div>

<div class="card" id="extras">
 <div class="lbl">Tax & tip <span style="text-transform:none;letter-spacing:0;font-weight:500">shared by what each person ordered</span></div>
 <div class="two"><input id="tax" type="number" inputmode="decimal" placeholder="Tax" oninput="calc()"><input id="tip" type="number" inputmode="decimal" placeholder="Tip" oninput="tipPct=null;calc()"></div>
 <div class="tips" id="tips"></div>
 <div class="warn" id="warn"></div>
</div>

<div class="card"><div class="lbl">Breakdown</div><div id="sums"></div></div>

<div class="bar-bottom"><button class="btn" id="go" onclick="review()">Review split</button></div>

<div id="sheetWrap"><div class="sheet-bg" onclick="closeSheet()"></div>
 <div class="sheet"><div class="grab"></div><h2 id="shTitle"></h2><div class="s" id="shSub"></div><div id="shList"></div>
 <button class="btn" style="margin-top:16px" onclick="send()">Add to Splitwise</button></div></div>

<div class="done" id="done"><div class="ck">✓</div><h2>Added to Splitwise</h2><p id="doneSub"></p>
 <p id="doneCheck" style="margin:-14px 0 22px;font-size:14px;font-weight:600"></p>
 <div style="width:100%;display:flex;flex-direction:column;gap:10px">
 <button class="btn" onclick="openSW()">Open Splitwise</button>
 <button class="sbtn" style="flex:none;box-shadow:none" id="undoBtn" onclick="this.disabled=true;this.textContent='Undoing…';act('undo')">↩︎ Undo</button>
 <button class="sbtn" style="flex:none;box-shadow:none" onclick="act('close')">Done</button></div></div>
<div class="toast" id="toast"></div>

<script>
var D=__DATA__;
var P=D.people,G=D.groups,ME=D.me.id,COL=["#1cc29f","#5b8def","#f6a04d","#e05d8b","#8d6be8","#3fb6d3","#e5c143","#ef6a5a"];
var sel=[ME],items=[],ocrTotal=0,ocrTip=0,mode="items",tipPct=null,pending=null,queued=null;
function $(i){return document.getElementById(i)}
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function pp(id){for(var i=0;i<P.length;i++)if(P[i].id===id)return P[i]}
function first(id){return pp(id).name.split(" ")[0]}
function ini(n){return n.split(" ").map(function(s){return s[0]}).join("").slice(0,2).toUpperCase()}
function color(id){var i=P.indexOf(pp(id));return COL[i%COL.length]}
function avStyle(id){var p=pp(id);return p.pic?"background-image:url("+p.pic+")":"background-color:"+color(id)}
function avTxt(id){return pp(id).pic?"":esc(ini(pp(id).name))}
function money(n){try{return new Intl.NumberFormat(undefined,{style:"currency",currency:($("cur").value||"USD").toUpperCase()}).format(n)}catch(e){return n.toFixed(2)}}
function r2(n){return Math.round(n*100)/100}

// native bridge
var outbox=[];
function act(a,data){outbox.push(JSON.stringify({a:a,data:data}))}
window.__take=function(){return outbox.length?outbox.shift():""};
function toast(t,ms){var e=$("toast");e.textContent=t;e.classList.add("show");clearTimeout(e._t);e._t=setTimeout(function(){e.classList.remove("show");e.style.opacity="0"},ms||2200);e.style.opacity=""}

function state(){return{sel:sel,desc:$("desc").value,group:$("group").value,payer:$("payer").value,cur:$("cur").value,mode:mode}}
function scan(){act("scan",state())}

G.forEach(function(g){$("group").insertAdjacentHTML("beforeend","<option value='"+g.id+"'>"+esc(g.name)+"</option>")});
$("cur").value=D.me.cur;

function pickGroup(){var g=G.filter(function(g){return g.id==$("group").value})[0];if(g){sel=g.members.filter(function(id){return pp(id)});if(sel.indexOf(ME)<0)sel.unshift(ME);items.forEach(function(i){i.who=sel.slice()})}renderPeople();renderItems()}
function clearPeople(){sel=[ME];items.forEach(function(i){i.who=[ME]});renderPeople();renderItems()}
function tog(id){var k=sel.indexOf(id);if(k>=0){if(sel.length===1)return;sel.splice(k,1);items.forEach(function(i){i.who=i.who.filter(function(w){return w!==id})})}else{sel.push(id);items.forEach(function(i){if(i.who.length===sel.length-1)i.who.push(id)})}renderPeople();renderItems()}
function renderPeople(){
 var q=$("q").value.toLowerCase();
 var list=P.filter(function(p){return sel.indexOf(p.id)>=0||!q||p.name.toLowerCase().indexOf(q)>=0});
 list.sort(function(a,b){return(sel.indexOf(b.id)>=0)-(sel.indexOf(a.id)>=0)});
 if(!q)list=list.slice(0,Math.max(sel.length+12,14));
 $("people").innerHTML=list.map(function(p){return"<div class='p "+(sel.indexOf(p.id)>=0?"on":"")+"' onclick='tog("+p.id+")'><div class='av' style='"+avStyle(p.id)+"'>"+avTxt(p.id)+"</div>"+esc(p.name.split(" ")[0])+"<span class='r'>"+(p.recent&&sel.indexOf(p.id)<0?"RECENT":"")+"</span></div>"}).join("")+(q||P.length<=list.length?"":"<div class='p' style='padding-top:16px'>Search for more</div>");
 var cur=+$("payer").value;
 var wasMulti=$("payer").value==="multi";
 $("payer").innerHTML=sel.map(function(id){return"<option value='"+id+"'>"+esc(pp(id).name)+"</option>"}).join("")+(sel.length>1?"<option value='multi'>Multiple people…</option>":"");
 $("payer").value=wasMulti&&sel.length>1?"multi":(sel.indexOf(cur)>=0?cur:ME);if($("payer").value==="multi")renderPaid();else $("paidBox").style.display="none";
 calc();
}
function setMode(m){mode=m;$("mItems").className=m==="items"?"on":"";$("mEven").className=m==="even"?"on":"";$("itemsBox").style.display=m==="items"?"":"none";$("evenBox").style.display=m==="even"?"":"none";$("extras").style.display=m==="items"?"":"none";
 if(m==="even"&&!$("evenAmt").value){var c=compute("items");if(c.total)$("evenAmt").value=c.total.toFixed(2)}calc()}
function addItem(n,p){items.push({name:n||"",price:p||0,who:sel.slice()});renderItems();if(!n){var ins=document.querySelectorAll(".item input.n");ins[ins.length-1].focus()}}
function renderItems(){
 if(!items.length){$("items").innerHTML="<div class='empty'>No items yet.<br>Scan a receipt, or add items yourself.</div>";return calc()}
 $("items").innerHTML=items.map(function(it,i){
  var all=it.who.length===sel.length;
  return"<div class='item'><div class='body'><div class='row'><input class='n' value='"+esc(it.name)+"' placeholder='Item name' oninput='items["+i+"].name=this.value'><input class='pr' type='number' inputmode='decimal' value='"+(it.price||"")+"' placeholder='0.00' oninput='items["+i+"].price=parseFloat(this.value)||0;calc()'></div><div class='who'>"+
  (sel.length>1?"<span class='w all "+(all?"on":"")+"' onclick='allOf("+i+")'>All</span>":"")+
  sel.map(function(id){return"<span class='w "+(it.who.indexOf(id)>=0?"on":"")+"' style='"+avStyle(id)+"' onclick='tw("+i+","+id+")'>"+avTxt(id)+"</span>"}).join("")+
  "</div></div><button class='del' onclick='items.splice("+i+",1);renderItems()'>×</button></div>"}).join("");
 calc();
}
function allOf(i){items[i].who=items[i].who.length===sel.length?[]:sel.slice();renderItems()}
function tw(i,id){var w=items[i].who,k=w.indexOf(id);k<0?w.push(id):w.splice(k,1);renderItems()}
function subtotal(){return items.reduce(function(s,i){return s+(i.who.length?i.price||0:0)},0)}
function renderTips(){var sub=subtotal();$("tips").innerHTML=[0,15,18,20,25].map(function(p){return"<button class='"+(tipPct===p?"on":"")+"' onclick='setTip("+p+")'>"+(p?p+"%":"None")+"</button>"}).join("")}
function setTip(p){tipPct=p;$("tip").value=p?r2(subtotal()*p/100).toFixed(2):"";calc()}

function split(total,ids,weights,payer){ // exact cents, remainder to payer first
 var cents=Math.round(total*100),sumW=weights.reduce(function(a,b){return a+b},0),out={},acc=0;
 ids.forEach(function(id,k){out[id]=sumW?Math.floor(cents*weights[k]/sumW):0;acc+=out[id]});
 var order=[payer].concat(ids.filter(function(i){return i!==payer})).filter(function(i){return ids.indexOf(i)>=0&&weights[ids.indexOf(i)]>0});
 for(var j=0;acc<cents&&order.length;j++){out[order[j%order.length]]++;acc++}
 Object.keys(out).forEach(function(k){out[k]/=100});return out;
}
function compute(m){
 m=m||mode;var multi=$("payer").value==="multi",payer=multi?ME:(+$("payer").value||ME);
 var withPaid=function(c){c.multi=multi;c.paid={};if(multi)sel.forEach(function(id){if(paidAmt[id])c.paid[id]=r2(paidAmt[id])});else c.paid[payer]=c.total;c.paidSum=r2(Object.keys(c.paid).reduce(function(a,k){return a+c.paid[k]},0));return c};
 if(m==="even"){var t=r2(parseFloat($("evenAmt").value)||0);return withPaid({owed:split(t,sel,sel.map(function(){return 1}),payer),total:t,payer:payer,sub:t})}
 var base={};sel.forEach(function(id){base[id]=0});
 items.forEach(function(it){if(!it.who.length||!it.price)return;it.who.forEach(function(id){if(id in base)base[id]+=it.price/it.who.length})});
 var sub=subtotal(),extra=(parseFloat($("tax").value)||0)+(parseFloat($("tip").value)||0),total=r2(sub+extra);
 return withPaid({owed:split(total,sel,sel.map(function(id){return base[id]}),payer),total:total,payer:payer,sub:sub});
}
function calc(){
 if(tipPct)$("tip").value=r2(subtotal()*tipPct/100).toFixed(2);
 renderTips();
 var c=compute(),max=Math.max.apply(null,sel.map(function(id){return c.owed[id]||0}).concat([0.01]));
 $("heroAmt").textContent=money(c.total);
 $("heroMeta").textContent=c.total?("Split "+sel.length+" way"+(sel.length>1?"s":"")+" · paid by "+(c.multi?Object.keys(c.paid).length+" people":c.payer===ME?"you":first(c.payer))):"Scan a receipt to get started";
 $("sums").innerHTML=sel.map(function(id){var v=c.owed[id]||0;return"<div class='bd'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><div style='flex:1'><div style='display:flex;justify-content:space-between'><span class='nm'>"+esc(pp(id).name)+(c.paid[id]?" <span style=\\"color:var(--mute);font-weight:500;font-size:13px\\">paid"+(c.multi?" "+money(c.paid[id]):"")+"</span>":"")+"</span><b>"+money(v)+"</b></div><div class='bar'><i style='width:"+(v/max*100)+"%;background:"+color(id)+"'></i></div></div></div>"}).join("");
 var warns=[],un=items.filter(function(i){return i.price&&!i.who.length}).length;
 if(mode==="items"&&un)warns.push(un+" item"+(un>1?"s are":" is")+" not assigned to anyone");
 var onReceipt=r2(c.sub+(parseFloat($("tax").value)||0)+ocrTip);if(mode==="items"&&ocrTotal&&Math.abs(ocrTotal-onReceipt)>0.01)warns.push("Receipt total says "+money(ocrTotal)+" but items + tax add up to "+money(onReceipt)+". Check the prices.");
 $("warn").style.display=warns.length?"block":"none";$("warn").innerHTML=warns.map(esc).join("<br>");
 var left=r2(c.total-c.paidSum),paidBad=c.multi&&Math.abs(left)>0.005;
 if(c.multi&&$("paidLeft"))$("paidLeft").textContent=paidBad?(left>0?money(left)+" still to assign":money(-left)+" too much"):"✓ Adds up to "+money(c.total);
 $("go").disabled=!c.total||sel.length<2||(mode==="items"&&un>0)||paidBad;
 $("go").textContent=sel.length<2?"Pick who you're splitting with":!c.total?"Add items to split":paidBad?"Paid amounts must add up to "+money(c.total):"Review "+money(c.total);
}
var last=null;
function review(){
 var c=compute();last=c;
 $("shTitle").textContent=$("desc").value||"Receipt split";
 $("shSub").textContent=money(c.total)+" · paid by "+(c.multi?Object.keys(c.paid).map(function(k){return first(+k)+" "+money(c.paid[k])}).join(", "):c.payer===ME?"you":pp(c.payer).name)+($("group").value!="0"?" · "+$("group").selectedOptions[0].text:"");
 if(c.multi){$("shList").innerHTML=sel.map(function(id){var net=r2((c.paid[id]||0)-(c.owed[id]||0));return"<div class='bd'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><span class='nm'>"+esc(pp(id).name)+"<br><small style='color:var(--mute)'>paid "+money(c.paid[id]||0)+" · share "+money(c.owed[id]||0)+"</small></span><b style='color:"+(net>-0.005?"var(--acc2)":"var(--neg)")+"'>"+(Math.abs(net)<0.005?"settled":(net>0?"gets back ":"owes ")+money(Math.abs(net)))+"</b></div>"}).join("");document.body.classList.add("open");return}
 $("shList").innerHTML=sel.filter(function(id){return id!==c.payer}).map(function(id){return"<div class='bd'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><span class='nm'>"+esc(pp(id).name)+" owes</span><b style='color:var(--acc2)'>"+money(c.owed[id]||0)+"</b></div>"}).join("")+
  (c.owed[c.payer]?"<div class='bd' style='opacity:.6'><div class='av' style='"+avStyle(c.payer)+"'>"+avTxt(c.payer)+"</div><span class='nm'>"+(c.payer===ME?"Your share":esc(pp(c.payer).name)+"'s share")+"</span><b>"+money(c.owed[c.payer])+"</b></div>":"");
 document.body.classList.add("open");
}
function closeSheet(){document.body.classList.remove("open")}
function send(){
 var c=last,details=mode==="items"?items.filter(function(i){return i.price&&i.who.length}).map(function(i){return i.name+" "+i.price.toFixed(2)+" ("+i.who.map(first).join(", ")+")"}).join("\\n"):"Split evenly";
 if(mode==="items"){var tx=parseFloat($("tax").value)||0,tp=parseFloat($("tip").value)||0;if(tx)details+="\\nTax "+tx.toFixed(2);if(tp)details+="\\nTip "+tp.toFixed(2)}
 closeSheet();$("go").disabled=true;$("go").textContent="Adding…";
 act("submit",{desc:$("desc").value||"Receipt split",cur:($("cur").value||"USD").toUpperCase(),group:+$("group").value,owed:c.owed,paid:c.paid,total:c.total,payer:c.payer,details:details+"\\n— via SplitReceipt"});
}
window.setPhoto=function(src){$("photo").src=src;$("zimg").src=src;$("photoCard").style.display="block"};
function zoom(){$("zoomer").style.display="block"}
function unzoom(){$("zoomer").style.display="none";$("zoomer").classList.remove("big")}
function openSettings(){$("meName").textContent=pp(ME).name==="You"?(D.me.name||"you"):pp(ME).name;$("settings").style.display="flex"}
function closeSettings(){$("settings").style.display="none";["rsData","rsKey"].forEach(function(id){var b=$(id);b.dataset.armed="";b.textContent=id==="rsKey"?"Reset Splitwise API key":"Clear saved app data"})}
function confirmReset(what,b){if(!b.dataset.armed){b.dataset.armed="1";b.textContent="Tap again to confirm";return}act("reset",{what:what})}
var paidAmt={};
function payerChanged(){var multi=$("payer").value==="multi";$("paidBox").style.display=multi?"block":"none";if(multi)renderPaid();calc()}
function renderPaid(){$("paidBox").innerHTML=sel.map(function(id){return"<div class='paid'><div class='av' style='"+avStyle(id)+"'>"+avTxt(id)+"</div><span class='nm'>"+esc(pp(id).name)+" paid</span><input type='number' inputmode='decimal' placeholder='0.00' value='"+(paidAmt[id]||"")+"' oninput='paidAmt["+id+"]=parseFloat(this.value)||0;calc()'></div>"}).join("")+"<div id='paidLeft' style='font-size:13px;margin-top:8px;color:var(--mute)'></div>"}
// Try the Splitwise app; if we're still on screen shortly after, it isn't installed → open the website.
function openSW(){var left=false,h=function(){left=true};document.addEventListener("visibilitychange",h);window.addEventListener("blur",h);window.addEventListener("pagehide",h);act("open");setTimeout(function(){if(!left&&!document.hidden)act("openweb")},1800)}
window.verified=function(ok,msg){var e=$("doneCheck");e.textContent=msg;e.style.color=ok?"var(--acc2)":"var(--neg)"};
window.undone=function(ok,msg){var b=$("undoBtn");b.textContent=msg;if(ok){document.querySelector(".done h2").textContent="Expense removed";document.querySelector(".done .ck").textContent="↩︎"}else b.disabled=false};
window.sent=function(ok,msg){if(ok){$("doneSub").textContent=msg;$("done").style.display="flex"}else{toast(msg,4000);calc()}};
window.loadReceipt=function(r){items=r.items.map(function(i){return{name:i.name,price:i.price,who:sel.slice()}});$("tax").value=r.tax||"";$("tip").value=r.tip||"";tipPct=null;ocrTotal=r.total||0;ocrTip=r.tip||0;if(!$("desc").value&&r.store)$("desc").value=r.store.replace(/\\b\\w/g,function(c){return c.toUpperCase()}).replace(/\\B\\w+/g,function(w){return w.toLowerCase()});setMode("items");renderItems()};

// boot
if(D.saved){var s=D.saved;sel=s.sel.filter(function(id){return pp(id)});if(sel.indexOf(ME)<0)sel.unshift(ME);$("desc").value=s.desc||"";$("group").value=s.group||"0";$("cur").value=s.cur||D.me.cur;mode=s.mode||"items"}
renderPeople();
if(D.saved)$("payer").value=D.saved.payer||ME;
setMode(mode);
if(D.receipt)loadReceipt(D.receipt);else renderItems();
if(D.notice)setTimeout(function(){toast(D.notice)},300);
</script></body></html>`;

const page = HTML.replace("__DATA__", () => JSON.stringify(boot).replace(/</g, "\\u003c"));
const wv = new WebView();
let open = true, lastId = null;
// Show the web view FIRST, then load into it. A page loaded while the view is still
// off-screen sometimes never gets painted on iOS (blank white screen).
// Flips `open` when the user closes the screen (Scriptable's Close button / swipe down).
wv.present(true).then(() => { open = false; });
await new Promise(r => Timer.schedule(150, false, r));
await wv.loadHTML(page);
// Nudge a repaint once the view is on screen, in case the first paint was skipped.
for (const ms of [300, 900]) {
  await new Promise(r => Timer.schedule(ms, false, r));
  await wv.evaluateJavaScript("document.body.style.transform='translateZ(0)';void document.body.offsetHeight;document.body.style.transform='';window.scrollBy(0,1);window.scrollBy(0,-1);1").catch(() => {});
}
const js = s => (open ? wv.evaluateJavaScript(s).catch(() => {}) : Promise.resolve());
if (photo) await js("setPhoto(" + JSON.stringify(photo) + ");1");

while (open) {
  // Poll the page for taps. (Keeping a callback-style evaluateJavaScript pending
  // stopped the web view from ever painting on iOS, so nothing is left pending.)
  let raw = "";
  try { raw = await wv.evaluateJavaScript("window.__take ? window.__take() : ''"); }
  catch (e) { if (!open) break; }
  if (!open) break;
  if (!raw) { await new Promise(r => Timer.schedule(250, false, r)); continue; }
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { continue; }
  if (!msg) continue;

  if (msg.a === "close") break;

  if (msg.a === "undo") {
    try {
      const r = lastId ? await sw("delete_expense/" + lastId, {}) : { success: false };
      await js(`undone(${!!r.success}, ${JSON.stringify(r.success ? "Removed from Splitwise" : "Couldn't undo")})`);
    } catch (e) { await js(`undone(false, ${JSON.stringify("Couldn't undo: " + (e.message || e))})`); }
    continue;
  }

  if (msg.a === "open") { Safari.open("splitwise://"); continue; }            // the app's own URL scheme
  if (msg.a === "openweb") { Safari.open("https://secure.splitwise.com/#/all"); continue; }

  if (msg.a === "reset") {
    for (const f of [CACHE, STATE]) if (fm.fileExists(f)) fm.remove(f);
    if (msg.data.what === "key") {
      Keychain.remove(KC_SW);
      await js(`closeSettings();toast("API key removed. Run SplitReceipt again to add a new one.",4000)`);
      await new Promise(r => Timer.schedule(2500, false, r));
      break;
    }
    await js(`closeSettings();toast("Saved data cleared")`);
    continue;
  }

  if (msg.a === "install") { Safari.open(INSTALL_URL); continue; }

  if (msg.a === "refresh") {
    try { await loadData(); await js(`closeSettings();toast("Friends & groups refreshed. Reopen to see changes.")`); }
    catch (e) { await js(`toast(${JSON.stringify("Couldn't refresh: " + (e.message || e))})`); }
    continue;
  }

  if (msg.a === "scan") {
    // Hand off to the Shortcut; it copies the text and relaunches this script with ?source=clip.
    writeJSON(STATE, { ...msg.data, at: Date.now() });
    Safari.open(SCAN_URL);
    break;
  }

  if (msg.a === "paste") {
    const clip = splitClip(Pasteboard.paste() || "");
    if (!clip.text.trim()) { await js(`toast("Clipboard is empty")`); continue; }
    const r = parseReceipt(clip.text);
    if (clip.photo) await js("setPhoto(" + JSON.stringify(clip.photo) + ");1");
    await js(`loadReceipt(${JSON.stringify(r)});toast(${JSON.stringify(foundMsg(r))})`);
  }

  if (msg.a === "submit") {
    const d = msg.data;
    const body = {
      cost: d.total.toFixed(2), description: d.desc, details: d.details, currency_code: d.cur,
      group_id: d.group || 0, split_equally: false,
    };
    const paid = d.paid || { [d.payer]: d.total };
    const ids = Object.keys(d.owed).map(Number).filter(id => d.owed[id] > 0 || paid[id] > 0);
    ids.forEach((id, i) => {
      body[`users__${i}__user_id`] = id;
      body[`users__${i}__paid_share`] = (paid[id] || 0).toFixed(2);
      body[`users__${i}__owed_share`] = (d.owed[id] || 0).toFixed(2);
    });
    try {
      const res = await sw("create_expense", body);
      if (res.errors && Object.keys(res.errors).length) throw new Error(JSON.stringify(res.errors));
      if (fm.fileExists(STATE)) fm.remove(STATE);
      lastId = res.expenses && res.expenses[0] && res.expenses[0].id;
      const others = ids.filter(id => id !== data.me.id).length;
      await js(`sent(true, ${JSON.stringify(fmt(d.total, d.cur) + " split with " + others + " " + (others === 1 ? "person" : "people"))})`);
      // Read it back from Splitwise to confirm it really landed with the right amounts.
      try {
        const e = (await sw("get_expense/" + lastId)).expense;
        const ok = e && !e.deleted_at && Math.abs(parseFloat(e.cost) - d.total) < 0.005 && e.users.length === ids.length;
        await js(`verified(${ok}, ${JSON.stringify(ok ? "✓ Verified in Splitwise (#" + lastId + ")" : "Posted, but Splitwise shows different details")})`);
      } catch (e) { await js(`verified(false, "Posted, but couldn't re-check it")`); }
    } catch (e) {
      await js(`sent(false, ${JSON.stringify("Couldn't add: " + (e.message || e))})`);
    }
  }
}
Script.complete();
