# Set up your own Passbook

This takes about 20 minutes. You don't need to know how to code. When you're done you'll
have your own copy of the app on your iPhone. Your money data stays on your phone. There's
no shared server, and nobody else (including whoever made this template) can see it.

You need: a GitHub account (free), a Google account (the Gmail you want to read), and an iPhone.

---

## 1. Make your own copy on GitHub

1. Sign in at github.com and open this project's page.
2. Click **Fork**, then **Create fork**. You now have your own copy at
   `github.com/YOUR-NAME/pf-mobile`.

## 2. Turn on GitHub Pages (free hosting for the app files)

1. In your fork, open **Settings**, then **Pages** (in the left menu).
2. Under *Build and deployment*, set **Source** to *Deploy from a branch*, choose the
   **main** branch and the **/ (root)** folder, then click **Save**.
3. Wait a minute and refresh. GitHub shows your app's address, something like
   `https://YOUR-NAME.github.io/pf-mobile/`. Write it down. You'll need it twice below.

GitHub only hosts the app's files. Your transactions are never uploaded there.

## 3. Create your own Google sign-in (only needed for Gmail import)

Skip this step if you only want to use SMS. You can come back to it later.

1. Go to **console.cloud.google.com** and sign in with the Gmail account you want to read.
2. At the top, click the project picker, then **New project**. Name it `Passbook`, then click **Create**.
3. Open **APIs & Services**, then **Library**. Search for **Gmail API** and click **Enable**.
4. Open **APIs & Services**, then **OAuth consent screen** (it may be called *Google Auth Platform*).
   - Choose **External**, app name `Passbook`, and your own e-mail for the support and contact fields.
   - Under **Audience** (or *Test users*), click **Add users** and add **your own Gmail address**.
     Leave the app in **Testing**. As your own test user you don't need Google's verification.
   - Under **Data access** (or *Scopes*), add `https://www.googleapis.com/auth/gmail.readonly`.
5. Open **Credentials**, then **Create credentials**, then **OAuth client ID**.
   - Application type: **Web application**.
   - **Authorised JavaScript origins**: add `https://YOUR-NAME.github.io`
     (only that part: no `/pf-mobile`, no slash at the end).
   - **Authorised redirect URIs**: add `https://YOUR-NAME.github.io/pf-mobile/`
     (the full app address, with the slash at the end). iPhone Safari sometimes blocks
     Google's sign-in window; the app then uses a full-page sign-in that returns here.
   - Click **Create** and copy the **Client ID**. It ends in `.apps.googleusercontent.com`.
     You don't need the client secret. Don't paste it anywhere.

In Testing mode Google asks you to sign in again about once a week. That's expected.

## 4. Paste your client ID into the app

1. In your fork on GitHub, open **config.js** and click the pencil icon (Edit).
2. Put your client ID between the quotes:
   ```js
   googleClientId: '1234567890-abc123.apps.googleusercontent.com',
   ```
3. Click **Commit changes**. GitHub Pages updates in about a minute.

The client ID isn't a secret. It only works on the address you listed in step 3.

## 5. Put it on your iPhone (use Safari)

**Always use Passbook in Safari.** On iPhone, an app opened as a separate "web app" from the
Home Screen keeps its own storage, apart from Safari. The SMS Shortcut (step 6) can only
open Safari, so everything has to live in Safari. A Home Screen icon that opens Safari gives
you the same one-tap launch.

1. Open your app address (`https://YOUR-NAME.github.io/pf-mobile/`) in **Safari**.
2. Tap **Share**, then **Add to Home Screen**. **Switch off "Open as Web App"**, then tap **Add**.
3. The **Passbook** icon now opens Safari on the app. It works offline too.
4. To try it out, tap **Try it with sample data**. When you're done, go to
   More and tap **Remove sample data**.

If Passbook ever shows a red "Use Passbook in Safari" note, it was added as a web app.
Delete that icon and repeat step 2.

## 6. Bring in your transactions

### Gmail (main way)

For banks and cards that email you about every transaction: in Passbook open **More**,
then **Gmail**, then **Connect Gmail**, and sign in. Tap **Fetch** whenever you want the
latest. Messages are read and parsed on your phone only.

### Last month's history: a bank statement

Gmail reads the last 90 days of alert e-mails. For banks that don't e-mail, or to start with
exact balances, import a statement:

1. In your bank's app or netbanking, download last month's account statement as PDF,
   Excel (XLS/XLSX) or CSV, and save it to Files.
2. In Passbook tap **Import statement** (on the first screen, or under **More**), then pick the file.
3. Locked PDF? Type the password your bank's e-mail gave you. It's used once and not saved.
4. Check the summary (account, dates, opening and closing balance, how many are new) and
   tap **Import**. Rows already in Passbook from Gmail or SMS are skipped.

If Passbook doesn't recognise the layout, it asks which column is the date, description,
withdrawal, deposit and balance. Scanned (image) PDFs have no text; use the Excel or CSV download.

### SMS, only for banks that don't email (one Shortcut)

Some banks only send an SMS for small payments. One ready-made Shortcut covers them all.
It passes every SMS that mentions an amount (Rs / INR / ₹, or "debited" / "credited") to
Passbook. Passbook's own parser keeps the transactions and drops OTPs, offers and the rest,
so there is no bank list to keep up to date.

1. In Passbook open **More**, then **Bank SMS automation**. Tap **Copy** next to your address,
   then tap **Get the Shortcut**. (Or open `shortcuts/Passbook-SMS.shortcut` from your
   GitHub copy.) If Safari only downloads it, open **Downloads** and tap it.
2. Tap **Add Shortcut** and paste your Passbook address when it asks. That's the only question.
3. **Test it by hand:** copy a bank SMS from Messages, open Shortcuts, tap **Passbook SMS**,
   paste the message and tap **Done**. Safari opens Passbook and shows "Added 1 transaction".
   (The first time, iOS may ask to allow opening Safari: tap **Allow**.)
4. In Shortcuts open **Automation**, tap **+**, then **Message**. Leave **Sender** and
   **Message Contains** empty, so it runs for every SMS (if your iPhone insists on a word,
   use `Rs`). Choose **Run Immediately**, tap **Next**, then pick **Passbook SMS**.

When a bank SMS arrives, Safari opens Passbook for a moment and adds the transaction.
The message travels after the `#` in the link. Browsers never send that part to any server,
so GitHub doesn't see it either.

If nothing happens:
- Run the hand test in step 3 first. If that works, the problem is the automation.
- Open the automation and check it says **Run Immediately**, and that the **Run Shortcut**
  action's input is **Shortcut Input** (tap it to choose). On some iOS versions you can pick
  **Message → Content** instead; that works too.
- Safari can only open while the iPhone is unlocked. Messages that arrive while it is
  locked may be skipped; paste those by hand.

You can always paste messages by hand too: tap **+**, paste one or more SMS (leave a blank
line between them), then tap **Add**. Duplicates are skipped automatically.

## 7. Back up now and then

All data is only on your phone, in Safari. Clearing Safari's website data deletes it. In **More**, tap **Backup**, then **Save backup (JSON)**, and keep the
file in iCloud Drive or Files. To restore it, tap **Restore or import**.

---

### Updating your copy later

When this template gets improvements, open your fork on GitHub and click **Sync fork**.
Your `config.js` stays as it is unless the update changes it too.

### Troubleshooting

- **"Add your Google OAuth client ID" message:** `config.js` is empty, or GitHub Pages
  hasn't updated yet. Wait a minute and reopen the app.
- **Google says "Access blocked" or "origin mismatch":** the origin in step 3 must be exactly
  `https://YOUR-NAME.github.io`.
- **Google says the app isn't verified:** tap *Continue*. You're the test user of your own app.
- **An SMS wasn't recognised:** paste it into the **+** box. If it still isn't picked up,
  open an issue with the message, after replacing your account digits and names with made-up ones.
