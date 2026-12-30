// Gmail import, entirely in the browser.
// Sign-in uses Google Identity Services (loaded from accounts.google.com only when you tap
// "Connect Gmail"). The access token lives in memory only and is never stored or sent
// anywhere except Google's own APIs.
import { parseEmail } from './parser.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export const DEFAULT_QUERY =
  '(debited OR credited OR spent OR "transaction alert" OR "UPI txn" OR "card statement" OR "statement for") -category:promotions -category:social';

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

async function api(path) {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) { token = null; throw new Error('Google sign-in expired. Connect Gmail again.'); }
  if (!r.ok) throw new Error(`Gmail returned ${r.status}.`);
  return r.json();
}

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
  return html || plain;
}

const header = (payload, name) =>
  ((payload.headers || []).find((h) => h.name.toLowerCase() === name) || {}).value || '';

/**
 * Fetch matching messages and parse them locally.
 * Returns { txns: [...], statements: [...], scanned }.
 */
export async function fetchAlerts({ query = DEFAULT_QUERY, afterEpoch = 0, max = 150, onProgress } = {}) {
  if (!isSignedIn()) await signIn();
  const q = afterEpoch ? `${query} after:${Math.floor(afterEpoch)}` : `${query} newer_than:90d`;
  const ids = [];
  let pageToken = '';
  while (ids.length < max) {
    const page = await api(`/messages?maxResults=100&q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${pageToken}` : ''}`);
    (page.messages || []).forEach((m) => ids.push(m.id));
    if (!page.nextPageToken) break;
    pageToken = page.nextPageToken;
  }
  const out = { txns: [], statements: [], scanned: 0 };
  const queue = ids.slice(0, max);
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      const msg = await api(`/messages/${id}?format=full`);
      out.scanned++;
      onProgress && onProgress(out.scanned, ids.length);
      const date = new Date(Number(msg.internalDate)).toISOString().slice(0, 10);
      const r = parseEmail({
        subject: header(msg.payload, 'subject'),
        from: header(msg.payload, 'from'),
        body: bodyOf(msg.payload),
        date,
      });
      if (r.txn) out.txns.push({ ...r.txn, source: 'gmail', sourceId: id });
      if (r.statement) out.statements.push({ ...r.statement, sourceId: id, date });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}
