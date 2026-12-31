// Headless Chrome: "Next auto-debits" and "Keep in the account" on Home, with made-up data and a
// fixed clock (2 Mar 2025). Toggling an item, choosing its account, payday override, a bill's
// auto-debit box, and nothing sent off the page. Usage: node tests/autodebit-ui.mjs [--shots]
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  if (path === '/config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end('window.PF_CONFIG = {};'); }
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const SHOTS = process.argv.includes('--shots');

let n = 0;
const SAV = 'demo-bank-1111';
const SAL = 'other-bank-3333';
const tx = (date, type, amount, merchant, category, extra = {}) => ({ id: `t${n++}`, date, type, amount, merchant, category, raw: '', accountId: SAV, last4: '1111', source: 'sms', createdAt: Date.parse(date), ...extra });
const txns = [];
for (const m of ['2025-01', '2025-02']) {
  txns.push(tx(`${m}-25`, 'credit', 60000, 'Example Corp', 'income', { raw: 'Salary credited by Example Corp' }));
  txns.push(tx(`${m}-04`, 'debit', 12000, 'Car Loan', 'bills', { raw: 'NACH DR car loan EMI' }));
  txns.push(tx(`${m}-07`, 'debit', 3000, 'Demo MF', 'investments', { raw: 'SIP purchase', accountId: SAL, last4: '3333' }));
  txns.push(tx(`${m}-16`, 'debit', 499, 'Music App', 'subscriptions', { raw: 'monthly plan' }));
  txns.push(tx(`${m}-15`, 'debit', 900, 'Gym Club', 'health'));
}
txns.push(tx('2025-03-02', 'debit', 100, 'Tea Stall', 'food', { balance: 10000 }));
const accounts = [
  { id: SAV, bank: 'Demo Bank', last4: '1111', name: 'Demo Bank ••1111', type: 'bank' },
  { id: SAL, bank: 'Other Bank', last4: '3333', name: 'Other Bank ••3333', type: 'bank' },
];
const bills = [{ id: 'b1', name: 'Term insurance premium', amount: 2500, dueDate: '2025-03-10', repeat: 'monthly', category: 'bills', paid: false }];

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, ' ').slice(0, 600)}`); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const offsite = [];
  ctx.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) offsite.push(r.url()); });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date('2025-03-02T10:00:00'));
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  await page.evaluate(async ({ txns, accounts, bills }) => {
    await new Promise((res, rej) => {
      const r = indexedDB.open('pf-mobile');
      r.onsuccess = () => {
        const t = r.result.transaction(['txns', 'accounts', 'bills', 'meta'], 'readwrite');
        txns.forEach((x) => t.objectStore('txns').put(x));
        accounts.forEach((x) => t.objectStore('accounts').put(x));
        bills.forEach((x) => t.objectStore('bills').put(x));
        t.oncomplete = res; t.onerror = rej;
      };
    });
  }, { txns, accounts, bills });
  await page.reload(); await page.waitForSelector('html[data-ready="1"]');
  const block = () => page.innerText('[data-testid="autodebits"]');
  const rows = () => page.$$eval('[data-testid="autodebits"] > .ad-list .ad-row', (els) => els.map((e) => ({ t: e.innerText.replace(/\s+/g, ' ').trim(), soon: e.classList.contains('soon') })));

  await step('Home starts with the next auto-debits: date, amount, account; due within 5 days marked', async () => {
    const first = await page.$eval('#view', (v) => v.querySelector('.monthbar').nextElementSibling.dataset.testid);
    expect(first === 'autodebits', `first block: ${first}`);
    const r = await rows();
    expect(r.length >= 3, JSON.stringify(r));
    expect(/^4 Mar Car Loan from Demo Bank ••1111 −₹12,000 in 2 days$/.test(r[0].t) && r[0].soon, JSON.stringify(r[0]));
    expect(/Demo MF from Other Bank ••3333 −₹3,000 in 5 days/.test(r[1].t) && r[1].soon, JSON.stringify(r[1]));
    expect(/Term insurance premium account not set −₹2,500 in 8 days/.test(r[2].t) && !r[2].soon, JSON.stringify(r[2]));
    const t = await block();
    expect(!/Gym|Music App/.test(t), 'non-auto items shown: ' + t);
  });

  await step('Keep balance: short account says how much and before when; unknown balance and missing account said plainly', async () => {
    const k = (await page.innerText('[data-testid="keep-balance"]')).replace(/\s+/g, ' ');
    expect(/until your next income on \w{3}, 25 Mar/.test(k), k);
    const short = (await page.innerText('[data-testid="kb-short"]')).replace(/\s+/g, ' ');
    expect(/Add ₹2,000 to Demo Bank ••1111 before \w{3}, 4 Mar/.test(short) && /₹12,000 goes out/.test(short) && /₹10,000/.test(short), short);
    expect(/Other Bank ••3333: balance not known/.test(k), k);
    expect(/₹2,500 has no account set/.test(k), k);
    expect(/Payday worked out as the 25th/.test(k), k);
  });

  if (SHOTS) { await mkdir(join(ROOT, 'tests/artifacts'), { recursive: true }); await page.screenshot({ path: join(ROOT, 'tests/artifacts/autodebits.png'), fullPage: false }); }

  await step('choose the account for an item: the shortfall includes it', async () => {
    await page.click('[data-action="auto-edit"][data-key="bill:b1"]');
    await page.waitForSelector('#auto-form');
    expect(await page.isChecked('#auto-form [name="auto"]'), 'detected as auto-debit');
    await page.selectOption('#auto-form [name="accountId"]', SAV);
    await page.click('#auto-form button[type="submit"]');
    await page.waitForFunction(() => /Add ₹4,500 to Demo Bank/.test(document.querySelector('[data-testid="kb-short"]').textContent));
    expect(!/has no account set/.test(await page.textContent('[data-testid="keep-balance"]')), 'still says no account');
  });

  await step('switch an item off and another on (from Regular payments)', async () => {
    await page.click('[data-action="auto-edit"][data-key="auto:car loan"]');
    await page.waitForSelector('#auto-form');
    await page.uncheck('#auto-form [name="auto"]');
    await page.click('#auto-form button[type="submit"]');
    await page.waitForFunction(() => !/Car Loan/.test(document.querySelector('[data-testid="autodebits"]').textContent));
    await page.click('[data-testid="fold-regular"] > summary');
    await page.click('[data-testid="fold-regular"] [data-key="auto:music app"]');
    await page.waitForSelector('#auto-form');
    expect(!(await page.isChecked('#auto-form [name="auto"]')), 'music app not auto by default');
    await page.check('#auto-form [name="auto"]');
    await page.click('#auto-form button[type="submit"]');
    await page.waitForFunction(() => /Music App/.test(document.querySelector('[data-testid="autodebits"]').textContent));
    const pressed = await page.getAttribute('[data-testid="fold-regular"] [data-key="auto:music app"]', 'aria-pressed');
    expect(pressed === 'true', 'chip shows auto-debit');
    // kept after a reload
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    const t = await block();
    expect(/Music App/.test(t) && !/Car Loan/.test(t), t);
  });

  await step('payday override moves the window', async () => {
    await page.click('[data-action="income-edit"]');
    await page.waitForSelector('#income-form');
    const im = await page.getAttribute('#income-form [name="day"]', 'inputmode');
    expect(im === 'numeric', im);
    await page.fill('#income-form [name="day"]', '6');
    await page.click('#income-form button[type="submit"]');
    await page.waitForFunction(() => /until your next income on \w{3}, 6 Mar/.test(document.querySelector('[data-testid="keep-balance"]').textContent));
    const k = (await page.innerText('[data-testid="keep-balance"]')).replace(/\s+/g, ' ');
    expect(/Payday: the 6th/.test(k) && !/Add ₹/.test(k), k); // only ₹0 due on Demo Bank before the 6th now
    await page.click('[data-action="income-edit"]');
    await page.fill('#income-form [name="day"]', '');
    await page.click('#income-form button[type="submit"]');
    await page.waitForFunction(() => /worked out as the 25th/.test(document.querySelector('[data-testid="keep-balance"]').textContent));
  });

  await step('a new bill named like an EMI ticks "auto-debit" by itself; saved with its account', async () => {
    await page.click('.tabbar [data-view="plan"]');
    await page.click('[data-action="bill-new"]');
    await page.waitForSelector('#bill-form');
    await page.fill('#bill-form [name="name"]', 'Home loan EMI');
    expect(await page.isChecked('#bill-form [name="autoDebit"]'), 'not ticked');
    await page.fill('#bill-form [name="amount"]', '7000');
    await page.fill('#bill-form [name="dueDate"]', '2025-03-05');
    await page.selectOption('#bill-form [name="accountId"]', SAV);
    await page.click('#bill-form button[type="submit"]');
    await page.click('.tabbar [data-view="home"]');
    const r = await rows();
    expect(r.some((x) => /Home loan EMI from Demo Bank ••1111 −₹7,000 in 3 days/.test(x.t) && x.soon), JSON.stringify(r));
    await page.click('.tabbar [data-view="plan"]');
    await page.click('[data-action="bill-new"]');
    await page.fill('#bill-form [name="name"]', 'House rent');
    expect(!(await page.isChecked('#bill-form [name="autoDebit"]')), 'rent ticked');
    await page.click('.sheet-close button');
  });

  await step('dark mode keeps the block readable; nothing off the page; no errors', async () => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    if (SHOTS) await page.screenshot({ path: join(ROOT, 'tests/artifacts/autodebits-dark.png') });
    expect(!offsite.length, offsite.join(' '));
    expect(!errors.length, errors.join(' | '));
  });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} auto-debit step(s) failed` : 'all auto-debit steps passed');
process.exit(failed ? 1 : 0);
