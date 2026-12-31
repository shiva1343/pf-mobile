# Passbook: a private money diary for iPhone

A personal-finance app you install from Safari (a PWA). It turns Indian bank, card and UPI
alerts into a ledger, with categories, monthly budgets, bill reminders and a month summary.

- **Your data stays on your phone.** Everything is stored in the browser's IndexedDB on the device.
  There's no backend, no account, no analytics and no third-party scripts.
- **Gmail (main path):** sign in with Google on the phone, and the app reads bank alert e-mails
  and card statements using the read-only Gmail permission. They're parsed on the phone.
  The short-lived sign-in token (about an hour) is kept only in this tab's session storage
  until it expires, and is sent only to Google. If Safari blocks Google's sign-in window,
  the app switches to Google's full-page sign-in and comes back to carry on with the check.
- **Bank statements (past months, any bank):** pick a statement downloaded from your bank
  (PDF, XLS/XLSX or CSV) and it's read on the phone. Headers of HDFC, ICICI, SBI, Axis and
  Kotak statements are recognised; for others you map the columns once. Locked PDFs ask
  for the password, which is used once and never stored. Opening and closing balances come
  from the statement, and rows already in Passbook from Gmail or SMS are folded into one entry.
- **Statements straight from Gmail:** Check Gmail also downloads statement PDFs (bank and card)
  and opens locked ones by itself: it reads the password hint in the e-mail ("first 4 letters
  of your name + DDMM", "Customer ID", "PAN"...) and builds the password from the details you
  type in More → Statement passwords, falling back to common Indian bank formats. Your details,
  the format per bank, and any password you choose to remember stay in the phone's local
  storage only. They're never sent, logged or put in the backup.
- **Balance now:** per account, the newest known balance (a statement's closing balance, or a
  later "Avl bal" in an SMS or e-mail) plus every transaction after it. Accounts are matched on
  bank + last 4 digits, and the same payment from a statement, Gmail and SMS counts once.
- **Auto-debits:** EMIs, SIPs, RDs, insurance premiums and loan repayments the bank takes by
  itself are spotted from their wording (or marked by hand on any regular payment or bill).
  The top of Home lists the next ones with date, amount and account, marked when due within
  5 days, and checks each account holds enough until the next income (payday worked out from
  your entries, or set by you): "Add ₹X to <account> before <date>". On screen only, no notifications.
- **Bank SMS, for banks that don't email:** one ready-made, signed iOS Shortcut
  (`shortcuts/Passbook-SMS.shortcut`), run by a single Message automation. It passes on
  any SMS that mentions an amount; Passbook's parser keeps only real transactions. The text
  rides after the `#` of the app's address, so the text never reaches a server. You can also paste messages by hand.
- **Use it in Safari.** The Shortcut can only open Safari, and a Home Screen *web app* has
  separate storage on iPhone, so the Home Screen icon is added with "Open as Web App" off
  (the manifest uses `display: browser`). If it's opened as a web app anyway, it shows a warning.
- **Backup:** export and import as JSON (full backup) or CSV (transactions).
- Works offline and supports dark mode and iPhone safe areas.

This is also a **template**: fork it and follow **[SETUP.md](SETUP.md)** to run your own
copy with your own Google client ID. Nothing is shared between copies.

## What it understands

SMS and e-mail alerts from HDFC, ICICI, SBI, Axis, Kotak, IDFC First, Yes, PNB and others;
UPI sent/received; debit and credit card spends; ATM withdrawals; NEFT/IMPS credits; refunds;
and Paytm or Amazon Pay wallets. From each one it pulls the amount, debit or credit,
merchant, account last 4 digits, date, balance or available limit, and the reference number.
OTPs, mandates ("will be debited"), collect requests, declined transactions and offers are
ignored. Card statement e-mails become bill reminders with the due date and amount due.

The same transaction arriving twice (for example SMS and e-mail, or pasted again) is
recognised by its reference number, or else by date, amount, account and merchant.

## Project layout

```
index.html            app shell (CSP meta tag, no inline scripts)
styles.css            all styles
config.example.js     template for config.js (your Google OAuth client ID)
config.js             your copy (empty by default)
sw.js                 service worker: offline app shell, never caches data or Google calls
manifest.webmanifest  install metadata
js/parser.js          SMS / e-mail parser (pure, no DOM)
js/categories.js      default categories and keyword rules
js/app.js             UI and state
js/db.js              IndexedDB wrapper
js/gmail.js           Google sign-in and Gmail fetch
js/csv.js             CSV import/export
js/statement.js       bank statement reader (header detection, PDF table rebuild, dedupe)
js/stmtfile.js        opens PDF / XLS / XLSX / CSV files in the browser
js/ledger.js          accounts by last 4 + bank, duplicate folding, balance now (pure)
js/pwhints.js         statement password hints, formats and candidates (pure)
js/gmailstmt.js       unlocks Gmail statement PDFs; details kept in localStorage only
vendor/               SheetJS and pdf.js, vendored (no CDN), loaded only for statements
js/samples.js         made-up demo messages
tests/                parser unit tests + headless browser smoke test
shortcuts/Passbook-SMS.shortcut   signed iOS Shortcut (import in one tap)
tools/build_shortcut.py  builds and signs it (macOS: `shortcuts sign --mode anyone`)
tools/make_icons.py   regenerates the icons
```

No build step: the files are served as they are.

## Develop

```sh
python3 -m http.server 8787        # then open http://localhost:8787
npm test                           # parser + Shortcut unit tests (Node 20+)
python3 tools/build_shortcut.py    # rebuild + sign the Shortcut after changing it
npm install && npm run smoke       # headless smoke test (uses your installed Google Chrome)
```

To test on an iPhone on the same Wi-Fi, serve over HTTPS (service workers and Google
sign-in need a secure origin), or push to your GitHub Pages fork.

Testing in the iOS Simulator: in this Xcode the Simulator app is called **Device Hub**
(`open -a /Applications/Xcode.app/Contents/Applications/DeviceHub.app`). It's heavy on the
laptop, so the headless Chrome smoke test is the normal check.

The signed Shortcut's certificate expires after about a year (the current one runs to January 2028).
Re-run `tools/build_shortcut.py` before then so new installs keep working.

All test messages are invented. Never commit real SMS, account numbers or e-mails.

## Privacy notes

- The CSP allows scripts only from this site and `accounts.google.com/gsi/` (Google sign-in,
  loaded only when you tap *Check Gmail*). Network access is limited to `gmail.googleapis.com`
  and Google's sign-in endpoints.
- `referrer` is off, nothing is cached except the app's own files, and the `#sms=` fragment is
  removed from the address bar as soon as it's read.
