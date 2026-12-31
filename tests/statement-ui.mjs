// Headless Chrome: import made-up bank statements (CSV, XLSX, a password-protected text PDF,
// and an unknown layout that needs column mapping) through the real UI.
// Usage: node tests/statement-ui.mjs   (needs python3 with pypdf to lock the test PDF)
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ART = join(ROOT, 'tests/artifacts');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const ctxX = { Uint8Array, ArrayBuffer, DataView, Date, Math, console };
vm.createContext(ctxX);
vm.runInContext(readFileSync(join(ROOT, 'vendor/xlsx.full.min.js'), 'utf8'), ctxX);
const XLSX = ctxX.XLSX;

const HDFC_ROWS = [
  ['HDFC BANK Ltd.'], ['Account No : 50100099991111'], [],
  ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  ['01/12/24', 'UPI-TEST CAFE-testcafe@okaxis-UTIB0000001-434900000101-UPI', '0000434900000101', '01/12/24', '250.00', '', '9,750.00'],
  ['02/12/24', 'NEFT CR-ABCD0000001-ACME PAYROLL-SALARY DEC', 'ABCDN24000000001', '02/12/24', '', '50,000.00', '59,750.00'],
  ['05/12/24', 'UPI-CHAI STALL-chai@ybl-YESB0000001-434900000102-UPI', '0000434900000102', '05/12/24', '20.00', '', '59,730.00'],
  ['05/12/24', 'UPI-CHAI STALL-chai@ybl-YESB0000001-434900000103-UPI', '0000434900000103', '05/12/24', '20.00', '', '59,710.00'],
  [], ['STATEMENT SUMMARY :-'], ['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'],
  ['10,000.00', '3', '1', '290.00', '50,000.00', '59,710.00'],
];
const csv = (rows) => rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, ' ').slice(0, 600)}`); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
try {
  await mkdir(ART, { recursive: true });
  // A text PDF of an ICICI-like statement, printed by Chrome, then locked with pypdf.
  const pdfPage = await browser.newPage();
  await pdfPage.setContent(`<html><body style="font:11px Arial">
    <p>ICICI Bank</p><p>Account Number : XXXXXXXX2222</p>
    <table style="border-collapse:collapse;width:100%"><style>td,th{vertical-align:top}</style><tr>
    <th>S No.</th><th>Transaction Date</th><th>Transaction Remarks</th><th>Withdrawal Amount (INR )</th><th>Deposit Amount (INR )</th><th>Balance (INR )</th></tr>
    <tr><td>1</td><td>07/12/2024</td><td>MMT/IMPS/434900000201/Refund/FAKESHOP</td><td></td><td style="text-align:right">1,000.00</td><td style="text-align:right">6,000.00</td></tr>
    <tr><td>2</td><td>08/12/2024</td><td>BIL/ONL/000000000001/ELECTRICITY BOARD/</td><td style="text-align:right">1,000.00</td><td></td><td style="text-align:right">5,000.00</td></tr>
    <tr><td>3</td><td>10/12/2024</td><td>UPI/434900000203/Groceries/fakegrocer@icici</td><td style="text-align:right">600.00</td><td></td><td style="text-align:right">4,400.00</td></tr>
    </table></body></html>`);
  const plainPdf = join(ART, 'stmt-plain.pdf'); const lockedPdf = join(ART, 'stmt-locked.pdf');
  await writeFile(plainPdf, await pdfPage.pdf({ format: 'A4' }));
  await pdfPage.close();
  execFileSync('python3', ['-c', `import sys
from pypdf import PdfReader, PdfWriter
r = PdfReader(sys.argv[1]); w = PdfWriter()
for p in r.pages: w.add_page(p)
w.encrypt("TEST1234", algorithm="RC4-128"); w.write(sys.argv[2])`, plainPdf, lockedPdf], { cwd: tmpdir() });

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const offsite = [];
  const GIS = 'https://accounts.google.com/gsi/client'; // sign-in script, allowed on More; kept offline here
  await ctx.route(GIS, (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  ctx.on('request', (r) => { if (!r.url().startsWith(base) && r.url() !== GIS) offsite.push(r.url()); });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [console] ${m.text().slice(0, 300)}`); });
  const count = () => page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const q = r.result.transaction('txns').objectStore('txns').getAll(); q.onsuccess = () => res(q.result); };
  }));
  const pick = async (name, mime, buffer) => {
    await page.locator('[data-testid="stmt-file"]').first().setInputFiles({ name, mimeType: mime, buffer });
  };

  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');

  await step('first run shows "Get your last month" with Gmail and statement steps', async () => {
    const t = await page.textContent('[data-testid="get-started"]');
    expect(/Get your last month/.test(t) && /Connect Gmail/.test(t) && /Import statement/.test(t), t);
  });

  await step('an SMS already recorded is skipped when the statement comes in', async () => {
    const sms = 'Rs.250.00 debited from HDFC Bank A/c XX1111 on 01-12-24 to VPA testcafe@okaxis. UPI Ref 434900000101.';
    await page.goto(`${base}#sms=${encodeURIComponent(sms)}`); await page.waitForFunction(() => !location.hash);
    expect((await count()).length === 1, 'sms not added');
    await page.click('.tabbar [data-view="more"]');
    await pick('Acct_Statement.csv', 'text/csv', Buffer.from(csv(HDFC_ROWS)));
    await page.waitForSelector('[data-testid="stmt-preview"]');
    const c = await page.textContent('[data-testid="stmt-counts"]');
    expect(/^3 new/.test(c) && /1 already/.test(c), c);
    const sheetText = await page.textContent('#sheet-body');
    expect(/Opening balance/.test(sheetText) && /10,000/.test(sheetText) && /59,710/.test(sheetText), sheetText);
    await page.click('#stmt-import-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#sheet').open);
    const all = await count();
    expect(all.length === 4, `expected 4 txns, got ${all.length}`);
    expect(all.filter((t) => t.amount === 20).length === 2, 'both teas kept');
    const acct = await page.evaluate(() => new Promise((res) => {
      const r = indexedDB.open('pf-mobile');
      r.onsuccess = () => { const q = r.result.transaction('accounts').objectStore('accounts').getAll(); q.onsuccess = () => res(q.result); };
    }));
    const a = acct.find((x) => x.last4 === '1111');
    expect(a && a.balance === 59710 && a.statement.opening === 10000, JSON.stringify(acct));
  });

  await step('the same statement again adds nothing', async () => {
    await page.click('.tabbar [data-view="more"]');
    await pick('Acct_Statement.csv', 'text/csv', Buffer.from(csv(HDFC_ROWS)));
    await page.waitForSelector('[data-testid="stmt-preview"]');
    const c = await page.textContent('[data-testid="stmt-counts"]');
    expect(/^0 new/.test(c), c);
    await page.click('#stmt-import-form [data-action="close-sheet"], #sheet .sheet-close button').catch(() => {});
    await page.evaluate(() => document.querySelector('#sheet').open && document.querySelector('#sheet').close());
  });

  await step('a later SMS for a statement row is recognised as already recorded', async () => {
    const sms = 'Sent Rs.20.00 From HDFC Bank A/C *1111 To CHAI STALL On 05/12/24 Ref 434900000102';
    await page.goto(`${base}#sms=${encodeURIComponent(sms)}`); await page.waitForFunction(() => !location.hash);
    expect((await count()).length === 4, 'duplicate added');
  });

  await step('XLSX statement imports', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Kotak Mahindra Bank'], ['Account No. 1234565555'],
      ['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'],
      ['1', '01-Dec-2024', '01-Dec-2024', 'UPI/FAKE DINER/434900000501/UPI', 'UPI-434900000501', '350.00', 'DR', '7,650.00', 'CR'],
      ['2', '03-Dec-2024', '03-Dec-2024', 'IMPS-434900000502-SOME CLIENT-REF', 'IMPS-434900000502', '2,500.00', 'CR', '10,150.00', 'CR'],
    ]), 'Statement');
    await page.click('.tabbar [data-view="more"]');
    await pick('statement.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
    await page.waitForSelector('[data-testid="stmt-preview"]', { timeout: 15000 });
    expect(/^2 new/.test(await page.textContent('[data-testid="stmt-counts"]')), 'xlsx counts');
    await page.click('#stmt-import-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#sheet').open);
    expect((await count()).length === 6, 'xlsx rows');
  });

  await step('locked PDF asks for the password, rejects a wrong one, then imports', async () => {
    await page.click('.tabbar [data-view="more"]');
    await pick('statement.pdf', 'application/pdf', readFileSync(lockedPdf));
    await page.waitForSelector('#stmt-pw-form', { timeout: 20000 }).catch(async (e) => { throw new Error(`${e.message.slice(0, 80)} | sheet: ${await page.textContent('#sheet-body')} | ${await page.evaluate(() => window.__lastErr || '')}`); });
    await page.fill('#stmt-pw', 'wrong');
    await page.click('#stmt-pw-form button[type="submit"]');
    await page.waitForSelector('#stmt-pw-form [role="alert"]', { timeout: 20000 });
    await page.fill('#stmt-pw', 'TEST1234');
    await page.click('#stmt-pw-form button[type="submit"]');
    await page.waitForSelector('[data-testid="stmt-preview"]', { timeout: 20000 });
    const s = await page.textContent('#sheet-body');
    expect(/ICICI Bank ••2222/.test(s) && /^3 new/.test(await page.textContent('[data-testid="stmt-counts"]')), s);
    expect(/5,000/.test(s) && /4,400/.test(s), `opening/closing: ${s}`);
    await page.click('#stmt-import-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#sheet').open);
    const all = await count();
    expect(all.length === 9, `pdf rows: ${all.length}`);
    expect(!JSON.stringify(all).includes('TEST1234'), 'password stored');
    const ls = await page.evaluate(() => JSON.stringify(localStorage));
    expect(!ls.includes('TEST1234'), 'password in localStorage');
  });

  await step('unknown layout: map the columns by hand', async () => {
    const rows = [['My bank'], ['When', 'What', 'Out', 'In', 'Left'], ['11/12/2024', 'Shop one', '100', '', '900'], ['12/12/2024', 'Pay in', '', '50', '950']];
    await page.click('.tabbar [data-view="more"]');
    await pick('other.csv', 'text/csv', Buffer.from(csv(rows)));
    await page.waitForSelector('#stmt-map-form');
    await page.selectOption('#stmt-hdr', '1');
    await page.selectOption('#map-date', '0'); await page.selectOption('#map-narration', '1');
    await page.selectOption('#map-debit', '2'); await page.selectOption('#map-credit', '3'); await page.selectOption('#map-balance', '4');
    await page.click('#stmt-map-form button[type="submit"]');
    await page.waitForSelector('[data-testid="stmt-preview"]');
    await page.fill('#stmt-last4', '7777');
    await page.click('#stmt-import-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#sheet').open);
    const all = await count();
    expect(all.length === 11 && all.filter((t) => t.last4 === '7777').length === 2, `mapped rows: ${all.length}`);
  });

  await step('no off-site requests and no page errors', async () => {
    expect(!offsite.length, offsite.join(' '));
    expect(!errors.length, errors.join(' | '));
  });
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} statement step(s) failed` : '\nall statement steps passed');
process.exit(failed ? 1 : 0);
