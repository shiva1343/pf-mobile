// Gmail import, entirely in the browser.
// Sign-in uses Google Identity Services (GIS), preloaded from accounts.google.com when a client
// ID is set. The popup is opened straight from the tap (iOS Safari blocks popups opened after an
// await). If the popup is blocked anyway, it falls back to a full-page Google sign-in that comes
// back to this page with the token in the #fragment (checked against a random state).
// The access token is short-lived (about an hour). It is kept in sessionStorage until it expires,
// so a reload doesn't ask again, and is only ever sent to Google's own APIs.
import { parseEmail, htmlToText } from './parser.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const K_TOKEN = 'pf-gmail-token';
const K_STATE = 'pf-oauth-state';

export const DEFAULT_QUERY =
  '(debited OR credited OR spent OR "transaction alert" OR "UPI txn" OR "card statement" OR "statement for" OR (statement has:attachment filename:pdf)) -category:promotions -category:social';
/** Earlier default searches: a saved search equal to one of these is moved to the new one. */
export const OLD_QUERIES = [
  '(debited OR credited OR spent OR "transaction alert" OR "UPI txn" OR "card statement" OR "statement for") -category:promotions -category:social',
];

let token = null;
let tokenExpiry = 0;

const ss = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { sessionStorage.removeItem(k); } catch {} },
};

function saveToken(t, expiresInSec) {
  token = t;
  tokenExpiry = Date.now() + (Number(expiresInSec) || 3600) * 1000;
  ss.set(K_TOKEN, { t: token, exp: tokenExpiry });
}
function clearToken() { token = null; tokenExpiry = 0; ss.del(K_TOKEN); }

// A token from earlier in this tab session (reload / reopened from the app switcher).
(() => {
  const saved = ss.get(K_TOKEN);
  if (saved && saved.t && Date.now() < saved.exp - 60000) { token = saved.t; tokenExpiry = saved.exp; } else if (saved) ss.del(K_TOKEN);
})();

export function clientId() {
  const c = (globalThis.PF_CONFIG || {}).googleClientId || '';
  return /\.apps\.googleusercontent\.com$/.test(c) ? c : '';
}

/** Where Google sends the full-page sign-in back to: this page, without index.html or query. */
export function redirectUri() {
  const c = (globalThis.PF_CONFIG || {}).redirectUri;
  if (c) return c;
  return location.origin + location.pathname.replace(/index\.html$/, '');
}

/** Clear, specific messages for each way sign-in can fail. */
export function signInMessage(type, detail = '') {
  switch (type) {
    case 'redirecting': return 'Opening Google sign-in…';
    case 'superseded': return 'Sign-in was started again.';
    case 'popup_failed_to_open': return 'Safari blocked the Google sign-in window.';
    case 'popup_closed': return 'The Google sign-in window was closed before it finished.';
    case 'access_denied': return 'Gmail access was denied. Tap Check Gmail and allow “Read your e-mail” to continue.';
    case 'state_mismatch': return 'The sign-in reply didn’t match this request, so it was ignored. Tap Check Gmail again.';
    case 'gis_unavailable': return 'Could not reach Google sign-in. Check your connection.';
    case 'interaction_required': case 'login_required': case 'consent_required': return 'Google needs you to sign in again. Tap Check Gmail.';
    default: return `Google sign-in did not finish (${type || 'unknown error'}${detail ? `: ${detail}` : ''}).`;
  }
}
const signInError = (type, detail) => Object.assign(new Error(signInMessage(type, detail)), { code: type });

let gisPromise = null;
let gisFailedAt = 0;
function loadGis() {
  if (globalThis.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  if (Date.now() - gisFailedAt < 20000) return Promise.reject(signInError('gis_unavailable')); // don't hammer it offline
  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gisPromise = null; gisFailedAt = Date.now(); s.remove(); reject(signInError('gis_unavailable')); };
    document.head.appendChild(s);
  });
  return gisPromise;
}

// One token client for the app's lifetime; each sign-in attempt plugs its resolve/reject in.
let tokenClient = null;
let pending = null;
function ensureClient() {
  if (tokenClient || !(globalThis.google && google.accounts && google.accounts.oauth2)) return tokenClient;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId(),
    scope: SCOPE,
    prompt: '',
    callback: (resp) => {
      const p = pending; pending = null;
      if (!p) return;
      if (resp.error) return p.reject(signInError(resp.error, resp.error_description));
      saveToken(resp.access_token, resp.expires_in);
      p.resolve(token);
    },
    error_callback: (err) => {
      const p = pending; pending = null;
      if (!p) return;
      const type = (err && err.type) || '';
      if (type === 'popup_failed_to_open') { // blocked: use the full-page sign-in instead
        try { redirectSignIn(); } catch (e) { return p.reject(e); }
        return p.reject(signInError('redirecting'));
      }
      p.reject(signInError(type, err && err.message));
    },
  });
  return tokenClient;
}

/** Load GIS and set up the token client ahead of time, so a tap can open the popup at once. */
export function preload() {
  if (!clientId()) return Promise.resolve(false);
  return loadGis().then(() => !!ensureClient(), () => false);
}

/** Full-page sign-in (OAuth 2.0 token flow). The page leaves and comes back via consumeRedirect(). */
export function redirectSignIn({ resume = 'gmail-sync' } = {}) {
  const id = clientId();
  if (!id) throw new Error('Add your Google OAuth client ID to config.js first (see SETUP.md).');
  const rnd = crypto.getRandomValues(new Uint8Array(16));
  const state = Array.from(rnd, (b) => b.toString(16).padStart(2, '0')).join('');
  ss.set(K_STATE, { state, resume, at: Date.now() });
  const q = new URLSearchParams({
    client_id: id, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE,
    state, include_granted_scopes: 'true',
  });
  REDIRECT(`${AUTH_URL}?${q}`);
}
let REDIRECT = (url) => location.assign(url);

/**
 * Call once at startup, before anything else reads location.hash. If the page is coming back
 * from Google's full-page sign-in it takes the token (or error) out of the fragment and clears it.
 * Returns null (nothing to do), { ok: true, resume } or { ok: false, error }.
 */
export function consumeRedirect() {
  const h = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(h) || !/(^|&)state=/.test(h)) return null;
  const p = new URLSearchParams(h);
  history.replaceState(null, '', location.pathname + location.search); // token out of the address bar and history
  const want = ss.get(K_STATE);
  ss.del(K_STATE);
  if (!want || !want.state || p.get('state') !== want.state || Date.now() - want.at > 30 * 60000) {
    return { ok: false, error: signInError('state_mismatch') };
  }
  if (p.get('error')) return { ok: false, error: signInError(p.get('error'), p.get('error_description') || '') };
  if (!p.get('access_token')) return { ok: false, error: signInError('no_token') };
  saveToken(p.get('access_token'), p.get('expires_in'));
  return { ok: true, resume: want.resume || '' };
}

/**
 * Sign in. NOT async on purpose: when GIS is preloaded, the popup opens synchronously inside the
 * tap that called this. Call it before any await or re-render in the click handler.
 */
export function signIn() {
  const id = clientId();
  if (!id) return Promise.reject(new Error('Add your Google OAuth client ID to config.js first (see SETUP.md).'));
  if (token && Date.now() < tokenExpiry - 60000) return Promise.resolve(token);
  const client = ensureClient();
  if (!client) {
    // GIS isn't loaded (yet): a popup opened later wouldn't count as the tap, so go full-page.
    try { redirectSignIn(); } catch (e) { return Promise.reject(e); }
    return Promise.reject(signInError('redirecting'));
  }
  if (pending) pending.reject(signInError('superseded'));
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    client.requestAccessToken();
  });
}

export function signOut() {
  if (token && globalThis.google && google.accounts) google.accounts.oauth2.revoke(token, () => {});
  clearToken();
}

export const isSignedIn = () => !!token && Date.now() < tokenExpiry;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMEOUT_MS = 15000;

/** GET a Gmail API path with a timeout and retries on 429 / 5xx / network errors. */
async function api(path, { tries = 4 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_OVERRIDE || TIMEOUT_MS);
    let r;
    try {
      r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal });
    } catch (e) {
      r = null; // timeout or network error: retry
    } finally {
      clearTimeout(timer);
    }
    if (r && r.status === 401) { clearToken(); throw new Error('Google sign-in expired. Connect Gmail again.'); }
    if (r && r.ok) return r.json();
    const retryable = !r || r.status === 429 || r.status >= 500;
    if (!retryable || attempt >= tries) throw new Error(r ? `Gmail returned ${r.status}.` : 'Gmail didn’t answer. Check your connection.');
    const wait = Number(r && r.headers.get('retry-after')) * 1000 || 500 * 2 ** (attempt - 1);
    await sleep(Math.min(wait, 8000) + Math.random() * 250);
  }
}

export const _testing = {
  setToken(t, ttlSec = 3600) { saveToken(t, ttlSec); },
  setRedirect(fn) { REDIRECT = fn; },
  reset() { tokenClient = null; pending = null; },
  setTimeoutMs(ms) { TIMEOUT_OVERRIDE = ms; },
};
let TIMEOUT_OVERRIDE = 0;

function b64(data) {
  const s = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

function bodyOf(payload) {
  let plain = '';
  let html = '';
  const walk = (p) => {
    if (!p) return;
    if (p.body && p.body.data) {
      if (p.mimeType === 'text/plain' && !plain) plain = b64(p.body.data);
      else if (p.mimeType === 'text/html' && !html) html = b64(p.body.data);
    }
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  // Bank e-mails can be huge HTML. Strip tags first, then cap what the parser sees.
  const text = html ? htmlToText(html.slice(0, 400000)) : plain;
  return text.slice(0, 20000);
}

/** PDF attachments in a message: [{ attachmentId, filename, size }]. */
export function pdfAttachments(payload) {
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const name = p.filename || '';
    if (p.body && p.body.attachmentId && (/\.pdf$/i.test(name) || p.mimeType === 'application/pdf')) {
      out.push({ attachmentId: p.body.attachmentId, filename: name || 'statement.pdf', size: p.body.size || 0 });
    }
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

const STATEMENT_MAIL = /\bstatement\b|\be-?statement\b/i;

/** Download one attachment's bytes (users.messages.attachments.get). */
export async function attachment(messageId, attachmentId) {
  if (!isSignedIn()) await signIn();
  const r = await api(`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
  const s = atob(String(r.data || '').replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const header = (payload, name) =>
  ((payload.headers || []).find((h) => h.name.toLowerCase() === name) || {}).value || '';

/**
 * Fetch matching messages (newest first) and parse them locally.
 * - max caps how many e-mails one check reads (the first check covers the last 90 days).
 * - skip: Set of message ids already imported; they aren't downloaded again.
 * - onProgress(done, total) after each message; onBatch({txns, statements}) every `batch`
 *   messages so results are saved as they come and nothing is lost if the check stops.
 * onStart({id, from, subject}) runs just before a message is parsed (for the debug line).
 * One failing message never stops the rest; it's counted in `failed`.
 * Returns { scanned, failed, skipped, total, more }.
 */
export async function fetchAlerts({ query = DEFAULT_QUERY, afterEpoch = 0, max = 500, skip = new Set(),
  batch = 25, concurrency = 3, onProgress, onBatch, onStart } = {}) {
  if (!isSignedIn()) await signIn();
  const q = afterEpoch ? `${query} after:${Math.floor(afterEpoch)}` : `${query} newer_than:90d`;
  const ids = [];
  let pageToken = '';
  let more = false;
  for (;;) {
    const page = await api(`/messages?maxResults=100&q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    (page.messages || []).forEach((m) => ids.push(m.id));
    if (!page.nextPageToken) break;
    if (ids.length >= max) { more = true; break; }
    pageToken = page.nextPageToken;
  }
  if (ids.length > max) more = true;
  const todo = ids.slice(0, max).filter((id) => !skip.has(id));
  const res = { scanned: 0, failed: 0, skipped: Math.min(ids.length, max) - todo.length, total: todo.length, more };
  let pending = { txns: [], statements: [], files: [] };
  let sinceFlush = 0;
  let flushing = Promise.resolve();
  const flush = () => {
    const chunk = pending;
    pending = { txns: [], statements: [], files: [] };
    sinceFlush = 0;
    if (onBatch && (chunk.txns.length || chunk.statements.length || chunk.files.length)) flushing = flushing.then(() => onBatch(chunk));
    return flushing;
  };
  const queue = todo.slice();
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        const msg = await api(`/messages/${id}?format=full`);
        const date = new Date(Number(msg.internalDate)).toISOString().slice(0, 10);
        const subject = header(msg.payload, 'subject');
        const from = header(msg.payload, 'from');
        if (onStart) onStart({ id, from, subject, done: res.scanned, total: res.total });
        const body = bodyOf(msg.payload);
        const r = parseEmail({ subject, from, body, date });
        // statement e-mails with a PDF: read on the phone afterwards (statement importer)
        const pdfs = STATEMENT_MAIL.test(subject) || STATEMENT_MAIL.test(body.slice(0, 2000)) ? pdfAttachments(msg.payload) : [];
        if (pdfs.length) pending.files.push({ id, from, subject, date, at: Number(msg.internalDate) || 0, body: body.slice(0, 6000), attachments: pdfs, statement: r.statement || null });
        if (r.txn) pending.txns.push({ ...r.txn, source: 'gmail', sourceId: id, at: Number(msg.internalDate) || null });
        if (r.statement) pending.statements.push({ ...r.statement, sourceId: id, date });
      } catch (e) {
        if (!token) throw e; // signed out: stop everything
        res.failed++;
      }
      res.scanned++;
      if (onProgress) onProgress(res.scanned, res.total);
      if (++sinceFlush >= batch) await flush();
      await sleep(0); // let the page repaint between messages
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, todo.length)) }, worker));
  await flush();
  return res;
}
