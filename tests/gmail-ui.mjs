// Headless Chrome: "Check Gmail" against a fake Gmail API (page.route), 260 made-up e-mails
// with a 429, a 5xx, a hung request and a broken one. Usage: node tests/gmail-ui.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  if (path === '/config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end("window.PF_CONFIG = { googleClientId: '1-test.apps.googleusercontent.com' };"); }
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const N = 260;
const ids = Array.from({ length: N }, (_, i) => `m${String(i).padStart(4, '0')}`);
const b64u = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const tries = new Map();

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
let ok = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('https://gmail.googleapis.com/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.endsWith('/messages')) {
      const start = Number(u.searchParams.get('pageToken') || 0);
      return route.fulfill({ json: { messages: ids.slice(start, start + 100).map((id) => ({ id })), ...(start + 100 < N ? { nextPageToken: String(start + 100) } : {}) } });
    }
    const id = u.pathname.split('/').pop(); const i = ids.indexOf(id);
    const t = (tries.get(id) || 0) + 1; tries.set(id, t);
    if (i === 30 && t === 1) return route.fulfill({ status: 429, json: {} });
    if (i === 60 && t === 1) return route.fulfill({ status: 503, json: {} });
    if (id === 'm0120' && t === 1) return; // never answered: the app's timeout must kick in
    if (id === 'm0121') return route.fulfill({ status: 500, json: {} });
    const body = `Rs.${100 + i}.00 has been debited from account **4821 to VPA shop${i}@okaxis on 12-12-24. UPI reference 9${String(i).padStart(11, '0')}.`;
    return route.fulfill({ json: { id, internalDate: String(Date.UTC(2024, 11, 12)), payload: { headers: [{ name: 'Subject', value: 'UPI txn' }, { name: 'From', value: 'Alerts <alerts@bank.example>' }], mimeType: 'text/plain', body: { data: b64u(body) } } } });
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  await page.evaluate(async () => { const m = await import('./js/gmail.js'); m._testing.setToken('fake'); m._testing.setTimeoutMs(1500); });
  await page.click('.tabbar [data-view="more"]');
  await page.evaluate(() => {
    window.__texts = [];
    new MutationObserver(() => { const b = document.querySelector('[data-action="gmail-sync"]'); if (b) window.__texts.push(b.textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.click('[data-action="gmail-sync"]');
  await page.waitForFunction(() => /Read \d+ e-mails/.test(document.body.textContent), null, { timeout: 60000 });
  const toast = await page.evaluate(() => (document.body.textContent.match(/Read \d+ e-mails[^)]*\)?/) || [''])[0]);
  const texts = await page.evaluate(() => window.__texts);
  const reads = texts.map((t) => t.match(/Reading (\d+) of (\d+)/)).filter(Boolean);
  const stalled = await page.evaluate(() => localStorage.getItem('pf-gmail-current'));
  const count = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('pf-mobile'); r.onsuccess = () => { const q = r.result.transaction('txns').objectStore('txns').count(); q.onsuccess = () => res(q.result); }; }));
  console.log('toast:', toast);
  console.log('progress max:', reads.at(-1) && reads.at(-1)[0], ' saw Saving…:', texts.includes('Saving…'), ' txns saved:', count, ' stall marker:', stalled);
  ok = /Read 260 e-mails: 259 new/.test(toast) && /1 couldn.t be read/.test(toast) && reads.every((m) => +m[1] <= +m[2] && m[2] === '260')
    && reads.at(-1)[1] === '260' && count === 259 && !stalled && !errors.length;
  console.log(ok ? 'ok   Check Gmail finishes 260 e-mails through 429/5xx/hung/broken requests' : `FAIL errors=${errors.join(' | ')}`);
} finally { await browser.close(); server.close(); }
process.exit(ok ? 0 : 1);
