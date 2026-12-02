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
- **Settings (⚙︎).** Refresh friends, clear saved app data, or reset your API key.
- **Home-screen widget, with no money shown.** It has a one-tap Scan button, your splits this month, recent splits (what, with whom, when) and the people you split with most.

## Setup

1. **Install [Scriptable](https://apps.apple.com/app/scriptable/id1405459188)** and add `SplitReceipt.js` as a script named `SplitReceipt`. You can copy it into the Scriptable folder in iCloud Drive or paste it into a new script.
2. **Import the shortcut.** In SplitReceipt tap ⚙︎ → *Install / update the Scan Receipt shortcut*, or open [`shortcut/Scan Receipt.shortcut`](shortcut/) on your iPhone. Its name must stay **Scan Receipt**. Or build it yourself:
   - `Choose from Menu`: *Camera* → `Take Photo`, *Photos* → `Select Photos`
   - `Extract Text from [Menu Result]`
   - `Resize [Menu Result]` to width 1100 → `Convert` to JPEG (quality 0.55, don't keep metadata) → `Base64 Encode`
   - `Text`: `[Extracted Text]`, a new line, `---SPLITRECEIPT-IMAGE---`, a new line, `[Base64 Encoded]`
   - `Copy [Text] to Clipboard`
   - `Open URLs`: `scriptable:///run/SplitReceipt?source=clip`
3. **Get a Splitwise API key.** Go to <https://secure.splitwise.com/apps>, register an app, and copy the API key. The script asks for it the first time it runs and keeps it in the iOS Keychain. To reset the key, run `scriptable:///run/SplitReceipt?reset=1`.
4. **Optional widget.** Add a Scriptable widget to your home screen and set its script to SplitReceipt.

The first time you scan, iOS asks whether Scriptable may paste from Shortcuts. Tap **Allow Paste**, or set Scriptable to always allow it under *Settings → Apps → Scriptable → Paste from Other Apps*.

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
