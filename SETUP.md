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

## 5. Install it on your iPhone

1. Open your app address (`https://YOUR-NAME.github.io/pf-mobile/`) in **Safari**.
2. Tap the **Share** button, then **Add to Home Screen**, then **Add**.
3. Open **Passbook** from your Home Screen. It opens full-screen and works offline.
4. To try it out, tap **Try it with sample data**. When you're done, go to
   More and tap **Remove sample data**.

## 6. Bring in bank SMS automatically (iOS Shortcut)

iPhone apps can't read your Messages. Instead, a Shortcuts automation passes each bank
SMS to Passbook.

1. Open the **Shortcuts** app, then **Automation**, then **+** (New Automation), then **Message**.
2. **Message Contains**: `debited`. Choose **Run Immediately** and turn off *Notify When Run*. Tap **Next**.
3. Tap **New Blank Automation** and add these actions:
   1. **URL Encode**, with input set to *Shortcut Input* (or *Message*). If you see a choice, pick the message **Content**.
   2. **Text**: type your app address followed by `#sms=`, then insert the
      *URL Encoded Text* variable right after it. For example:
      `https://YOUR-NAME.github.io/pf-mobile/#sms=`*[URL Encoded Text]*
   3. **Open URLs**, with input set to the *Text* from the previous step.
4. Make the same automation again for the words `credited`, `spent` and `sent`. Many banks
   use one of these four words.

The message travels after the `#`, which browsers never send to any server. GitHub
doesn't see it either.

**Important: Safari and the Home Screen app keep separate data.** "Open URLs" opens
**Safari**, and on iPhone a Home Screen app has its own storage, separate from Safari's.
Choose one of these:

- **Simplest:** use Passbook in Safari instead of from the Home Screen (pin the tab or add a
  bookmark). The Shortcut and the app then share the same data.
- **Home Screen app:** add a **Copy to Clipboard** action (with the message) before *Open URLs*.
  When you next open Passbook, tap **+**, then **Paste from clipboard**, then **Add**.
  Duplicates are skipped automatically, so pasting the same message twice is harmless.

You can always paste messages by hand too: tap **+**, paste one or more SMS (leave a blank
line between them), then tap **Add**.

## 7. Back up now and then

All data is only on your phone. Deleting the app from the Home Screen, or clearing Safari
website data, deletes it. In **More**, tap **Backup**, then **Save backup (JSON)**, and keep the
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
