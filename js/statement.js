// Bank statement import (pure functions, no DOM). Turns a statement's table into transactions.
//
//   rows: array of arrays of cells (string | number | Date), from CSV / XLS / XLSX, or rebuilt
//         from a text PDF with pdfItemsToRows().
//   detectColumns(rows)          -> { headerIndex, map } or null (then the user maps columns)
//   readStatement(rows, opts)    -> { txns, opening, closing, last4, bank, from, to, map, ... }
//   matchExisting(rows, txns)    -> which statement rows are already recorded (Gmail / SMS)
import { parseDate, detectBank, cleanMerchant, toNumber } from './parser.js';

export const FIELDS = ['date', 'narration', 'debit', 'credit', 'amount', 'drcr', 'balance', 'ref'];
export const FIELD_LABELS = {
  date: 'Date', narration: 'Description', debit: 'Withdrawal / debit', credit: 'Deposit / credit',
  amount: 'Amount (one column)', drcr: 'Dr / Cr marker', balance: 'Balance', ref: 'Reference no.',
};

const HEAD = {
  // Transaction date wins over value date when a statement has both.
  date: [/^(txn|tran|transaction|trans|posting|post)\.?\s*(date|dt)\.?$/, /^date$/, /^(value|val)\.?\s*(date|dt)\.?$/, /\bdate\b/],
  narration: [/^(narration|description|particulars|transaction details|details|remarks|transaction remarks|transaction particulars|txn description|transaction description)$/, /narration|description|particular|remark|details/],
  debit: [/^(withdrawal|withdrawals|debit|debits|dr)\.?\s*(amt|amount)?\.?\s*(\((inr|rs\.?|₹)\))?$/, /withdraw|\bdebit\b|^dr\b/],
  credit: [/^(deposit|deposits|credit|credits|cr)\.?\s*(amt|amount)?\.?\s*(\((inr|rs\.?|₹)\))?$/, /deposit|\bcredit\b|^cr\b/],
  balance: [/^(closing\s*|available\s*|running\s*)?balance\s*(amt|amount)?\.?\s*(\((inr|rs\.?|₹)\s*\))?$/, /^bal\.?$/, /balance/],
  amount: [/^(transaction\s*|txn\s*)?(amount|amt)\.?\s*(\((inr|rs\.?|₹)\))?$/],
  drcr: [/^(dr\s*\/\s*cr|cr\s*\/\s*dr|dr\s*\|\s*cr|type|debit\s*\/\s*credit|txn type|transaction type)$/],
  ref: [/^(chq|cheque|ref|reference)[\w .\/]*(no|number)?\.?$/, /chq|cheque|ref\.?\s*no|reference/],
};

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const lc = (v) => clean(v).toLowerCase();

/** Best column for each field in one header row. Returns map or null. */
function mapHeader(row) {
  const cells = row.map(lc);
  const map = {};
  const used = new Set();
  for (const f of ['date', 'drcr', 'debit', 'credit', 'balance', 'amount', 'narration', 'ref']) {
    for (const re of HEAD[f]) {
      const i = cells.findIndex((c, k) => c && !used.has(k) && c.length < 40 && re.test(c));
      if (i >= 0) { map[f] = i; used.add(i); break; }
    }
  }
  return map;
}

function headerScore(m) {
  if (m.date == null) return 0;
  const money = (m.debit != null && m.credit != null) || m.amount != null;
  if (!money) return 0;
  return 2 + (m.narration != null) + (m.balance != null) + (m.debit != null && m.credit != null);
}

/** Find the header row and map columns. null when no row looks like a statement header. */
export function detectColumns(rows) {
  let best = null;
  for (let i = 0; i < Math.min(rows.length, 80); i++) {
    const map = mapHeader(rows[i] || []);
    const s = headerScore(map);
    if (s && (!best || s > best.score)) best = { headerIndex: i, map, score: s };
    if (s >= 5) break;
  }
  if (!best) return null;
  return { headerIndex: best.headerIndex, map: best.map };
}

/** Number from "1,234.50", "1,234.50 Dr", "(500.00)", "-500", 1234.5. null for blank. */
export function amountOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = clean(v).replace(/₹|rs\.?|inr/gi, '').trim();
  if (!s || s === '-' || s === '--') return null;
  const m = s.match(/^\(?\s*(-)?\s*([\d,]*\.?\d+)\s*\)?\s*(dr|cr)?\.?$/i);
  if (!m) return null;
  const n = toNumber(m[2]);
  if (n == null) return null;
  const neg = m[1] === '-' || /^\(/.test(s) || /dr/i.test(m[3] || '');
  return neg ? -n : n;
}
const drcrOf = (v) => { const s = lc(v); return /\bdr\b|debit|^d$|withdraw/.test(s) ? 'debit' : /\bcr\b|credit|^c$|deposit/.test(s) ? 'credit' : null; };

const pad = (n) => String(n).padStart(2, '0');
/** YYYY-MM-DD from a cell (Date, Excel serial, or Indian-style text date). */
export function dateOf(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    // SheetJS dates are midnight-ish; add 12h so a timezone shift can't move the day.
    const d = new Date(v.getTime() + 12 * 3600 * 1000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  if (typeof v === 'number' && v > 30000 && v < 80000) { // Excel serial day
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = clean(v);
  if (!s || s.length > 40) return null;
  return parseDate(s);
}

const STOPWORDS = /^(upi|dr|cr|p2m|p2a|neft|imps|rtgs|pos|ecom|to|by|from|transfer|trf|inb|mb|ib|ach|nach|atm|atw|nwd|cash|wdl|ref|txn|payment|paid|pay|sent|received|mmt|bil|bill|onl|online|int|ft|cms|self|the|a\/c|ac|na|null|other|others|ok|yes|ybl|okaxis|oksbi|okicici|okhdfcbank|paytm|axl|ibl|apl|upi ref)$/i;

/** A readable payee from a bank narration like "UPI-SWIGGY-swiggy@icici-ICIC0000001-434900000001-Food". */
export function merchantOf(narration) {
  const n = clean(narration);
  if (!n) return '';
  if (/\b(atm|atw|nwd|cash wdl|cash withdrawal)\b/i.test(n)) return 'ATM withdrawal';
  const parts = n.split(/[\/\-:|*]+|\s{2,}/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    if (p.length < 3 || /@/.test(p) || /\d{4,}/.test(p) || /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(p)) continue; // vpa, ref, IFSC
    if (STOPWORDS.test(p) || /^(upi|neft|imps|rtgs|pos|to transfer|by transfer)\b/i.test(p) && p.split(' ').length < 3) continue;
    const m = cleanMerchant(p);
    if (m && m.length >= 3) return m;
  }
  return cleanMerchant(n.slice(0, 40)) || n.slice(0, 40);
}

/** UPI/IMPS reference in a narration or reference cell (12-digit RRN), leading zeros dropped. */
export function refOf(...vals) {
  for (const v of vals) {
    const s = clean(v);
    const m = s.match(/(?<!\d)0*(\d{12})(?!\d)/);
    if (m) return m[1];
  }
  for (const v of vals) {
    const s = clean(v).replace(/^0+/, '');
    if (/^[a-z0-9]{10,22}$/i.test(s) && /\d/.test(s)) return s.toUpperCase();
  }
  return '';
}

const META_ACCT = /\b(?:a\/?c(?:count)?|acct)\.?\s*(?:no|number|num)?\.?\s*[:\-]?\s*([x*\d][x*\d\s-]{5,24}\d)/i;
const OPEN_RE = /opening\s*bal(?:ance)?/i;
const CLOSE_RE = /closing\s*bal(?:ance)?/i;
// Summary / footer lines: never a transaction, never part of a description.
const SKIP_ROW = /^(opening\s*bal|closing\s*bal|statement summary|total\b|grand total|b\/f\b|brought forward|carried forward|c\/f\b|page \d|generated on|end of statement|\*+ ?end)/i;

/** Text of the top of a statement (before the table) for bank / account detection. */
function topText(rows, headerIndex) {
  return rows.slice(0, Math.max(headerIndex, 0)).map((r) => r.map(clean).join(' ')).join('\n');
}

/** "Opening Balance" value anywhere: same row to the right, or the cell below. */
function labelledAmount(rows, re, headerIndex = -1) {
  for (let i = 0; i < rows.length; i++) {
    if (i === headerIndex) continue; // "Closing Balance" as a column name isn't a total
    const r = rows[i] || [];
    for (let j = 0; j < r.length; j++) {
      const c = clean(r[j]);
      if (!re.test(c)) continue;
      const inCell = c.replace(re, '').match(/-?[\d,]+\.\d{1,2}/);
      if (inCell) return amountOf(inCell[0]);
      for (let k = j + 1; k < r.length; k++) { const a = amountOf(r[k]); if (a != null) return a; }
      const below = rows[i + 1] || [];
      const a = amountOf(below[j]);
      if (a != null) return a;
    }
  }
  return null;
}

/**
 * Read a statement table. opts: { map, headerIndex, fileName, last4 }.
 * Transactions come back oldest first, each { date, type, amount, merchant, narration, balance, ref }.
 */
export function readStatement(rows, opts = {}) {
  const det = opts.map ? { map: opts.map, headerIndex: opts.headerIndex ?? -1 } : detectColumns(rows);
  if (!det) return { ok: false, reason: 'no-header' };
  const { map, headerIndex } = det;
  const get = (r, f) => (map[f] == null ? '' : r[map[f]]);
  const txns = [];
  let canWrap = false; // only lines straight after a transaction row continue its description
  let sawNegative = false;
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    if (!r.some((c) => clean(c))) continue;
    const date = dateOf(get(r, 'date'));
    let debit = null; let credit = null; let pending = false;
    if (map.debit != null || map.credit != null) {
      debit = amountOf(get(r, 'debit'));
      credit = amountOf(get(r, 'credit'));
    }
    if (debit == null && credit == null && map.amount != null) {
      const a = amountOf(get(r, 'amount'));
      if (a != null) {
        const marker = map.drcr != null ? drcrOf(get(r, 'drcr')) : (/\bcr\b/i.test(clean(get(r, 'amount'))) ? 'credit' : /\bdr\b/i.test(clean(get(r, 'amount'))) ? 'debit' : null);
        if (marker === 'credit') credit = Math.abs(a);
        else if (marker === 'debit' || a < 0) debit = Math.abs(a);
        else debit = a; // decided later from the balance if possible
        pending = !marker && a >= 0;
        if (!marker && a < 0) sawNegative = true;
      }
    }
    const narr = clean(get(r, 'narration'));
    const rowText = r.map(clean).join(' ');
    if (!date || (!debit && !credit)) {
      // A wrapped description line belongs to the row above.
      if (canWrap && !date && narr && narr.length < 80 && !SKIP_ROW.test(rowText.trim()) && !SKIP_ROW.test(narr) && debit == null && credit == null) {
        const t = txns[txns.length - 1];
        if (t.narration.length < 300) t.narration = `${t.narration} ${narr}`.trim();
      } else canWrap = false;
      continue;
    }
    if (SKIP_ROW.test(narr)) { canWrap = false; continue; }
    canWrap = true;
    const balance = amountOf(get(r, 'balance'));
    txns.push({
      date, type: credit ? 'credit' : 'debit', amount: Math.abs(credit || debit),
      narration: narr, balance, ref: refOf(get(r, 'ref'), narr), _pending: pending,
    });
  }
  if (!txns.length) return { ok: false, reason: 'no-rows', map, headerIndex };

  // Newest-first statements: flip so running balances read forwards.
  const first = txns[0].date; const lastD = txns[txns.length - 1].date;
  if (first > lastD) txns.reverse();

  // One "Amount" column with no Dr/Cr marker: the running balance tells the direction.
  for (let i = 0; i < txns.length; i++) {
    const t = txns[i];
    if (!t._pending) continue;
    const prev = i ? txns[i - 1].balance : null;
    if (prev != null && t.balance != null) t.type = t.balance > prev + 0.001 ? 'credit' : 'debit';
    else if (sawNegative) t.type = 'credit'; // signed column: negatives were debits, so positives are credits
  }

  const top = topText(rows, headerIndex);
  let opening = labelledAmount(rows, OPEN_RE, headerIndex);
  let closing = labelledAmount(rows, CLOSE_RE, headerIndex);
  const f0 = txns[0];
  if (opening == null && f0.balance != null) opening = round2(f0.balance + (f0.type === 'debit' ? f0.amount : -f0.amount));
  const fl = txns[txns.length - 1];
  if (closing == null && fl.balance != null) closing = fl.balance;

  const acct = (top.match(META_ACCT) || [])[1] || '';
  const digits = acct.replace(/\D/g, '');
  const last4 = opts.last4 || (digits.length >= 4 ? digits.slice(-4) : '');
  const bank = detectBank(`${top} ${opts.fileName || ''}`) || detectBank(txns.slice(0, 20).map((t) => t.narration).join(' ')) || '';

  for (const t of txns) {
    delete t._pending;
    t.merchant = merchantOf(t.narration);
  }
  return {
    ok: true, txns, opening, closing, last4, bank, map, headerIndex,
    from: txns[0].date, to: txns[txns.length - 1].date,
    debits: round2(txns.filter((t) => t.type === 'debit').reduce((s, t) => s + t.amount, 0)),
    credits: round2(txns.filter((t) => t.type === 'credit').reduce((s, t) => s + t.amount, 0)),
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

const dayDiff = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/**
 * Which statement rows are already recorded (from Gmail / SMS / an earlier import)?
 * Same direction and amount, within a day, same account when both know it. Each existing
 * transaction can stand in for only one statement row, so two real ₹20 teas both stay.
 * Returns a Set of statement-row indexes to skip.
 */
export function matchExisting(stmtTxns, existing, last4 = '') {
  const pool = new Map();
  for (const e of existing) {
    const k = `${e.type}|${Number(e.amount).toFixed(2)}`;
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(e);
  }
  const used = new Set();
  const skip = new Set();
  stmtTxns.forEach((t, i) => {
    const cands = pool.get(`${t.type}|${Number(t.amount).toFixed(2)}`) || [];
    const hit = cands.find((e) => !used.has(e) && e.date && dayDiff(e.date, t.date) <= 1
      && (!last4 || !e.last4 || e.last4 === last4)
      && (!t.ref || !e.ref || e.ref === t.ref || e.source !== 'statement'));
    if (hit) { used.add(hit); skip.add(i); }
  });
  return skip;
}

/** Stable id for a statement row, so importing the same file twice adds nothing. */
export function statementRowId(t, last4) {
  return `stmt:${last4 || 'x'}:${t.date}:${t.type}:${t.amount.toFixed(2)}:${t.balance ?? ''}:${t.narration.slice(0, 40)}`;
}

// ---------- text PDFs ----------

/**
 * Rebuild table rows from pdf.js text items. pages: [[{ str, x, y, w }]] with y growing
 * downwards. Lines are grouped by y; columns come from the header line's word positions,
 * and each cell goes to the header it overlaps or sits nearest to.
 */
export function pdfItemsToRows(pages) {
  const lines = [];
  for (const items of pages) {
    const sorted = items.filter((it) => clean(it.str)).sort((a, b) => a.y - b.y || a.x - b.x);
    let cur = null;
    for (const it of sorted) {
      if (!cur || Math.abs(it.y - cur.y) > 2.5) { cur = { y: it.y, items: [] }; lines.push(cur); }
      cur.items.push(it);
    }
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  // Merge words that touch into one cell ("Value" + "Dt", "1,234" + ".50").
  const cellsOf = (l) => {
    const out = [];
    for (const it of l.items) {
      const prev = out[out.length - 1];
      const gap = prev ? it.x - (prev.x + prev.w) : Infinity;
      if (prev && gap < 4) { prev.str = `${prev.str}${gap > 0.8 ? ' ' : ''}${it.str}`.trim(); prev.w = it.x + it.w - prev.x; } else out.push({ str: clean(it.str), x: it.x, y: l.y, w: it.w || it.str.length * 4 });
    }
    return out;
  };
  const cellLines = lines.map(cellsOf);
  // Header cells often wrap over 2-4 lines ("Withdrawal" / "Amount (INR)"). Try blocks of up
  // to 4 lines, stack cells that sit over each other into one column name, and keep the
  // best-scoring block.
  const hasDate = (cs) => cs.some((c) => dateOf(c.str));
  const merge = (block) => {
    const all = block.flat().map((c) => ({ ...c })).sort((a, b) => a.x - b.x);
    const cols = [];
    for (const c of all) {
      const col = cols.find((k) => Math.min(c.x + c.w, k.x + k.w) - Math.max(c.x, k.x) > -2);
      if (col) { col.parts.push(c); const x1 = Math.max(col.x + col.w, c.x + c.w); col.x = Math.min(col.x, c.x); col.w = x1 - col.x; } else cols.push({ x: c.x, w: c.w, parts: [c] });
    }
    cols.sort((a, b) => a.x - b.x);
    return cols.map((k) => ({ x: k.x, w: k.w, str: k.parts.sort((a, b) => a.y - b.y || a.x - b.x).map((q) => q.str).join(' ') }));
  };
  let head = -1; let headEnd = -1; let best = 0; let cols = null;
  for (let i = 0; i < Math.min(cellLines.length, 150) && best < 5; i++) {
    for (let k = 1; k <= 4 && i + k <= cellLines.length; k++) {
      const block = cellLines.slice(i, i + k);
      if (hasDate(block[block.length - 1])) break;
      const merged = k === 1 ? cellLines[i] : merge(block);
      const sc = headerScore(mapHeader(merged.map((c) => c.str)));
      if (sc > best) { best = sc; head = i; headEnd = i + k; cols = merged; }
    }
  }
  const textRows = (from, to) => cellLines.slice(from, to).map((cs) => [cs.map((c) => c.str).join(' ')]);
  if (head < 0) return textRows(0, cellLines.length);
  const headLines = new Set(cellLines.slice(head, headEnd).map((cs) => cs.map((c) => lc(c.str)).join('|')));
  const out = textRows(0, head);
  out.push(cols.map((c) => c.str));
  for (let i = headEnd; i < cellLines.length; i++) {
    const cs = cellLines[i];
    if (headLines.has(cs.map((c) => lc(c.str)).join('|'))) continue; // header repeated on each page
    const row = cols.map(() => '');
    for (const c of cs) {
      let bi = 0; let bd = Infinity;
      cols.forEach((h, k) => {
        const overlap = Math.min(c.x + c.w, h.x + h.w) - Math.max(c.x, h.x);
        const d = overlap > 0 ? -overlap : Math.min(Math.abs(c.x - (h.x + h.w)), Math.abs(c.x + c.w - h.x));
        if (d < bd) { bd = d; bi = k; }
      });
      row[bi] = row[bi] ? `${row[bi]} ${c.str}` : c.str;
    }
    out.push(row);
  }
  return out;
}
