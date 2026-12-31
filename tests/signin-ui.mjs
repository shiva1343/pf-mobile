// Headless Chrome: Google sign-in for "Check Gmail" with a fake Google Identity Services script,
// a fake full-page OAuth endpoint and a fake Gmail API. Covers: popup opened inside the tap,
// popup blocked -> full-page sign-in -> back with #access_token -> check resumes, token kept in
// sessionStorage across a reload, closed / denied / state mismatch messages, GIS unreachable.
// Usage: node tests/signin-ui.mjs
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

// Fake GIS. window.__gisMode: 'blocked' | 'closed' | 'denied' | 'ok'. Records whether each
// requestAccessToken() ran while the tap's user activation was still active.
const FAKE_GIS = `
window.__gisCalls = [];
window.google = { accounts: { oauth2: {
  initTokenClient(cfg) {
    window.__gisInits = (window.__gisInits || 0) + 1;
    return { requestAccessToken() {
      window.__gisCalls.push(navigator.userActivation ? navigator.userActivation.isActive : null);
      const mode = sessionStorage.getItem('gisMode') || 'ok';
      setTimeout(() => {
        if (mode === 'blocked') cfg.error_callback({ type: 'popup_failed_to_open', message: 'Failed to open popup window' });
        else if (mode === 'closed') cfg.error_callback({ type: 'popup_closed', message: 'Popup window closed' });
        else if (mode === 'denied') cfg.callback({ error: 'access_denied' });
        else cfg.callback({ access_token: 'popup-token', expires_in: 3599 });
      }, 30);
    } };
  },
  revoke(t, cb) { cb && cb(); },
} } };`;

const b64u = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const MAILS = ['g1', 'g2'];
let authHits = [];
let gmailAuth = [];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failures++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n')[0]}`); }
};
const expect = (c, msg) => { if (!c) throw new Error(msg); };

async function newCtx({ gis = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('https://accounts.google.com/gsi/client', (route) => (gis ? route.fulfill({ contentType: 'text/javascript', body: FAKE_GIS }) : route.abort()));
  // Fake full-page OAuth: answers straight back to redirect_uri with a token in the fragment.
  await ctx.route('https://accounts.google.com/o/oauth2/v2/auth**', (route) => {
    const u = new URL(route.request().url());
    authHits.push(Object.fromEntries(u.searchParams));
    const back = `${u.searchParams.get('redirect_uri')}#access_token=redirect-token&token_type=Bearer&expires_in=3599&state=${u.searchParams.get('state')}&scope=${encodeURIComponent(u.searchParams.get('scope'))}`;
    return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(back)})</script>` });
  });
  await ctx.route('https://gmail.googleapis.com/**', (route) => {
    const u = new URL(route.request().url());
    gmailAuth.push(route.request().headers().authorization || '');
    if (u.pathname.endsWith('/messages')) return route.fulfill({ json: { messages: MAILS.map((id) => ({ id })) } });
    const id = u.pathname.split('/').pop(); const i = MAILS.indexOf(id);
    const body = `Rs.${200 + i}.00 has been debited from account **4821 to VPA shop${i}@okaxis on 12-12-24. UPI reference 8${String(i).padStart(11, '0')}.`;
    return route.fulfill({ json: { id, internalDate: String(Date.UTC(2024, 11, 12)), payload: { headers: [{ name: 'Subject', value: 'UPI txn' }, { name: 'From', value: 'Alerts <alerts@bank.example>' }], mimeType: 'text/plain', body: { data: b64u(body) } } } });
  });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  return { ctx, page, errors };
}

const ready = (page) => page.waitForSelector('html[data-ready="1"]');
const bodyHas = (page, re, timeout = 15000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, { timeout })
  .catch(async (e) => { throw new Error(`${e.message.split('\n')[0]} waiting for ${re}; toast: "${await page.textContent('#toast').catch(() => '?')}" url: ${page.url()}`); });
const clearToast = (page) => page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
const savedToken = (page) => page.evaluate(() => { try { return JSON.parse(sessionStorage.getItem('pf-gmail-token')); } catch { return null; } });
const toMore = async (page) => { await page.click('.tabbar [data-view="more"]'); await page.waitForSelector('[data-action="gmail-sync"]'); };

try {
  const { ctx, page, errors } = await newCtx();
  await page.goto(base); await ready(page);
  expect(await page.evaluate(() => !window.google), 'Google script not loaded on Home');
  await toMore(page);
  await page.waitForFunction(() => !!window.google && window.__gisInits === 1); // preloaded on More, client made once

  await step('popup blocked: requestAccessToken runs inside the tap, then full-page sign-in, check resumes', async () => {
    await page.evaluate(() => sessionStorage.setItem('gisMode', 'blocked'));
    await toMore(page);
    await page.click('[data-action="gmail-sync"]');
    await page.waitForURL((u) => u.href.startsWith(base) && !u.hash.includes('access_token') && authHits.length === 1, { timeout: 15000 });
    await ready(page);
    await bodyHas(page, /Read 2 e-mails: 2 new/);
    const a = authHits[0];
    expect(a.redirect_uri === base && a.response_type === 'token' && a.scope === 'https://www.googleapis.com/auth/gmail.readonly' && /^[0-9a-f]{32}$/.test(a.state) && a.client_id === '1-test.apps.googleusercontent.com', JSON.stringify(a));
    expect(!page.url().includes('#'), 'fragment cleared: ' + page.url());
    expect(gmailAuth.length && gmailAuth.every((h) => h === 'Bearer redirect-token'), gmailAuth[0]);
    const t = await savedToken(page);
    expect(t && t.t === 'redirect-token' && t.exp > Date.now() + 50 * 60000, JSON.stringify(t));
    expect(await page.evaluate(() => sessionStorage.getItem('pf-oauth-state')) === null, 'state used once');
  });

  await step('the first tap called requestAccessToken while the tap was still active', async () => {
    // the page navigated, so re-check on a fresh tap with the popup allowed
    await page.click('[data-action="gmail-signout"]');
    expect(!(await savedToken(page)), 'Disconnect clears the saved token');
    await page.evaluate(() => sessionStorage.setItem('gisMode', 'ok'));
    gmailAuth = [];
    await clearToast(page);
    await page.click('[data-action="gmail-sync"]');
    await bodyHas(page, /Read \d+ e-mails/);
    const calls = await page.evaluate(() => window.__gisCalls);
    expect(calls.length === 1 && calls[0] === true, JSON.stringify(calls));
    expect(gmailAuth.every((h) => h === 'Bearer popup-token'), gmailAuth[0]);
  });

  await step('reload keeps the session token: no sign-in on the next check', async () => {
    await page.reload(); await ready(page);
    await toMore(page);
    expect(await page.isVisible('[data-action="gmail-signout"]'), 'shows as connected');
    await clearToast(page);
    await page.click('[data-action="gmail-sync"]');
    await bodyHas(page, /Read \d+ e-mails/);
    expect((await page.evaluate(() => window.__gisCalls.length)) === 0, 'no popup asked');
  });

  await step('popup closed: says so', async () => {
    await page.click('[data-action="gmail-signout"]');
    await page.evaluate(() => sessionStorage.setItem('gisMode', 'closed'));
    await clearToast(page);
    await page.click('[data-action="gmail-sync"]');
    await bodyHas(page, /sign-in window was closed/);
    expect(await page.isEnabled('[data-action="gmail-sync"]'), 'button usable again');
  });

  await step('access denied in the popup: says so', async () => {
    await page.evaluate(() => sessionStorage.setItem('gisMode', 'denied'));
    await clearToast(page);
    await page.click('[data-action="gmail-sync"]');
    await bodyHas(page, /access was denied/);
  });

  await step('full-page reply with a wrong state is ignored', async () => {
    await clearToast(page);
    await page.goto(`${base}#access_token=evil&token_type=Bearer&expires_in=3599&state=bad`); // same page: hashchange path
    await bodyHas(page, /didn’t match/);
    expect(!(await savedToken(page)), 'no token saved');
    expect(!page.url().includes('access_token'), 'fragment cleared');
    expect(!(await page.isVisible('[data-action="gmail-signout"]')), 'not connected');
  });

  await step('full-page reply "access_denied" with the right state: says so, no SMS import', async () => {
    await page.evaluate(() => sessionStorage.setItem('pf-oauth-state', JSON.stringify({ state: 'abc', resume: 'gmail-sync', at: Date.now() })));
    await page.goto('about:blank');
    await page.goto(`${base}#error=access_denied&state=abc`); await ready(page); // fresh load path
    await bodyHas(page, /access was denied/);
    expect(!page.url().includes('#'), 'fragment cleared');
  });

  expect(!errors.length, `page errors: ${errors.join(' | ')}`);
  await ctx.close();

  await step('Google sign-in script unreachable: goes straight to the full-page sign-in', async () => {
    const c2 = await newCtx({ gis: false });
    authHits = [];
    await c2.page.goto(base); await ready(c2.page);
    await toMore(c2.page);
    await c2.page.click('[data-action="gmail-sync"]');
    await c2.page.waitForURL((u) => authHits.length === 1 && !u.hash, { timeout: 15000 });
    await ready(c2.page);
    await bodyHas(c2.page, /Read 2 e-mails/);
    expect(!c2.errors.length, c2.errors.join(' | '));
    await c2.ctx.close();
  });
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} sign-in step(s) failed` : 'all sign-in steps passed');
process.exit(failures ? 1 : 0);
