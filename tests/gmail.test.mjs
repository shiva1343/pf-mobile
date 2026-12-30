// fetchAlerts against a fake Gmail API: >200 messages, 429s, 5xx, a request that never
// answers, a message that always fails and a huge HTML body. All data is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAlerts, _testing } from '../js/gmail.js';

const b64u = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const N = 260;
const ids = Array.from({ length: N }, (_, i) => `m${String(i).padStart(4, '0')}`);

function message(id, i) {
  let body = `Dear Customer, Rs.${100 + i}.00 has been debited from account **${String(1000 + (i % 9000)).slice(-4)} to VPA shop${i}@okaxis on 12-12-24. Your UPI transaction reference number is 9${String(i).padStart(11, '0')}.`;
  let mime = 'text/plain';
  if (id === 'm0050') { // huge HTML newsletter-style body with stray '<' in text
    body = `<html><head><style>${'td{color:red}'.repeat(5000)}</style></head><body>${'<tr><td>a < b offer Rs 500 cashback</td></tr>'.repeat(20000)}${'x < y '.repeat(40000)}<p>${body}</p></body></html>`;
    mime = 'text/html';
  }
  return {
    id, internalDate: String(Date.UTC(2024, 11, 12)),
    payload: { headers: [{ name: 'Subject', value: 'You have done a UPI txn' }, { name: 'From', value: 'Bank Alerts <alerts@bank.example>' }],
      mimeType: mime, body: { data: b64u(body) } },
  };
}

function fakeFetch(calls) {
  const tries = new Map();
  return async (url, { signal } = {}) => {
    const u = new URL(url);
    calls.n++;
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname.endsWith('/messages')) {
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = ids.slice(start, start + 100).map((id) => ({ id }));
      return json({ messages: page, ...(start + 100 < N ? { nextPageToken: String(start + 100) } : {}) });
    }
    const id = u.pathname.split('/').pop();
    const t = (tries.get(id) || 0) + 1;
    tries.set(id, t);
    const i = ids.indexOf(id);
    if (i % 17 === 3 && t === 1) return json({ error: 'rate' }, 429); // rate limited once
    if (i % 23 === 5 && t <= 2) return json({ error: 'server' }, 503); // flaky twice
    if (id === 'm0120' && t === 1) { // never answers until aborted
      return new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    }
    if (id === 'm0121') return json({ error: 'broken' }, 500); // always fails
    return json(message(id, i));
  };
}

test('reads every message despite 429s, 5xx, a hung request, a broken one and a huge body', async () => {
  const calls = { n: 0 };
  globalThis.fetch = fakeFetch(calls);
  _testing.setToken('fake-token');
  _testing.setTimeoutMs(300);
  const progress = [];
  const saved = { txns: 0, batches: 0, ids: new Set() };
  const t0 = Date.now();
  const r = await fetchAlerts({
    max: 500,
    onProgress: (n, total) => progress.push([n, total]),
    onBatch: async ({ txns }) => { saved.txns += txns.length; saved.batches++; txns.forEach((t) => saved.ids.add(t.sourceId)); },
  });
  const secs = (Date.now() - t0) / 1000;
  assert.equal(r.total, N);
  assert.equal(r.scanned, N);
  assert.equal(r.failed, 1, 'only the always-broken message fails');
  assert.ok(progress.every(([n, total]) => total === N && n <= total), 'progress total is the real total');
  assert.deepEqual(progress.at(-1), [N, N], 'progress reaches the total');
  const missing = ids.filter((id) => !saved.ids.has(id));
  // m0121 always fails; m0050 buries its alert after ~1 MB of junk, past the parse cap.
  assert.deepEqual(missing, ['m0050', 'm0121']);
  assert.ok(saved.batches >= 10, `saved in batches (${saved.batches})`);
  assert.ok(secs < 30, `took ${secs}s`);
});

test('caps at max, reports more, and skips already-imported ids', async () => {
  globalThis.fetch = fakeFetch({ n: 0 });
  _testing.setToken('fake-token');
  const r = await fetchAlerts({ max: 150, skip: new Set(ids.slice(0, 40)) });
  assert.equal(r.more, true);
  assert.equal(r.skipped, 40);
  assert.equal(r.total, 110);
  assert.equal(r.scanned, 110);
});

test('stops at once when the sign-in expires', async () => {
  globalThis.fetch = async (url) => (String(url).includes('/messages?')
    ? new Response(JSON.stringify({ messages: [{ id: 'a' }, { id: 'b' }] }), { status: 200 })
    : new Response('{}', { status: 401 }));
  _testing.setToken('fake-token');
  await assert.rejects(fetchAlerts({}), /sign-in expired/);
});
