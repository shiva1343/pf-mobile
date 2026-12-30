// Headless Chrome: "Balance now" built from a statement + later SMS / Gmail, with duplicates
// folded, an SMS balance newer than the statement, two accounts at one bank, and the one-time
// clean-up of old duplicate data. All data made up. Usage: node tests/balance-ui.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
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

const ROWS = [
  ['HDFC BANK Ltd.'], ['Account No : 50100099991111'], [],
  ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  ['01/12/24', 'UPI-TEST CAFE-testcafe@okaxis-UTIB0000001-434900000101-UPI', '0000434900000101', '01/12/24', '250.00', '', '9,750.00'],
  ['02/12/24', 'NEFT CR-ABCD0000001-ACME PAYROLL-SALARY DEC', 'ABCDN24000000001', '02/12/24', '', '50,000.00', '59,750.00'],
  ['05/12/24', 'UPI-CHAI STALL-chai@ybl-YESB0000001-434900000102-UPI', '0000434900000102', '05/12/24', '40.00', '', '59,710.00'],
  [], ['STATEMENT SUMMARY :-'], ['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'],
  ['10,000.00', '2', '1', '290.00', '50,000.00', '59,710.00'],
];
const csv = (rows) => rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
const b64u = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, ' ').slice(0, 700)}`); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };
const num = (s) => Number(String(s).replace(/[^\d.-]/g, ''));

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const MAILS = {
    g1: { subject: 'You have done a UPI txn', body: 'Dear Customer, Rs.500.00 has been debited from account **1111 to VPA fakeshop@okaxis FAKE SHOP on 07-12-24. Your UPI transaction reference number is 434900000301. HDFC Bank' },
  };
  await ctx.route('https://gmail.googleapis.com/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith('/messages')) return route.fulfill({ json: { messages: Object.keys(MAILS).map((id) => ({ id })) } });
    const id = u.pathname.split('/').pop();
    const m = MAILS[id];
    if (!m) return route.fulfill({ status: 404, json: {} });
    return route.fulfill({ json: { id, internalDate: String(Date.UTC(2024, 11, 7, 6)), payload: { headers: [{ name: 'Subject', value: m.subject }, { name: 'From', value: 'HDFC Bank InstaAlerts <alerts@hdfcbank.example>' }], mimeType: 'text/plain', body: { data: b64u(m.body) } } } });
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const all = (store) => page.evaluate((s) => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => res(q.result); };
  }), store);
  const sms = async (text) => { await page.goto(`${base}#sms=${encodeURIComponent(text)}`); await page.waitForFunction(() => !location.hash); await page.waitForTimeout(100); };
  const position = () => page.textContent('[data-testid="position"]');
  const how = (id) => page.textContent(`[data-testid="bl-how"][data-acct="${id}"] summary`);

  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');

  await step('statement import saves the closing balance; Home says "from statement of …"', async () => {
    await page.click('.tabbar [data-view="more"]');
    await page.locator('[data-testid="stmt-file"]').first().setInputFiles({ name: 'Acct_Statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv(ROWS)) });
    await page.waitForSelector('[data-testid="stmt-preview"]');
    await page.click('#stmt-import-form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#sheet').open);
    const a = (await all('accounts')).find((x) => x.last4 === '1111');
    expect(a && a.statement && a.statement.closing === 59710 && a.statement.to === '2024-12-05', JSON.stringify(a));
    const p = await position();
    expect(/59,710/.test(p) && /from statement of .*5 Dec.*\+ 0 later transactions/.test(p), p);
  });

  await step('a later SMS counts on top of the statement; its Gmail copy is folded, not added', async () => {
    await sms('Rs.500.00 debited from HDFC Bank A/c XX1111 on 07-12-24 to VPA fakeshop@okaxis. UPI Ref 434900000301.');
    await page.click('.tabbar [data-view="more"]');
    await page.evaluate(async () => { const m = await import('./js/gmail.js'); m._testing.setToken('fake'); });
    await page.click('[data-action="gmail-sync"]');
    await page.waitForFunction(() => /Read \d+ e-mails/.test(document.body.textContent), null, { timeout: 30000 });
    const txns = await all('txns');
    const fives = txns.filter((t) => t.amount === 500);
    expect(fives.length === 1, `500 entries: ${fives.length}`);
    expect(fives[0].sources && fives[0].sources.includes('gmail') && fives[0].sources.includes('sms'), JSON.stringify(fives[0]));
    await page.click('.tabbar [data-view="home"]');
    const h = await how('hdfc-bank-1111');
    expect(/59,210/.test(h) && /\+ 1 later transaction\b/.test(h), h);
  });

  await step('tapping the line lists the later transactions', async () => {
    await page.click('[data-testid="bl-how"][data-acct="hdfc-bank-1111"] summary');
    const body = await page.textContent('[data-testid="bl-how"][data-acct="hdfc-bank-1111"]');
    expect(/500/.test(body) && /entry/.test(await page.innerHTML('[data-testid="bl-how"][data-acct="hdfc-bank-1111"]')), body);
  });

  await step('second account at the same bank stays separate', async () => {
    await sms('Rs.5,000.00 credited to HDFC Bank A/c XX2222 on 08-12-24 by NEFT from ACME. Avl bal Rs.20,000.00');
    await sms('Rs.1,000.00 debited from HDFC Bank A/c XX2222 on 10-12-24 to VPA rentco@okaxis. UPI Ref 434900000401.');
    const accts = (await all('accounts')).filter((a) => a.bank === 'HDFC Bank');
    expect(accts.length === 2, JSON.stringify(accts.map((a) => a.id)));
    const h = await how('hdfc-bank-2222');
    expect(/19,000/.test(h) && /from SMS balance on .*8 Dec/.test(h) && /\+ 1 later/.test(h), h);
  });

  await step('an SMS "Avl bal" newer than the statement becomes the starting point', async () => {
    await sms('Rs.210.00 debited from HDFC Bank A/c XX1111 on 09-12-24 to VPA fakegrocer@okaxis. UPI Ref 434900000302. Avl bal Rs.59,000.00');
    const h = await how('hdfc-bank-1111');
    expect(/59,000/.test(h) && /from SMS balance on .*9 Dec/.test(h) && /\+ 0 later/.test(h), h);
    const p = await position();
    expect(/78,000/.test(p) && /Across 2 bank accounts/.test(p), p);
  });

  await step('one-time clean-up joins split accounts and folds old duplicates', async () => {
    // Old (v1) data: statement on an account with no bank, alerts on the HDFC account, and the
    // same payment saved twice (Gmail + SMS) with different text.
    await page.evaluate(async () => {
      const db = await import('./js/db.js');
      for (const s of db.STORES) await db.clear(s);
      await db.putMany('accounts', [
        { id: 'acct-3333', bank: '', last4: '3333', type: 'bank', name: 'Account ••3333', balance: 8000, balanceDate: '2024-11-30', statement: { from: '2024-11-01', to: '2024-11-30', opening: 5000, closing: 8000 } },
        { id: 'sbi-3333', bank: 'SBI', last4: '3333', type: 'bank', name: 'SBI ••3333', balance: null, balanceDate: null },
      ]);
      const t = (o) => ({ type: 'debit', merchant: '', note: '', channel: '', category: 'other', balance: null, createdAt: 1, ...o });
      await db.putMany('txns', [
        t({ id: 's1', date: '2024-11-30', amount: 100, source: 'statement', accountId: 'acct-3333', last4: '3333', raw: 'UPI-X-434900000901', ref: '434900000901', balance: 8000, sourceId: 'stmt:3333:a', createdAt: 5 }),
        t({ id: 'old-sms', date: '2024-11-30', amount: 100, source: 'shortcut', accountId: 'sbi-3333', last4: '3333', bank: 'SBI', raw: 'old sms in statement', createdAt: 2 }),
        t({ id: 'g', date: '2024-12-02', amount: 700, source: 'gmail', accountId: 'sbi-3333', last4: '3333', bank: 'SBI', raw: 'INR 700 debited a/c XX3333 ref 434900000902', ref: '434900000902', sourceId: 'gm', createdAt: 10 }),
        t({ id: 'm', date: '2024-12-02', amount: 700, source: 'shortcut', accountId: 'sbi-3333', last4: '3333', bank: 'SBI', raw: 'Rs 700 spent from SBI a/c 3333', createdAt: 11 }),
        t({ id: 'c', date: '2024-12-03', type: 'credit', amount: 1000, source: 'shortcut', accountId: 'sbi-3333', last4: '3333', bank: 'SBI', raw: 'credit', createdAt: 12 }),
      ]);
      await db.setMeta('dataVersion', 1);
    });
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    const accts = await all('accounts');
    const txns = await all('txns');
    expect(accts.length === 1 && accts[0].id === 'sbi-3333' && accts[0].statement.closing === 8000, JSON.stringify(accts));
    expect(txns.length === 3 && txns.every((x) => x.accountId === 'sbi-3333'), JSON.stringify(txns.map((x) => [x.id, x.accountId])));
    const h = await how('sbi-3333');
    // 8000 − 700 + 1000; the 30 Nov SMS was already inside the statement
    expect(/8,300/.test(h) && /\+ 2 later/.test(h), h);
    const again = await page.evaluate(async () => (await import('./js/db.js')).getMeta('dataVersion'));
    expect(again === 2, `dataVersion ${again}`);
  });

  await step('no page errors', async () => { expect(!errors.length, errors.join(' | ')); });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} balance step(s) failed` : 'all balance steps passed');
process.exit(failed ? 1 : 0);
