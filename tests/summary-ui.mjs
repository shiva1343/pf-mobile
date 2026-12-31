// Headless Chrome: Home summary with made-up data (cards, regular, daily, this + next month).
// Usage: node tests/summary-ui.mjs [--shots]   (screenshots go to tests/artifacts/)
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const shots = process.argv.includes('--shots');

// Made-up data around today's month.
const pad = (x) => String(x).padStart(2, '0');
const now = new Date();
const month = (k) => { const d = new Date(now.getFullYear(), now.getMonth() + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const day = Math.min(now.getDate(), 28);
let id = 0;
const tx = (date, type, amount, merchant, category, extra = {}) => ({
  id: `x${id++}`, date, type, amount, merchant, category, raw: '', accountId: 'hdfc-bank-1111', last4: '1111', bank: 'HDFC Bank', source: 'manual', createdAt: id, ...extra,
});
const card = { accountId: 'icici-bank-2222', last4: '2222', channel: 'card', bank: 'ICICI Bank' };
const txns = [];
for (const k of [-3, -2, -1, 0]) {
  const m = month(k);
  txns.push(tx(`${m}-01`, 'credit', 80000, 'Acme Payroll', 'income'));
  txns.push(tx(`${m}-02`, 'debit', 15000, 'Home Loan EMI', 'rent'));
  if (k < 0) txns.push(tx(`${m}-${pad(Math.min(day + 1, 28))}`, 'debit', 5000, 'Groww', 'investments'));
  txns.push(tx(`${m}-01`, 'debit', 649, 'Netflix', 'subscriptions', card));
  txns.push(tx(`${m}-01`, 'debit', 900, 'Swiggy', 'food'));
  txns.push(tx(`${m}-01`, 'debit', 1100, 'Petrol Pump', 'transport'));
  txns.push(tx(`${m}-01`, 'debit', 430, 'Fresh Grocer', 'groceries'));
}
const stDate = `${month(-1)}-20`;
txns.push(tx(`${month(-1)}-26`, 'debit', 2000, 'Fake Mart', 'shopping', card));
txns.push(tx(`${month(0)}-01`, 'debit', 1500, 'Fake Cinemas', 'entertainment', card));
const accounts = [
  { id: 'hdfc-bank-1111', bank: 'HDFC Bank', last4: '1111', name: 'HDFC Bank ••1111', type: 'bank', balance: 42000, balanceDate: `${month(0)}-01` },
  { id: 'icici-bank-2222', bank: 'ICICI Bank', last4: '2222', name: 'ICICI Bank ••2222', type: 'card', balance: null, balanceDate: null },
];
const bills = [
  { id: 'card-icici-bank-2222', name: 'ICICI Bank ••2222 bill', amount: 9000, minDue: 450, dueDate: `${month(1)}-08`, statementDate: stDate, fromStatement: true, paid: false, repeat: 'once', category: 'transfer' },
  { id: 'b-rd', name: 'Post office RD', amount: 2000, dueDate: `${month(-6)}-15`, repeat: 'monthly', category: 'investments', paid: false },
];

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, ' ').slice(0, 500)}`); }
}
const expect = (c, m) => { if (!c) throw new Error(m); };

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  await page.evaluate(async ({ txns, accounts, bills }) => {
    await new Promise((res, rej) => {
      const r = indexedDB.open('pf-mobile');
      r.onsuccess = () => {
        const t = r.result.transaction(['txns', 'accounts', 'bills'], 'readwrite');
        txns.forEach((x) => t.objectStore('txns').put(x));
        accounts.forEach((x) => t.objectStore('accounts').put(x));
        bills.forEach((x) => t.objectStore('bills').put(x));
        t.oncomplete = res; t.onerror = rej;
      };
    });
  }, { txns, accounts, bills });
  await page.reload(); await page.waitForSelector('html[data-ready="1"]');

  await step('first thing: balance now, still to pay (overdue marked), left after', async () => {
    // auto-debits (EMI, RD, SIP) lead when there are any, then where you stand
    const order = await page.$eval('#view', (v) => { const a = v.querySelector('.monthbar').nextElementSibling; return [a.dataset.testid, a.nextElementSibling && a.nextElementSibling.dataset.testid]; });
    expect(order[0] === 'autodebits' && order[1] === 'position', `first blocks: ${order}`);
    const top = await page.textContent('[data-testid="position"]');
    expect(/Balance now/.test(top) && /₹42,000/.test(top), top);
    const d = await page.textContent('[data-testid="dues"]');
    expect(/Still to pay/.test(d) && /Groww/.test(d) && /Post office RD/.test(d) && /Left after these are paid/.test(d), d);
    expect(/overdue/.test(d), `no overdue mark: ${d}`);
    const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() === now.getDate();
    if (!lastDayOfMonth) expect(/After usual daily spending/.test(d), d); // no daily spending left to come on the last day
  });

  await step('ledger shows this month and next month, with money in and a Left total', async () => {
    const t = await page.textContent('[data-testid="month-ledger"]');
    expect(/Money in/.test(t) && /Regular payments/.test(t) && /Daily spend/.test(t) && /Card bills/.test(t) && /Left/.test(t), t);
    expect(/projected/.test(t) && /₹80,000/.test(t), t);
  });

  await step('folds are collapsed by default, with totals on the header', async () => {
    for (const f of ['fold-cards', 'fold-regular', 'fold-daily']) {
      const open = await page.$eval(`[data-testid="${f}"]`, (d) => d.open);
      expect(!open, `${f} open`);
    }
    const cardsHead = await page.textContent('[data-testid="fold-cards"] > summary');
    expect(/unbilled/.test(cardsHead) && /₹4,149/.test(cardsHead), cardsHead); // 2000 + 649 + 1500 since the statement
  });

  await step('cards: unbilled and last statement with minimum, due date and status', async () => {
    await page.click('[data-testid="fold-cards"] > summary');
    await page.click('[data-testid="fold-cards"] .fold-sub > summary');
    const t = await page.textContent('[data-testid="fold-cards"]');
    expect(/Last statement/.test(t) && /₹9,000/.test(t) && /Minimum due/.test(t) && /₹450/.test(t) && /Due in/.test(t), t);
    expect(/Mark statement paid/.test(t), 'no mark paid');
  });

  await step('regular: EMI paid, SIP and RD due; everyday spends not regular', async () => {
    await page.click('[data-testid="fold-regular"] > summary');
    const t = await page.textContent('[data-testid="fold-regular"]');
    expect(/Home Loan EMI/.test(t) && /Groww/.test(t) && /Post office RD/.test(t) && /Netflix/.test(t), t);
    expect(!/Swiggy|Petrol/.test(t), t);
    const head = await page.textContent('[data-testid="fold-regular"] > summary');
    expect(/paid/.test(head) && /due/.test(head), head);
  });

  await step('daily: by category, each opens to its entries', async () => {
    await page.click('[data-testid="fold-daily"] > summary');
    const cats = await page.$$eval('[data-testid="fold-daily"] .fold-sub > summary .fold-name', (els) => els.map((e) => e.textContent));
    expect(cats.includes('Transport & fuel') && cats.includes('Food & dining'), cats.join(','));
    await page.click('[data-testid="fold-daily"] .fold-sub > summary');
    expect(await page.isVisible('[data-testid="fold-daily"] .fold-sub[open] .entry'), 'no entries');
  });

  await step('marking the statement paid updates the card', async () => {
    await page.click('[data-testid="fold-cards"] [data-action="bill-paid"]');
    await page.waitForFunction(() => !/Mark statement paid/.test(document.querySelector('#view').textContent));
  });

  if (shots) {
    await mkdir(join(ROOT, 'tests/artifacts'), { recursive: true });
    await page.reload(); await page.waitForSelector('html[data-ready="1"]');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(ROOT, 'tests/artifacts/summary-closed.png'), fullPage: false });
    await page.click('[data-testid="fold-cards"] > summary');
    await page.click('[data-testid="fold-cards"] .fold-sub > summary');
    await page.click('[data-testid="fold-regular"] > summary');
    await page.locator('[data-testid="fold-cards"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(ROOT, 'tests/artifacts/summary-open.png'), fullPage: false });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: join(ROOT, 'tests/artifacts/summary-dark.png'), fullPage: false });
  }

  await step('no page errors', async () => { expect(!errors.length, errors.join(' | ')); });
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} summary step(s) failed` : '\nall summary steps passed');
process.exit(failed ? 1 : 0);
