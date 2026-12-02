# SplitReceipt

Scan a receipt on your iPhone, choose who had what, and post the split to [Splitwise](https://www.splitwise.com). Everything runs on the phone:

- **[Scriptable](https://scriptable.app)** runs the app.
- **Apple's on-device text recognition** (Live Text, through Shortcuts) reads the receipt.
- **The Splitwise API** gets the expense.

> Status: early and still changing. Expect rough edges.

## Features

- **Scan or pick a photo.** A small Shortcut opens the camera or your Photos, reads the text with Apple's OCR and passes it to the script.
- **Receipt parser that checks the math.** Live Text often reads receipts column by column: all the names, then all the prices. The parser doesn't rely on line order. It looks for the receipt's own arithmetic (*items = subtotal* and *subtotal + tax + tip = total*) and tells you whether the items add up.
  - It handles POS codes such as `8.99 TE` and `F $6.99 Tx1`.
  - It handles comma decimals, discounts, weight and "3 FOR $1" lines, and gratuity.
- **Split by item or evenly.** Friends you shared recent expenses with come first. Each item can be shared by anyone, tax and tip are shared in proportion, and you can pick who paid and a group.
- **See the receipt while you check.** The shortcut also sends a small copy of the photo (location data removed), shown above the items. Tap it for full screen and double-tap to zoom, then fix any name or price.
- **Store name.** Read from the receipt: the line above the street address, a "shopping at …" footer, or a line that names a café, market and so on.
- **Several payers.** Choose *Paid by → Multiple people…* and enter what each person paid. The amounts must add up to the total before you can post.
- **Review, post, check, undo.** After posting, the expense is read back from Splitwise to confirm it's there, and you can undo it in one tap. *Open Splitwise* opens the Splitwise app (`splitwise://`), or the website if the app isn't installed.
- **Quantities.** Lines like `2 Masala Dosa` or `Naan x3` become an item with a ×2/×3 stepper, and you can split by count — of 5, you take 2 and a friend takes 3.
- **Live Text on the photo.** View photo opens iOS's previewer: pinch to zoom, press and hold to select and copy text right on the receipt.
- **Receipt attached.** The photo is uploaded with the Splitwise expense (turn off in Settings).
- **Private by default.** *Split with* shows only the people you picked; the full friend list appears only while picking. The widget can hide names.
- **Receipt date.** Taken from the receipt when it can be read, editable before posting.
- **Drafts.** Your split and its photo are saved as you go and restored automatically (for 12 hours), so switching to the shortcut, Enter manually or an accidental close loses nothing.
- **Settings (⚙︎).** Install the shortcut, turn clipboard reading off, paste receipt text, refresh friends, clear app data or disconnect Splitwise. Resets return you to the start screen.
- **Home-screen widget, with no money shown.** Tapping it opens the app; the medium and large sizes have **Scan** and **Add manually** buttons. It shows your splits this month, recent splits (what, with whom, when) and the people you split with most.

## Setup

1. **Install [Scriptable](https://apps.apple.com/app/scriptable/id1405459188)** and add `SplitReceipt.js` as a script named `SplitReceipt`. You can copy it into the Scriptable folder in iCloud Drive or paste it into a new script.
2. **Import the shortcut.** In SplitReceipt tap ⚙︎ → *Install / update the Scan Receipt shortcut*, or open [`shortcut/Scan Receipt.shortcut`](shortcut/) on your iPhone. Its name must stay **Scan Receipt**. Or build it yourself:
   - `Choose from Menu`: *Camera* → `Take Photo`, *Photos* → `Select Photos`
   - `Extract Text from [Menu Result]`
   - `Resize [Menu Result]` to width 1100 → `Convert` to JPEG (quality 0.55, don't keep metadata) → `Base64 Encode`
   - `Text`: `[Extracted Text]`, a new line, `---SPLITRECEIPT-IMAGE---`, a new line, `[Base64 Encoded]`
   - `Copy [Text] to Clipboard`
   - `Open URLs`: `scriptable:///run/SplitReceipt?source=clip`
3. **Connect Splitwise.** On first run the app walks you through it: open Splitwise Apps, register an app with any name, copy its API key and paste it in. The key is checked with Splitwise and kept in the iOS Keychain. Disconnect any time from Settings.
4. **Optional widget.** Add a Scriptable widget to your home screen and set its script to SplitReceipt.

The shortcut menu offers **Camera**, **Photos** and **Enter manually**. Scans are handed over through the clipboard, so iOS asks whether Scriptable may paste. Tap **Allow Paste**, or set it under *Settings → Apps → Scriptable → Paste from Other Apps*. You can switch clipboard reading off in the app's Settings.

## Privacy

- The receipt text is read on the device by Apple's OCR.
- The only network calls go to `secure.splitwise.com`, with your own API key.
- The API key stays in the iOS Keychain.
- A small cache of your friends and balances is stored in Scriptable's local Documents folder.

## Development

The parser can be tested on a Mac with Node:

```bash
node tests/parser.test.js
```

The test cases are made-up receipts shaped like real Live Text output. Please don't commit real receipts: they contain addresses, card digits and names.

## License

MIT. See [LICENSE](LICENSE).
