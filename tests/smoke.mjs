// Headless smoke test: serves the app locally, opens it at an iPhone viewport in
// system Chrome, and walks the main flows. Usage: npm run smoke
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const SW_VERSION = (await import('node:fs')).readFileSync(new URL('../sw.js', import.meta.url), 'utf8').match(/VERSION = '([^']+)'/)[1];

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.shortcut': 'application/octet-stream', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const ART = join(ROOT, 'tests', 'artifacts');

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--mute-audio'] });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
});
const page = await ctx.newPage();
const errors = [];
const offsite = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/config\.js|favicon/.test(m.text())) errors.push(m.text()); });
// Google's sign-in script is the one allowed off-site load (More screen, when a client ID is set); kept offline here.
const GIS = 'https://accounts.google.com/gsi/client';
await ctx.route(GIS, (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
page.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:') && r.url() !== GIS) offsite.push(r.url()); });

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
await mkdir(ART, { recursive: true });

await step('loads and shows empty state', async () => {
  await page.goto(base);
  await page.waitForSelector('html[data-ready="1"]');
  expect(await page.isVisible('text=Get your last month'), 'empty state missing');
});

await step('service worker registers and caches shell', async () => {
  await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready, null, { timeout: 5000 });
  const keys = await page.evaluate(async () => { await navigator.serviceWorker.ready; return caches.keys(); });
  expect(keys.includes(SW_VERSION), `cache missing: ${keys}`);
});

await step('manifest is valid', async () => {
  const m = await page.evaluate(() => fetch('manifest.webmanifest').then((r) => r.json()));
  expect(m.display === 'browser' && m.icons.length >= 2, 'manifest incomplete');
});

await step('paste SMS adds transactions and de-duplicates', async () => {
  await page.click('.tab-add');
  const sms = 'Sent Rs.450.00 From HDFC Bank A/C *1111 To SWIGGY On 14/12/24 Ref 400000000001\n\nRs.1,299.00 spent on HDFC Bank Card x2222 at AMAZON on 2024-12-12:10:00:00.\n\n123456 is your OTP. Do not share.';
  await page.fill('#paste', sms);
  await page.click('[data-action="paste-add"]');
  await page.waitForFunction(() => /2 added/.test(document.querySelector('#paste-out').textContent));
  const out1 = await page.textContent('#paste-out');
  expect(/1 not recognised/.test(out1), `unexpected: ${out1}`);
  await page.fill('#paste', sms.split('\n\n')[0]);
  await page.click('[data-action="paste-add"]');
  await page.waitForFunction(() => /already recorded/.test(document.querySelector('#paste-out').textContent));
  await page.click('.sheet-close button');
});

await step('#sms= fragment (Shortcut) imports and clears the URL', async () => {
  const text = 'ICICI Bank Acct XX333 debited for Rs 250.00 on 13-Dec-24; ZOMATO credited. UPI:400000000002.';
  await page.goto(`${base}#sms=${encodeURIComponent(text)}`);
  await page.waitForSelector('html[data-ready="1"]');
  await page.waitForFunction(() => !location.hash);
  const n = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const q = r.result.transaction('txns').objectStore('txns').count(); q.onsuccess = () => res(q.result); };
  }));
  expect(n === 3, `expected 3 txns, got ${n}`);
});

await step('#sms= with a raw & and + (lax URL Encode) still imports the whole message', async () => {
  const text = 'Sent Rs.99.00 From HDFC Bank A/C *1234 To M&S+FOODS On 14/12/24 Ref 434900000077';
  const lax = encodeURIComponent(text).replace(/%26/g, '&').replace(/%2B/g, '+');
  await page.goto(`${base}#sms=${lax}`);
  await page.waitForSelector('html[data-ready="1"]');
  await page.waitForFunction(() => !location.hash);
  const n = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const q = r.result.transaction('txns').objectStore('txns').getAll(); q.onsuccess = () => res(q.result.filter((t) => t.amount === 99).map((t) => t.raw || t.note || t.merchant || '')); };
  }));
  expect(n.length === 1, `expected one Rs 99 txn, got ${JSON.stringify(n)}`);
});

await step('sample data renders home summary, budgets and bills', async () => {
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('pf-mobile');
    r.onsuccess = () => { const t = r.result.transaction(['txns', 'accounts'], 'readwrite'); t.objectStore('txns').clear(); t.objectStore('accounts').clear(); t.oncomplete = res; };
  }));
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  await page.click('[data-action="load-samples"]');
  await page.waitForSelector('.balance-line');
  expect(await page.isVisible('[data-testid="position"]'), 'no balance block');
  expect(await page.locator('.budget').count() >= 1, 'no budgets');
  expect(await page.isVisible('[data-testid="fold-regular"]'), 'no regular payments');
  await page.screenshot({ path: join(ART, 'home.png') });
});

await step('entries: search and filter', async () => {
  await page.click('.tabbar [data-view="activity"]');
  await page.waitForSelector('.ledger .entry');
  await page.screenshot({ path: join(ART, 'entries.png') });
  await page.fill('#q', 'swiggy');
  await page.waitForFunction(() => document.querySelectorAll('.entry').length >= 1 && [...document.querySelectorAll('.entry .m')].every((e) => /swiggy/i.test(e.textContent)));
  await page.fill('#q', '');
  await page.click('[data-action="ftype"][data-v="credit"]');
  const types = await page.$$eval('.entry .dr', (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
  expect(types.length === 0, 'debits shown under Received');
  await page.click('[data-action="ftype"][data-v="all"]');
});

await step('edit category with "always" rule', async () => {
  await page.fill('#q', 'chai');
  await page.waitForFunction(() => document.querySelectorAll('.entry').length >= 1 && [...document.querySelectorAll('.entry .m')].every((e) => /chai/i.test(e.textContent)));
  await page.click('.entry');
  await page.selectOption('#sheet select[name="category"]', 'groceries');
  await page.check('#sheet input[name="always"]');
  await page.click('#sheet button[type="submit"]');
  await page.waitForFunction(() => !document.querySelector('#sheet').open);
  await page.waitForTimeout(300);
  const cats = await page.$$eval('.entry .meta', (els) => els.map((e) => e.textContent));
  expect(cats.every((c) => /Groceries/.test(c)), `rule not applied: ${cats}`);
  await page.fill('#q', '');
  await page.waitForFunction(() => document.querySelector('.monthbar .icon-btn'));
});

await step('manual entry', async () => {
  await page.click('.fab');
  await page.click('[data-action="add-tab"][data-v="manual"]');
  await page.fill('#add-manual input[name="amount"]', '120');
  await page.fill('#add-manual input[name="merchant"]', 'Flower market');
  await page.click('#add-manual button[type="submit"]');
  await page.fill('#q', 'flower');
  await page.waitForFunction(() => [...document.querySelectorAll('.entry .m')].some((e) => /Flower market/.test(e.textContent)));
  await page.fill('#q', '');
});

await step('plan: set budget and add bill', async () => {
  await page.click('.tabbar [data-view="plan"]');
  await page.fill('#b-health', '2500');
  await page.dispatchEvent('#b-health', 'change');
  await page.click('[data-action="bill-new"]');
  await page.fill('#bill-form input[name="name"]', 'Broadband');
  await page.fill('#bill-form input[name="amount"]', '799');
  await page.click('#bill-form button[type="submit"]');
  await page.waitForSelector('text=Broadband');
  await page.screenshot({ path: join(ART, 'plan.png'), fullPage: true });
});

await step('more: export JSON + CSV downloads', async () => {
  await page.click('.tabbar [data-view="more"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="export-json"]')]);
  expect(/passbook-backup-.*\.json/.test(dl.suggestedFilename()), 'bad json name');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="export-csv"]')]);
  expect(/\.csv$/.test(dl2.suggestedFilename()), 'bad csv name');
  await page.screenshot({ path: join(ART, 'more.png'), fullPage: true });
});

await step('dark mode renders', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.click('.tabbar [data-view="home"]');
  await page.screenshot({ path: join(ART, 'home-dark.png') });
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg !== 'rgb(230, 238, 231)', 'dark background not applied');
  await page.emulateMedia({ colorScheme: 'light' });
});

await step('more: Shortcut download link and Safari address', async () => {
  await page.click('.tabbar [data-view="more"]');
  const href = await page.getAttribute('[data-testid="get-shortcut"]', 'href');
  const r = await page.evaluate((h) => fetch(h).then(async (x) => ({ ok: x.ok, head: new Uint8Array(await x.arrayBuffer()).slice(0, 4).join(',') })), href);
  expect(r.ok && r.head === '65,69,65,49', `shortcut file not served as a signed AEA archive: ${JSON.stringify(r)}`);
  const addr = await page.textContent('#sc-url');
  expect(addr === base && !addr.includes('#'), `address shown: ${addr}`);
  expect(!(await page.isVisible('[data-testid="standalone-warning"]')), 'standalone warning shown in Safari');
  await page.screenshot({ path: join(ART, 'more.png') });
  await page.click('.tabbar [data-view="home"]');
});

await step('Home Screen web-app mode warns to use Safari', async () => {
  const p2 = await ctx.newPage();
  await p2.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  await p2.goto(base);
  await p2.waitForSelector('html[data-ready="1"]');
  expect(await p2.isVisible('[data-testid="standalone-warning"]'), 'no standalone warning');
  await p2.close();
});

await step('works offline after first load', async () => {
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  expect(await page.isVisible('.balance-line'), 'offline load failed');
  await ctx.setOffline(false);
});

await step('no off-site requests and no page errors', async () => {
  expect(offsite.length === 0, `off-site: ${offsite.join(', ')}`);
  expect(errors.length === 0, `errors: ${errors.join(' | ')}`);
});

await browser.close();
server.close();
console.log(failed ? `\n${failed} step(s) failed` : '\nall smoke steps passed');
process.exit(failed ? 1 : 0);
