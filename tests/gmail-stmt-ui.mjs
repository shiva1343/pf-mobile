// Headless Chrome: statements found in Gmail (fake Gmail API) are downloaded, unlocked with
// made-up details and the e-mail's password hint (or common formats), read and imported.
// One needs a typed password (inline, "remember for this bank"); one needs a hand-set format
// (Statement passwords section); one is broken. Checks the details never leave the page.
// Usage: node tests/gmail-stmt-ui.mjs   (needs python3 with pypdf to lock the test PDFs)
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ART = join(ROOT, 'tests/artifacts');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  if (path === '/config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end("window.PF_CONFIG = { googleClientId: '1-test.apps.googleusercontent.com' };"); }
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

// Made-up person.
const ME = { name: 'Test Kumar', dob: '1990-04-15', cards: '4321, 8765', pan: 'ABCDE1234F', custId: '99887766', mobile: '9000012345' };
const SECRETS = ['Test Kumar', 'TEST1504', 'test1504', '15041990', 'ABCDE1234F', '99887766', '9000012345', 'ZZ-Secret-77', 'TEST1990'];

const bankPdf = (bank, acct, rows) => `<html><body style="font:11px Arial"><p>${bank}</p><p>Account Number : XXXXXXXX${acct}</p>
  <table style="border-collapse:collapse;width:100%"><tr><th>Transaction Date</th><th>Transaction Remarks</th><th>Withdrawal Amount (INR )</th><th>Deposit Amount (INR )</th><th>Balance (INR )</th></tr>
  ${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="text-align:right">${r[2]}</td><td style="text-align:right">${r[3]}</td><td style="text-align:right">${r[4]}</td></tr>`).join('')}</table></body></html>`;
const cardPdf = (bank, rows) => `<html><body style="font:11px Arial"><p>${bank} Credit Card Statement</p>
  <table style="border-collapse:collapse;width:100%"><tr><th>Date</th><th>Transaction Details</th><th>Amount (Rs.)</th></tr>
  ${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="text-align:right">${r[2]}</td></tr>`).join('')}</table></body></html>`;

// id, sender, subject, body (with or without a hint), pdf html, password ('' = not locked)
const MAILS = [
  { id: 's1', from: 'HDFC Bank <emailstatements.cards@hdfcbank.example>', subject: 'Your HDFC Bank Credit Card Statement for card ending 4321',
    body: 'Dear Customer, your credit card statement is attached. To open it, enter the first 4 letters of your name in CAPITALS followed by your date of birth in DDMM format. Total Amount Due Rs. 1,700.00. Minimum Amount Due Rs. 100.00. Payment Due Date 05/12/2024.',
    html: cardPdf('HDFC Bank', [['02/11/2024', 'FAKE STORE MUMBAI', '1,200.00'], ['09/11/2024', 'FAKE FUEL', '500.00']]), pw: 'TEST1504' },
  { id: 's2', from: 'SBI Card <statements@sbicard.example>', subject: 'SBI Card Monthly Statement - card ending 8765',
    body: 'Your SBI Card statement is attached. Password: your date of birth (DDMMYYYY) followed by the last 4 digits of your card.',
    html: cardPdf('SBI Card', [['04/11/2024', 'FAKE MART', '900.00']]), pw: '150419908765' },
  { id: 's3', from: 'ICICI Bank <estatement@icicibank.example>', subject: 'Your ICICI Bank account statement',
    body: 'Dear Customer, please find attached your account statement for November 2024.',
    html: bankPdf('ICICI Bank', '2222', [['01/11/2024', 'UPI/434900000601/FAKECAFE', '300.00', '', '9,700.00'], ['30/11/2024', 'NEFT/ACME PAYROLL', '', '40,000.00', '49,700.00']]), pw: 'test1504' },
  { id: 's4', from: 'Kotak Mahindra Bank <statements@kotak.example>', subject: 'Kotak account e-statement',
    body: 'Your statement is attached. The password to open this e-statement is your Customer ID (CRN).',
    html: bankPdf('Kotak Mahindra Bank', '5555', [['10/11/2024', 'UPI/434900000701/FAKESHOP', '1,000.00', '', '19,000.00']]), pw: '99887766' },
  { id: 's5', from: 'Axis Bank <statements@axisbank.example>', subject: 'Axis Bank account statement',
    body: 'Please use your PAN in capitals as the password to view the attached statement.',
    html: bankPdf('Axis Bank', '6666', [['12/11/2024', 'UPI/434900000801/FAKEGROCER', '250.00', '', '4,750.00']]), pw: 'ABCDE1234F' },
  { id: 's6', from: 'Yes Bank <estatements@yesbank.example>', subject: 'Yes Bank statement',
    body: 'Your statement is attached. It is protected with the password you set in net banking.',
    html: bankPdf('Yes Bank', '7777', [['15/11/2024', 'UPI/434900000901/FAKEDINER', '400.00', '', '7,600.00']]), pw: 'ZZ-Secret-77' },
  { id: 's7', from: 'AU Small Finance Bank <statements@aubank.example>', subject: 'AU Bank statement',
    body: 'Your monthly statement is attached.',
    html: bankPdf('AU Bank', '8888', [['18/11/2024', 'UPI/434900001001/FAKEPHARMA', '150.00', '', '2,850.00']]), pw: 'TEST1990' },
  { id: 's8', from: 'IDFC First Bank <statements@idfcfirst.example>', subject: 'IDFC FIRST Bank statement', body: 'Statement attached.', html: null, pw: '' },
];

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, ' ').slice(0, 800)}`); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
try {
  await mkdir(ART, { recursive: true });
  const PDF = {};
  for (const m of MAILS) {
    if (!m.html) { PDF[m.id] = Buffer.from('%PDF-1.4 this is not really a pdf'); continue; }
    const p = await browser.newPage();
    await p.setContent(m.html);
    const plain = join(ART, `g-${m.id}.pdf`); const locked = join(ART, `g-${m.id}-locked.pdf`);
    await writeFile(plain, await p.pdf({ format: 'A4' }));
    await p.close();
    execFileSync('python3', ['-c', `import sys
from pypdf import PdfReader, PdfWriter
r = PdfReader(sys.argv[1]); w = PdfWriter()
for p in r.pages: w.add_page(p)
w.encrypt(sys.argv[3], algorithm="RC4-128"); w.write(sys.argv[2])`, plain, locked, m.pw], { cwd: tmpdir() });
    PDF[m.id] = readFileSync(locked);
  }

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const leaks = [];
  ctx.on('request', (r) => {
    const hay = `${r.url()} ${r.postData() || ''} ${JSON.stringify(r.headers())}`;
    for (const s of SECRETS) if (hay.includes(s) || hay.includes(encodeURIComponent(s))) leaks.push(`${s} in ${r.url()}`);
  });
  const downloads = [];
  await ctx.route('https://gmail.googleapis.com/**', async (route) => {
    const u = new URL(route.request().url());
    const parts = u.pathname.split('/');
    if (u.pathname.endsWith('/messages')) return route.fulfill({ json: { messages: MAILS.map((m) => ({ id: m.id })) } });
    if (parts.includes('attachments')) {
      const id = parts[parts.indexOf('messages') + 1];
      downloads.push(id);
      return route.fulfill({ json: { size: PDF[id].length, data: b64u(PDF[id]) } });
    }
    const id = parts.pop(); const m = MAILS.find((x) => x.id === id);
    return route.fulfill({ json: { id, internalDate: String(Date.UTC(2024, 11, 2, 6, MAILS.indexOf(m))), payload: {
      mimeType: 'multipart/mixed', headers: [{ name: 'Subject', value: m.subject }, { name: 'From', value: m.from }],
      parts: [{ mimeType: 'text/plain', body: { data: b64u(m.body) } },
        { mimeType: 'application/pdf', filename: `${id}-statement.pdf`, body: { attachmentId: `att-${id}`, size: PDF[id].length } }],
    } } });
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const consoleText = []; page.on('console', (m) => consoleText.push(m.text()));
  const all = (store) => page.evaluate((s) => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); };
  }), store);
  const statusOf = (who) => page.evaluate((w) => [...document.querySelectorAll('[data-testid="gmail-stmts"] .stmt-item')]
    .filter((li) => li.textContent.includes(w)).map((li) => `${li.dataset.status} ${li.textContent.replace(/\s+/g, ' ')}`)[0] || '', who);

  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  await page.evaluate(async () => { const m = await import('./js/gmail.js'); m._testing.setToken('fake'); });

  await step('Card last-4s: older comma list migrates to one numeric box per card', async () => {
    await page.evaluate(() => localStorage.setItem('pf-stmt-details', JSON.stringify({ name: 'Old', cards: '1111, 2222' })));
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    await page.evaluate(async () => { const m = await import('./js/gmail.js'); m._testing.setToken('fake'); });
    await page.click('.tabbar [data-view="more"]');
    await page.waitForSelector('[data-testid="card-inputs"]');
    const boxes = await page.$$eval('#stmt-details-form [name="card"]', (els) => els.map((e) => [e.value, e.inputMode, e.maxLength, e.pattern]));
    expect(JSON.stringify(boxes) === JSON.stringify([['1111', 'numeric', 4, '[0-9]*'], ['2222', 'numeric', 4, '[0-9]*']]), JSON.stringify(boxes));
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-details')).cards);
    expect(Array.isArray(stored) && stored.join() === '1111,2222', JSON.stringify(stored));
    const noCommaHint = await page.textContent('[data-testid="card-inputs"]');
    expect(!/comma/i.test(noCommaHint), noCommaHint);
    // remove both: the last one only empties
    await page.click('#stmt-details-form .card-in:nth-child(1) [data-action="card-remove"]');
    await page.click('#stmt-details-form .card-in:nth-child(1) [data-action="card-remove"]');
    const left = await page.$$eval('#stmt-details-form [name="card"]', (els) => els.map((e) => e.value));
    expect(left.length === 1 && left[0] === '', JSON.stringify(left));
  });

  await step('Statement passwords: details saved on this phone only', async () => {
    await page.evaluate(() => localStorage.removeItem('pf-stmt-details'));
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    await page.evaluate(async () => { const m = await import('./js/gmail.js'); m._testing.setToken('fake'); });
    await page.click('.tabbar [data-view="more"]');
    await page.waitForSelector('[data-testid="stmt-passwords"]');
    for (const [k, v] of Object.entries(ME)) if (k !== 'cards') await page.fill(`#stmt-details-form [name="${k}"]`, v);
    const [c1, c2] = ME.cards.split(/\D+/);
    await page.fill('#stmt-details-form .card-in:nth-child(1) [name="card"]', c1);
    await page.click('#stmt-details-form [data-action="card-add"]');
    const foc = await page.evaluate(() => [document.activeElement === document.querySelector('#stmt-details-form .card-in:nth-child(2) [name="card"]'), document.activeElement.outerHTML.slice(0, 120), document.querySelectorAll('#stmt-details-form [name="card"]').length]); expect(foc[0], 'new box focused ' + JSON.stringify(foc));
    await page.keyboard.type('87a65x9'); // non-digits stripped, max 4
    expect(await page.inputValue('#stmt-details-form .card-in:nth-child(2) [name="card"]') === c2, 'second box = ' + c2);
    await page.click('#stmt-details-form button[type="submit"]');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-details')));
    expect(saved.name === 'Test Kumar' && saved.dob === '1990-04-15' && saved.cards.join() === '4321,8765' && saved.pan === 'ABCDE1234F', JSON.stringify(saved));
  });

  await step('Check Gmail reads statements: hint formats, common formats, card digits from the e-mail', async () => {
    await page.click('[data-action="gmail-sync"]');
    await page.waitForFunction(() => /Read \d+ e-mails/.test(document.querySelector('#toast').textContent), null, { timeout: 120000 });
    const toast = await page.textContent('#toast');
    expect(/5 statements read, 2 need a password/.test(toast), toast);
    for (const who of ['HDFC', 'SBI Card', 'ICICI', 'Kotak', 'Axis']) {
      const s = await statusOf(who);
      expect(/^ok .*Read OK/.test(s) && /November 2024/.test(s), `${who}: ${s}`);
    }
    expect(/^password .*Password needed/.test(await statusOf('Yes Bank')), await statusOf('Yes Bank'));
    expect(/^password/.test(await statusOf('AU')), await statusOf('AU'));
    expect(/^error .*Couldn.t read/.test(await statusOf('IDFC')), await statusOf('IDFC'));
    expect(downloads.length === 8, `downloads ${downloads}`);
  });

  await step('imported: bank statements set the balance anchor, card statements land on the cards', async () => {
    const accts = await all('accounts');
    const icici = accts.find((a) => a.last4 === '2222');
    expect(icici && icici.type === 'bank' && icici.statement && icici.statement.closing === 49700 && icici.statement.to === '2024-11-30', JSON.stringify(icici));
    const card = accts.find((a) => a.last4 === '4321');
    expect(card && card.type === 'card' && !card.statement, JSON.stringify(card));
    const txns = await all('txns');
    expect(txns.filter((t) => t.accountId === card.id).length === 2 && txns.some((t) => t.amount === 900 && t.last4 === '8765'), JSON.stringify(txns.map((t) => [t.amount, t.last4, t.accountId])));
    const formats = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-formats')));
    expect(formats['emailstatements.cards@hdfcbank.example'] === 'NAME4+DDMM' && formats['estatement@icicibank.example'] === 'name4+DDMM' && formats['statements@kotak.example'] === 'CUSTID', JSON.stringify(formats));
    await page.click('.tabbar [data-view="home"]');
    expect(/from statement of .*30 Nov/.test(await page.textContent('[data-testid="position"]')), 'home anchor');
    await page.click('.tabbar [data-view="more"]');
  });

  await step('sender rows show the detected format, prefilled and editable', async () => {
    await page.evaluate(() => document.querySelectorAll('.sender details').forEach((d) => { d.open = true; }));
    const v = await page.inputValue('.sender-form[data-sender="emailstatements.cards@hdfcbank.example"] [name="format"]');
    expect(v === 'NAME4+DDMM', v);
    const t = await page.textContent('.sender[data-sender="emailstatements.cards@hdfcbank.example"]');
    expect(/First 4 letters of your name, CAPITALS \+ Birth day and month/.test(t), t);
  });

  await step('"Password needed": typed inline once, with "remember for this bank"', async () => {
    const form = page.locator('[data-testid="gmail-stmts"] .stmt-item', { hasText: 'Yes Bank' }).locator('form.stmt-unlock');
    await form.locator('[name="pw"]').fill('wrong-one');
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(() => /didn.t open/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
    const form2 = page.locator('[data-testid="gmail-stmts"] .stmt-item', { hasText: 'Yes Bank' }).locator('form.stmt-unlock');
    await form2.locator('[name="pw"]').fill('ZZ-Secret-77');
    await form2.locator('[name="remember"]').check();
    await form2.locator('button[type="submit"]').click();
    await page.waitForFunction(() => /Statement read/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
    expect(/^ok/.test(await statusOf('Yes Bank')), await statusOf('Yes Bank'));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-passwords') || '{}'));
    expect(saved['estatements@yesbank.example'] === 'ZZ-Secret-77', JSON.stringify(Object.keys(saved)));
    await page.evaluate(() => document.querySelectorAll('.sender details').forEach((d) => { d.open = true; }));
    expect(await page.isVisible('[data-action="forget-pw"][data-sender="estatements@yesbank.example"]'), 'no forget button');
  });

  await step('a hand-set format in Statement passwords reads the latest statement', async () => {
    await page.evaluate(() => document.querySelectorAll('.sender details').forEach((d) => { d.open = true; }));
    const f = page.locator('.sender-form[data-sender="statements@aubank.example"]');
    await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    await f.locator('[name="format"]').fill('NAME4+YYYY');
    await f.locator('button[type="submit"]').click();
    await page.waitForFunction(() => /Statement read/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
    expect(/^ok/.test(await statusOf('AU')), await statusOf('AU'));
    const formats = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-formats')));
    expect(formats['statements@aubank.example'] === 'NAME4+YYYY', JSON.stringify(formats));
    const pw = await page.evaluate(() => JSON.parse(localStorage.getItem('pf-stmt-passwords') || '{}'));
    expect(!pw['statements@aubank.example'], 'password kept without asking');
  });

  await step('a second check doesn’t download statements already read', async () => {
    const before = downloads.length;
    await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    await page.click('[data-action="gmail-sync"]');
    await page.waitForFunction(() => /Read \d+ e-mails/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
    expect(downloads.length - before === 1, `downloaded again: ${downloads.slice(before)}`); // only the broken one
  });

  await step('details and passwords never leave the page, never logged, not in the backup', async () => {
    expect(!leaks.length, leaks.join(' | '));
    const logged = consoleText.filter((t) => SECRETS.some((s) => t.includes(s)));
    expect(!logged.length, logged.join(' | '));
    const dump = await page.evaluate(async () => JSON.stringify(await (await import('./js/db.js')).dumpAll()));
    const inDump = SECRETS.filter((s) => dump.includes(s));
    expect(!inDump.length, inDump.join(','));
  });

  if (process.argv.includes('--shots')) {
    await page.locator('[data-testid="stmt-passwords"]').screenshot({ path: join(ART, 'stmt-passwords.png') });
    await page.click('.tabbar [data-view="home"]');
    await page.locator('[data-testid="position"]').screenshot({ path: join(ART, 'balance-now.png') });
  }
  await step('no page errors', async () => { expect(!errors.length, errors.join(' | ')); });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} gmail statement step(s) failed` : 'all gmail statement steps passed');
process.exit(failed ? 1 : 0);
