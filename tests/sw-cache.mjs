// Checks that a config.js held in the browser's HTTP cache (GitHub Pages sends max-age=600)
// doesn't hide a newly published client ID. Usage: node tests/sw-cache.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let clientId = '';
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
  const headers = { 'Cache-Control': 'max-age=600' }; // like GitHub Pages
  if (path === '/config.js') {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' });
    return res.end(`window.PF_CONFIG = { googleClientId: '${clientId}' };`);
  }
  const file = join(ROOT, path.endsWith('/') ? `${path}index.html` : path);
  try { const body = await readFile(file); res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
let ok = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let page = await ctx.newPage();
  const gmailText = async () => { await page.click('.tabbar [data-view="more"]'); return page.textContent('#gmail'); };
  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); await page.waitForSelector('html[data-ready="1"]'); // now controlled by the SW, empty config in HTTP cache
  const before = await gmailText();
  clientId = '123-test.apps.googleusercontent.com';
  // Reopen the app (as on the phone): close the tab and open a new one.
  await page.close(); page = await ctx.newPage();
  await page.goto(base); await page.waitForSelector('html[data-ready="1"]');
  const after = await gmailText();
  ok = /isn.t set up yet/.test(before) && !/isn.t set up yet/.test(after);
  console.log(ok ? 'ok   new client ID shows on next load despite max-age=600' : `FAIL\n  before: ${before.slice(0, 80)}\n  after: ${after.slice(0, 80)}`);
} finally { await browser.close(); server.close(); }
process.exit(ok ? 0 : 1);
