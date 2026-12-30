// Gmail import, entirely in the browser.
// Sign-in uses Google Identity Services (loaded from accounts.google.com only when you tap
// "Connect Gmail"). The access token lives in memory only and is never stored or sent
// anywhere except Google's own APIs.
import { parseEmail, htmlToText } from './parser.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export const DEFAULT_QUERY =
  '(debited OR credited OR spent OR "transaction alert" OR "UPI txn" OR "card statement" OR "statement for" OR (statement has:attachment filename:pdf)) -category:promotions -category:social';
/** Earlier default searches: a saved search equal to one of these is moved to the new one. */
export const OLD_QUERIES = [
  '(debited OR credited OR spent OR "transaction alert" OR "UPI txn" OR "card statement" OR "statement for") -category:promotions -category:social',
];

let token = null;
let tokenExpiry = 0;

export function clientId() {
  const c = (globalThis.PF_CONFIG || {}).googleClientId || '';
  return /\.apps\.googleusercontent\.com$/.test(c) ? c : '';
}

function loadGis() {
  if (globalThis.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not reach Google sign-in. Check your connection.'));
    document.head.appendChild(s);
  });
}

export async function signIn() {
  const id = clientId();
  if (!id) throw new Error('Add your Google OAuth client ID to config.js first (see SETUP.md).');
  if (token && Date.now() < tokenExpiry - 60000) return token;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: id,
      scope: SCOPE,
      prompt: '',
      callback: (resp) => {
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        token = resp.access_token;
        tokenExpiry = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
        resolve(token);
      },
      error_callback: (err) => reject(new Error(err && err.type === 'popup_closed' ? 'Sign-in was closed.' : 'Sign-in did not finish.')),
    });
    client.requestAccessToken();
  });
}

export function signOut() {
  if (token && globalThis.google && google.accounts) google.accounts.oauth2.revoke(token, () => {});
  token = null;
  tokenExpiry = 0;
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
    if (r && r.status === 401) { token = null; throw new Error('Google sign-in expired. Connect Gmail again.'); }
    if (r && r.ok) return r.json();
    const retryable = !r || r.status === 429 || r.status >= 500;
    if (!retryable || attempt >= tries) throw new Error(r ? `Gmail returned ${r.status}.` : 'Gmail didn’t answer. Check your connection.');
    const wait = Number(r && r.headers.get('retry-after')) * 1000 || 500 * 2 ** (attempt - 1);
    await sleep(Math.min(wait, 8000) + Math.random() * 250);
  }
}

export const _testing = {
  setToken(t, ttlSec = 3600) { token = t; tokenExpiry = Date.now() + ttlSec * 1000; },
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
