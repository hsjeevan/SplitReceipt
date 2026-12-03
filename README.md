# SplitReceipt

Scan a receipt on your iPhone, choose who had what, and post the split to [Splitwise](https://www.splitwise.com).

How it works:
- **[Scriptable](https://scriptable.app)** runs the app (one script).
- **A Shortcut** takes the photo and reads the text on your phone.
- **Your Splitwise API key** lets it add the expense to your account.

No server, no extra account.

---

## What you need

- An iPhone
- The free [Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app
- A Splitwise account
- Optional: iOS 26 with Apple Intelligence turned on, for **✨ Re-read**

## Setup (about 5 minutes)

1. **Install Scriptable** from the App Store.
2. **Add the script.** In Scriptable tap **+**, paste everything from [`SplitReceipt.js`](SplitReceipt.js) and name the script **SplitReceipt**.
3. **Get your Splitwise API key.**
   - Go to [secure.splitwise.com/apps](https://secure.splitwise.com/apps) and tap **Register your application**.
   - Use any name. For the website, enter `https://example.com`.
   - Copy the **API key**.
   - The app's first screen has a button that opens this page.
4. **Connect.** Run SplitReceipt, paste the key and tap **Connect**.
5. **Install the shortcut.** In the app tap **⚙︎ → Install / update the Scan Receipt shortcut**, then **Add Shortcut**. Keep the name **Scan Receipt**.

Optional: long-press the Home Screen, add a **Scriptable** widget, tap it and choose **SplitReceipt**.

## Using it

1. Tap **Scan receipt**, then take a photo or pick one from Photos.
2. Check the items. Tap a name or price to fix it.
3. **Add people** and tap whose items are whose (or choose **Split evenly**).
4. Tap **Review**, then **Add to Splitwise**.
5. Made a mistake? Tap **Undo**.

Got the receipt in WhatsApp, Photos or Files? Tap **Share → Scan Receipt** and it skips the menu. If the image isn't a receipt, your current split stays as it was.

No receipt? Tap **Add manually** and type the items or a total.

## Features

- **Share to scan.** Share a receipt photo from any app straight to Scan Receipt.
- **Reads the receipt.** It finds the items, tax, tip and total, and checks that they add up.
- **Quantities.** "2 Coffee" or "Fries x3" gets a counter, so you can take 1 of the 3 sodas and a friend takes 2.
- **Discount.** Enter a coupon or savings amount; it comes off the total and is shared in proportion, like tax.
- **Just for you.** Post an expense with no friends added, for your own tracking.
- **Split by item or evenly.** Tax and tip are shared in proportion to what each person had. You can pick a group, who paid, or several payers.
- **Store, date and category.** Filled in from the receipt, and you can change them. Add an optional note.
- **✨ Re-read.** If the scan looks wrong, Apple Intelligence reads the photo again: store, date, category and every item.
- **View photo.** Zoom in to check the items against the receipt.
- **Photo attached.** The receipt photo is added to the Splitwise expense.
- **Drafts.** Your split is saved as you go and comes back for 12 hours. **Start over** clears it, with Undo.
- **Widget.** Your share this month and recent amounts, never names. The small widget can start a scan straight away.

## Privacy

- The text is read on your phone.
- **✨ Re-read** (only when you tap it) sends the photo to Apple's Private Cloud Compute, which Apple says doesn't keep it.
- The only network calls go to Splitwise, using your key. The key is stored in the iOS Keychain.
- The latest receipt photo is also kept as one file in `iCloud Drive/Shortcuts/SplitReceipt/`, replaced on every scan, so ✨ Re-read can use it.
- Friends, the draft, the last photo and settings are saved in Scriptable. **⚙︎ → Clear saved app data** removes them.

## Troubleshooting

- **"Shortcut not found":** the shortcut must be named exactly **Scan Receipt**.
- **Add Shortcut didn't open:** open **Files → Downloads** and tap `Scan Receipt.shortcut`.
- **Key stopped working:** **⚙︎ → Disconnect**, then connect again with a new key.
- **Re-read does nothing:** it needs iOS 26 with Apple Intelligence turned on.
- The share button in the top corner belongs to Scriptable and can't be hidden.

---

## For developers

### Files

| Path | What it is |
|---|---|
| `SplitReceipt.js` | The whole app, in one Scriptable script. |
| `shortcut/Scan Receipt.shortcut` | The signed Shortcut, importable by anyone. |
| `tests/*.test.js` | Node tests: receipt parser, split maths, Apple Intelligence replies. |

### Tests

```bash
for t in tests/*.test.js; do node "$t"; done
```

Every line must print `PASS`. Syntax check (the script uses top-level `await`, like Scriptable):

```bash
node -e 'new (Object.getPrototypeOf(async function(){}).constructor)(require("fs").readFileSync("SplitReceipt.js","utf8"))'
```

On a phone: scan, post with a friend using a description containing **TEST**, check it in Splitwise, then tap **Undo**.

### How the shortcut talks to the script

The shortcut runs Scriptable's **Run Script** (script `SplitReceipt`, input type Text). The script reads it as `args.shortcutParameter`. Nothing goes through the clipboard.

**Scan** (the first line is `SPLITRECEIPT-SHARED` when the image came from the share sheet; the app then checks it looks like a receipt):

```
<recognised text>
---SPLITRECEIPT-IMAGE---
<base64 JPEG, 1600 px wide>
```

**Re-read** (`shortcuts://run-shortcut?name=Scan%20Receipt&input=text&text=reread`):
1. Each scan saves its resized photo to `iCloud Drive/Shortcuts/SplitReceipt/receipt.jpg`. Re-read reads that file, so it never calls Scriptable mid-run (this broke after a share-sheet scan).
2. **Use Model** (the Cloud model) reads the photo.
3. The shortcut runs the script with its reply:

```
SPLITRECEIPT-AI
{"store": "...", "date": "YYYY-MM-DD", "category": "Dining out",
 "items": [{"name": "Burger", "qty": 1, "price": 9.5}], "tax": 0.8, "tip": 0, "discount": 0, "total": 10.3}
---SPLITRECEIPT-IMAGE---
<base64 JPEG of the photo, so the app shows it again>
```

Other launch URLs: `scriptable:///run/SplitReceipt` opens the app, and `?mode=manual` opens it ready to add items.

### Rebuilding the shortcut (macOS)

Edit the workflow plist, then sign it:

```bash
shortcuts sign --mode anyone --input Shortcut.wflow --output "shortcut/Scan Receipt.shortcut"
```

### Splitwise API

Base URL `https://secure.splitwise.com/api/v3.0/`, header `Authorization: Bearer <API key>`.

- **Read:** `get_current_user`, `get_friends`, `get_groups`, `get_categories`, `get_expenses`.
- **Write:** `create_expense` (multipart when the receipt photo is attached), `create_comment` for the note, `get_expense/{id}` to confirm, and `delete_expense/{id}` for Undo.

### Rules

- **No real data in the repo:** no real receipts, photos, names or API keys.
- **One file:** everything stays in `SplitReceipt.js`, so people can paste a single script.
- **The widget never shows names.**

## License and credits

Made by [hsjeevan](https://github.com/hsjeevan). © 2026 hsjeevan. All rights reserved.

Released under the MIT License. See [LICENSE](LICENSE).
