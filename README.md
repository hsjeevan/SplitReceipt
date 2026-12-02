# SplitReceipt

Scan a receipt on your iPhone, choose who had what, and post the split to [Splitwise](https://www.splitwise.com).

It runs entirely on the phone:
- **[Scriptable](https://scriptable.app)** runs the app.
- **Apple's on-device text recognition** reads the receipt, through a small Shortcut.
- **The Splitwise API**, called with your own API key, receives the expense.

There is no server and no account other than Splitwise.

> Status: early and still changing. Expect rough edges.
>
> Known: the share button in the app's top corner belongs to Scriptable's window and can't be hidden.

---

## Quick start (about 5 minutes)

You need an iPhone, the free [Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app and a Splitwise account.

1. **Add the script.** In Scriptable, tap **+**, paste the contents of [`SplitReceipt.js`](SplitReceipt.js) and name the script exactly **`SplitReceipt`**.
   *From a Mac with iCloud Drive:* copy the file to `~/Library/Mobile Documents/iCloud~dk~simonbs~Scriptable/Documents/SplitReceipt.js`.
2. **Run it and connect Splitwise.** The first screen walks you through it:
   - Open **Splitwise Apps** and register an app with any name. The website field can be `https://example.com`.
   - Copy the **API key** and paste it in.
   - Tap **Connect**. The key is checked and stored in the iOS Keychain.
3. **Install the shortcut.** In the app tap **⚙︎ → Install / update the Scan Receipt shortcut**.
   - If Add Shortcut doesn't open, go to **Files → Downloads** and tap `Scan Receipt.shortcut`.
   - The shortcut must be named **Scan Receipt**.
4. **Optional widget.** Add a Scriptable widget to the Home Screen and set its script to **SplitReceipt**.

Then tap **Scan receipt**, pick people, check the items and tap **Review → Add to Splitwise**.

---

## What it does

| | |
|---|---|
| **Scan** | Camera or Photos through the shortcut, or **Add manually**. |
| **Reads the math** | Finds items, tax, tip and total by checking *items = subtotal* and *subtotal + tax + tip = total*, even when the OCR reads columns out of order. Handles POS codes (`8.99 TE`), discounts, weighed items and gratuity. |
| **Quantities** | `2 Dosa` or `Naan x3` gets a ×qty stepper. Split by count: of 5, you take 2 and a friend takes 3. |
| **Store and date** | Read from the receipt. Both can be edited. |
| **Check against the photo** | **View photo** opens the receipt. Pinch or double-tap to zoom, and press and hold to select and copy text (Live Text). |
| **✨ Re-read** | Shown whenever there's a receipt photo. One tap sends the photo to Apple Intelligence (Private Cloud Compute) through the Scan Receipt shortcut. It reads the store name, date, Splitwise category, items, tax, tip and total again. People and note stay as they were. Needs iOS 26 and Apple Intelligence. |
| **Category & note** | Pick a Splitwise category (guessed from the receipt) and add an optional note, posted as a comment. |
| **Split** | By item or evenly, with tax and tip shared in proportion. You choose a group, who paid, or several payers. |
| **Post** | The receipt photo is attached to the expense and the result is checked against Splitwise. **Undo** is one tap. |
| **Drafts** | Saved as you go (photo included) and restored automatically for 12 hours. |
| **Privacy** | Scans go straight from the shortcut to the script, never through the clipboard. *Split with* shows only the people you picked. The widget never shows names. |
| **Widget** | Your share this month, recent splits with amounts (no names). The small widget taps straight into a scan, or opens the app (Settings). |
| **Start over** | Tap twice to clear the current split, with a few seconds to Undo. |
| **Settings ⚙︎** | Refresh, shortcut install, paste receipt text, photo upload, small widget tap, paste permission, clear data, disconnect, About. |

---

## Privacy and data

- **Text recognition** happens on the device.
- **✨ Re-read** (only when you tap it) sends the receipt photo to Apple's Private Cloud Compute, which Apple says doesn't keep it.
- **Network:** the only calls go to `secure.splitwise.com`, using your key.
- **API key:** stored in the iOS Keychain.
- **Local files**, in Scriptable's local Documents folder: friend cache, draft, last photo and settings. **⚙︎ → Clear saved app data** removes them.

---

## For agents and developers

Everything needed to install, change or verify the project without guessing.

### Repository

| Path | What it is |
|---|---|
| `SplitReceipt.js` | The whole app, in one Scriptable script. |
| `shortcut/Scan Receipt.shortcut` | Signed iOS Shortcut, importable by anyone. |
| `tests/parser.test.js` | Node tests for the receipt parser, date reader and name casing. |
| `tests/ai.test.js` | Node tests for reading Apple Intelligence's JSON reply. |
| `tests/split.test.js` | Node tests for the share maths (rounding, leftover cents, tax-only totals). |

### Layout of `SplitReceipt.js` (top to bottom)

1. **Constants:**
   - `KC_SW`: Keychain key `splitreceipt_splitwise_key`;
   - `SHORTCUT`: "Scan Receipt";
   - `SCAN_URL`, `OPEN_URL`, `INSTALL_URL`;
   - file paths `CACHE`, `STATE`, `SETTINGS`, `PHOTO`.
2. **Splitwise helpers:**
   - `sw(path, body)`: JSON;
   - `swMultipart(path, fields, file)`: receipt upload;
   - `loadData()`: you, friends, groups, recent splits.
3. **Parser** (from `const MONEY =` to the `WIDGET` banner):
   - `parseReceipt(text)` returns `{items:[{name,price,qty}], tax, tip, total, store, checked}`;
   - `receiptDate(text)` returns `YYYY-MM-DD` or `null`;
   - `tidy`, `titleCase`, `storeName`.
4. **Widget:** `buildWidget()`. It runs when `config.runsInWidget`.
5. **App:**
   - boot logic: key, scan input, draft restore;
   - one HTML page (`HTML`), shown in a `WebView`;
   - the native loop.

### How the page and the script talk

- **Page to script:** the page queues messages with `act(name, data)`. The script polls `window.__take()` every 250 ms.
- **Script to page:** the script calls page functions with `evaluateJavaScript`. Main ones: `start`, `loadReceipt`, `setPhoto`, `sent`, `verified`, `toast`.
- **Messages:**
  - `connect`, `openApps`, `pasteKey`;
  - `scan`, `paste`, `view`, `draft`, `clearDraft`, `loadPhoto`;
  - `setting`, `iosSettings`, `install`, `refresh`, `reset`;
  - `submit`, `undo`, `open`, `openweb`.

### Launch URLs

| URL | Effect |
|---|---|
| `scriptable:///run/SplitReceipt` | Open the app. The draft is restored. |
| `scriptable:///run/SplitReceipt?mode=manual` | Open with focus on adding items. |
| `scriptable:///run/SplitReceipt?source=clip` | Sent by the old clipboard shortcut. The app no longer reads the clipboard and asks you to update the shortcut. |
| `shortcuts://run-shortcut?name=Scan%20Receipt` | Start a scan. |
| `shortcuts://run-shortcut?name=Scan%20Receipt&input=text&text=reread` | ✨ Re-read the saved photo with Apple Intelligence. |

### Scan hand-off format

The shortcut passes one text value to Scriptable's **Run Script** action (script `SplitReceipt`, Input Type Text). The script receives it as `args.shortcutParameter` and opens its UI in the app. Nothing touches the clipboard.

```
<recognised text>
---SPLITRECEIPT-IMAGE---
<base64 JPEG, 1600 px wide, quality 0.5, no metadata>
```

- **Parameter shapes.** The string, a one-item array of it, or `{text, image}` are all accepted.
- **Re-read.** With Shortcut Input `reread`, the shortcut first runs the script with `SPLITRECEIPT-PHOTO` (Show When Run off). The script returns the saved photo as base64 via `Script.setShortcutOutput` and shows no UI. The shortcut then decodes it, asks **Use Model** (`is.workflow.actions.askllm`, `WFLLMModel = "Apple Intelligence"`, the Cloud model) for JSON, and runs the script with:

  ```
  SPLITRECEIPT-AI
  {"store": "...", "date": "YYYY-MM-DD", "items": [{"name": "...", "qty": 1, "price": 4.5}], "tax": 0, "tip": 0, "total": 0, "category": "Dining out"}
  ```

  The JSON may arrive wrapped in code fences or other text. The app takes the first `{` to the last `}`, drops items without a positive price, matches `category` to your Splitwise categories by name, and leaves the draft alone if nothing usable is left.
- **No clipboard.** The app never reads the clipboard for scans. Only the API key field and *Paste receipt text* use paste.

### Shortcut, if you build it by hand

0. `Text` `[Shortcut Input]`, then `If [Text] is reread`:
   `Run Script` SplitReceipt with `SPLITRECEIPT-PHOTO` (Show When Run off) → `Base64 Decode [Script Result]` → `Use Cloud model` with `[Base64 Decoded]` and the JSON prompt → `Text` `SPLITRECEIPT-AI`, a new line, `[Response]` → `Run Script` SplitReceipt with `[Text]` → `Stop This Shortcut`. `End If`.
1. `Choose from Menu` with three options:
   - **Camera** → `Take Photo`;
   - **Photos** → `Select Photos`;
   - **Enter manually** → `Open URLs` `scriptable:///run/SplitReceipt?mode=manual`, then `Stop This Shortcut`.
2. `Resize [Menu Result]` to width 1600. Reading text from the smaller image is much faster than from the full photo.
3. `Extract Text from [Resized Image]`, then `Convert [Resized Image]` to JPEG (quality 0.5, metadata off) → `Base64 Encode` (line breaks: None)
4. `Text`: `[Extracted Text]`, a new line, `---SPLITRECEIPT-IMAGE---`, a new line, `[Base64 Encoded]`
5. Scriptable `Run Script`: saved script **SplitReceipt**, Input Type **Text**, item `[Text]`, *Open When Run* on.
   - Its workflow identifier is `dk.simonbs.Scriptable.UnifiedRunScriptIntent`, with parameters `savedScript.identifier = "SplitReceipt"`, `inputType = "text"` and `text` = a token string for the Text output.

### Rebuilding the signed shortcut (macOS)

Edit the workflow plist, for example with Python `plistlib`, then sign it:

```bash
shortcuts sign --mode anyone --input Shortcut.wflow --output "shortcut/Scan Receipt.shortcut"
```

### Splitwise API used

Base URL: `https://secure.splitwise.com/api/v3.0/`. Auth: `Authorization: Bearer <API key>`.

- **Reading:** `get_current_user`, `get_friends`, `get_groups`, `get_expenses?limit=200`.
- **`create_expense`:**
  - Fields: `cost`, `description`, `details`, `currency_code`, `group_id`, `date`, and `users__N__user_id` / `paid_share` / `owed_share`.
  - Sent as multipart when it includes the `receipt` file.
- **`get_categories`:** the category list. **`create_comment`:** posts the note.
- **`get_expense/{id}`:** confirms the expense after posting.
- **`delete_expense/{id}`:** Undo.

### Verify a change

```bash
node tests/parser.test.js
node tests/split.test.js
node tests/ai.test.js
```

All tests must print `PASS`. A quick syntax check for the whole script (it uses top-level `await`, like Scriptable):

```bash
node -e 'new (Object.getPrototypeOf(async function(){}).constructor)(require("fs").readFileSync("SplitReceipt.js","utf8"))'
```

On a phone:
- scan a receipt;
- post with a friend, using a description containing **TEST**;
- check the expense in Splitwise;
- tap **Undo**.

### Rules for contributions

- **No real data in the repo:** no real receipts, OCR dumps, photos, names or API keys. Test cases are made-up receipts shaped like real OCR output.
- **Everything stays in one file,** `SplitReceipt.js`, so users can paste a single script.
- **The widget never shows names.**

## License and credits

Made by [hsjeevan](https://github.com/hsjeevan). © 2026 hsjeevan. All rights reserved.

Released under the MIT License. See [LICENSE](LICENSE).
