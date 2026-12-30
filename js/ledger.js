// Accounts, duplicates and "balance now" (pure, no DOM, no storage).
//
// - Every statement, SMS and e-mail is tied to an account by bank + last 4 digits
//   (resolveAccount), so a statement and the alerts for the same account land together.
// - The same payment can arrive from a statement, Gmail and SMS with different text
//   (sameTxn / dedupeTxns): one entry is kept and the others' details are merged into it.
// - Balance now, per account (accountBalance): the newest known balance (a statement's closing
//   balance, or an "Avl bal" in a later SMS / e-mail) plus every transaction after it.

const DAY = 86400000;
const r2 = (n) => Math.round(n * 100) / 100;
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const dayDiff = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

export const bankKey = (b) => slug(b).replace(/-?(bank|ltd|limited)$/g, '').replace(/-+$/, '');
const isCard = (type) => type === 'card';

/** Same bank, or one side doesn't know its bank. */
const bankOk = (a, b) => !a || !b || bankKey(a) === bankKey(b);

/**
 * The account a statement / SMS / e-mail belongs to. p: { bank, last4, accountType }.
 * Matches on last 4 digits (and card vs bank), then bank; a statement with no account number
 * goes to the only account at that bank (or the only bank account) when there's just one.
 * Returns { account, created } where account is a new object when nothing matched (or null
 * when there's nothing to go on).
 */
export function resolveAccount(accounts, p) {
  const card = isCard(p.accountType);
  const kindOk = (a) => isCard(a.type) === card;
  if (p.last4) {
    const same = accounts.filter((a) => kindOk(a) && a.last4 === p.last4 && bankOk(a.bank, p.bank));
    const exact = same.find((a) => a.bank && p.bank && bankKey(a.bank) === bankKey(p.bank));
    const hit = exact || (same.length === 1 ? same[0] : null);
    if (hit) return { account: hit, created: false };
    // an account made earlier without its number (e.g. a statement with no account number)
    const bare = accounts.filter((a) => kindOk(a) && !a.last4 && p.bank && a.bank && bankKey(a.bank) === bankKey(p.bank));
    if (bare.length === 1) return { account: bare[0], created: false, fill: true };
  } else {
    if (!p.bank && !p.statement) return { account: null, created: false };
    const pool = accounts.filter((a) => kindOk(a) && a.type !== 'wallet' && a.type !== 'cash');
    const atBank = p.bank ? pool.filter((a) => a.bank && bankKey(a.bank) === bankKey(p.bank)) : [];
    if (atBank.length === 1) return { account: atBank[0], created: false };
    if (p.statement && !p.bank && pool.length === 1) return { account: pool[0], created: false };
    const wallet = p.accountType === 'wallet' && accounts.find((a) => a.type === 'wallet' && bankOk(a.bank, p.bank) && a.bank);
    if (wallet) return { account: wallet, created: false };
    if (!p.bank && !p.statement) return { account: null, created: false };
  }
  const kind = p.accountType || 'bank';
  const id = `${slug(p.bank) || (card ? 'card' : 'acct')}-${p.last4 || kind}`;
  let uniq = id; let n = 2;
  while (accounts.some((a) => a.id === uniq)) uniq = `${id}-${n++}`;
  return {
    account: {
      id: uniq, bank: p.bank || '', last4: p.last4 || '', type: kind,
      name: `${p.bank || (card ? 'Card' : kind === 'wallet' ? 'Wallet' : 'Bank account')}${p.last4 ? ` ••${p.last4}` : kind === 'wallet' && p.bank ? ' wallet' : ''}`,
      balance: null, balanceDate: null,
    },
    created: true,
  };
}

// ---------- duplicates ----------

export const normRef = (r) => String(r || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+/, '');

/** Where an entry came from, for "the same payment from two places". */
export function sourceGroup(t) {
  const s = t.source || '';
  if (s === 'statement') return 'statement';
  if (s === 'gmail') return 'gmail';
  if (s === 'manual' || s === 'csv' || s === 'sample') return s;
  return 'sms'; // shortcut, paste, sms
}
const sourcesOf = (t) => new Set(t.sources && t.sources.length ? t.sources : [sourceGroup(t)]);

/**
 * Do a and b describe the same payment? Same direction and amount, within a day (3 days when
 * the reference numbers match), same account when both know it, and reference numbers that
 * don't disagree. Two entries from the same place are only the same when their reference or
 * text matches, so two real ₹20 teas on one day both stay.
 */
export function sameTxn(a, b) {
  if (a === b || a.type !== b.type || Math.abs(a.amount - b.amount) >= 0.005 || !a.date || !b.date) return false;
  if (a.raw && b.raw && a.raw === b.raw) return dayDiff(a.date, b.date) <= 1;
  const ra = normRef(a.ref); const rb = normRef(b.ref);
  const refSame = ra && rb && (ra === rb || (ra.length >= 6 && rb.length >= 6 && (ra.endsWith(rb) || rb.endsWith(ra))));
  if (ra && rb && !refSame) return false;
  if (dayDiff(a.date, b.date) > (refSame ? 3 : 1)) return false;
  if (a.accountId && b.accountId && a.accountId !== b.accountId) return false;
  if (a.last4 && b.last4 && a.last4 !== b.last4) return false;
  if (refSame) return true;
  const ga = sourcesOf(a); const gb = sourcesOf(b);
  if ([...ga].some((g) => gb.has(g))) return false; // same place, no shared ref: two real payments
  if (ga.has('manual') || gb.has('manual')) return false; // never fold what the user typed
  return true;
}

const RANK = { statement: 0, gmail: 1, sms: 2, csv: 3, sample: 4, manual: 5 };
const rank = (t) => Math.min(...[...sourcesOf(t)].map((g) => RANK[g] ?? 6));
const generic = (m) => !m || /^(payment|money received|upi|neft|imps|transfer)$/i.test(m);

/** Merge b's details into a (the one kept). Returns a. */
export function mergeInto(a, b) {
  const src = sourcesOf(a); sourcesOf(b).forEach((g) => src.add(g));
  a.sources = [...src];
  const ids = new Set([...(a.sourceIds || []), a.sourceId, ...(b.sourceIds || []), b.sourceId].filter(Boolean));
  a.sourceIds = [...ids];
  for (const k of ['ref', 'last4', 'bank', 'channel', 'accountId', 'note']) if (!a[k] && b[k]) a[k] = b[k];
  if (a.balance == null && b.balance != null) { a.balance = b.balance; a.balanceKind = b.balanceKind; }
  // a statement narration names the payee worse than the alert does
  if ((generic(a.merchant) || (a.source === 'statement' && b.merchant && b.source !== 'statement' && !a.userEdited)) && b.merchant) a.merchant = b.merchant;
  if ((!a.category || a.category === 'other') && b.category && b.category !== 'other') a.category = b.category;
  if (b.at && (!a.at || b.at < a.at)) a.at = b.at;
  if (b.raw && b.raw !== a.raw) {
    const alt = (a.alt || []).filter((x) => x !== b.raw);
    alt.push(b.raw.slice(0, 300));
    a.alt = alt.slice(-3);
  }
  delete a.linked;
  return a;
}

/**
 * Fold duplicates in a list. Statement rows win, then Gmail, then SMS. Each kept entry takes
 * at most one entry from each other place. Returns { kept, removed: [entries], changed: Set }.
 */
export function dedupeTxns(txns) {
  const order = txns.slice().sort((a, b) => rank(a) - rank(b) || (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
  const byAmt = new Map();
  const kept = []; const removed = []; const changed = new Set();
  for (const t of order) {
    const k = `${t.type}|${Number(t.amount).toFixed(2)}`;
    const pool = byAmt.get(k) || [];
    const hit = pool.find((o) => sameTxn(o, t));
    if (hit) { mergeInto(hit, t); changed.add(hit); removed.push(t); continue; }
    pool.push(t); byAmt.set(k, pool);
    kept.push(t);
  }
  return { kept, removed, changed };
}

/** For one new entry: the kept entry it duplicates, if any. */
export function findSame(txns, t) {
  let best = null;
  for (const o of txns) {
    if (!sameTxn(o, t)) continue;
    if (!best || rank(o) < rank(best)) best = o;
  }
  return best;
}

// ---------- accounts clean-up ----------

/**
 * Join accounts that are really one (same last 4 and kind, same or unknown bank; or a bare
 * statement account at a bank with exactly one numbered account). Returns
 * { accounts, moved: Map(oldId -> newId), removed: [ids] }.
 */
export function mergeAccounts(accounts) {
  const list = accounts.slice();
  const moved = new Map();
  const keep = [];
  // numbered accounts first so bare ones fold into them
  list.sort((a, b) => (b.last4 ? 1 : 0) - (a.last4 ? 1 : 0) || (b.bank ? 1 : 0) - (a.bank ? 1 : 0));
  for (const a of list) {
    const card = isCard(a.type);
    let into = null;
    if (a.last4) {
      const c = keep.filter((k) => isCard(k.type) === card && k.last4 === a.last4 && bankOk(k.bank, a.bank));
      into = c.find((k) => k.bank && a.bank && bankKey(k.bank) === bankKey(a.bank)) || (c.length === 1 ? c[0] : null);
    } else if (a.bank && a.type !== 'wallet' && a.type !== 'cash') {
      const c = keep.filter((k) => isCard(k.type) === card && k.bank && bankKey(k.bank) === bankKey(a.bank) && k.type !== 'wallet');
      if (c.length === 1) into = c[0];
    }
    if (!into) { keep.push(a); continue; }
    moved.set(a.id, into.id);
    if (!into.bank && a.bank) into.bank = a.bank;
    if ((a.balanceDate || '') > (into.balanceDate || '') && a.balance != null) { into.balance = a.balance; into.balanceDate = a.balanceDate; into.balanceKind = a.balanceKind; into.balanceAt = a.balanceAt; }
    if (a.statement && (!into.statement || (a.statement.to || '') > (into.statement.to || ''))) into.statement = a.statement;
  }
  return { accounts: keep, moved, removed: [...moved.keys()] };
}

// ---------- balance now ----------

const signedAmt = (t) => (t.type === 'credit' ? t.amount : -t.amount);
const inStatement = (t) => sourcesOf(t).has('statement');

/** The last statement row of a day: the one whose balance no other row starts from. */
function lastOfDay(rows) {
  const ends = rows.filter((x) => !rows.some((y) => y !== x && Math.abs(r2(y.balance - signedAmt(y)) - x.balance) < 0.01));
  return ends[ends.length - 1] || rows[rows.length - 1];
}

/**
 * Balance now for one bank / wallet account.
 * Anchor: the newest of (a) the statement's closing balance (whole statement day included),
 * (b) the newest statement row with a running balance, (c) an SMS / e-mail "Avl bal" that
 * isn't part of a statement and is newer. Then add every later entry on the account.
 * Returns null when no balance is known, else
 * { balance, anchor: { kind: 'statement'|'alert'|'account', date, amount, txn? }, later: [txns] }.
 */
export function accountBalance(account, txns) {
  const mine = txns.filter((t) => t.accountId === account.id);
  const cands = [];
  const st = account.statement;
  if (st && st.closing != null && st.to) cands.push({ kind: 'statement', date: st.to, amount: st.closing, from: st.from, wholeDay: true });
  const stRows = mine.filter((t) => inStatement(t) && t.balance != null && t.balanceKind !== 'limit');
  if (stRows.length) {
    const lastDate = stRows.reduce((m, t) => (t.date > m ? t.date : m), '');
    if (!cands.length || lastDate > cands[0].date) {
      const row = lastOfDay(stRows.filter((t) => t.date === lastDate));
      cands.push({ kind: 'statement', date: lastDate, amount: row.balance, wholeDay: true });
    }
  }
  const alerts = mine.filter((t) => !inStatement(t) && t.balance != null && t.balanceKind !== 'limit')
    .sort((a, b) => a.date.localeCompare(b.date) || (a.at || 0) - (b.at || 0) || (a.createdAt || 0) - (b.createdAt || 0));
  const al = alerts[alerts.length - 1];
  if (al) cands.push({ kind: 'alert', date: al.date, amount: al.balance, txn: al, at: al.at || 0 });
  if (!cands.length && account.balance != null && account.balanceKind !== 'limit' && account.balanceDate) {
    cands.push({ kind: 'account', date: account.balanceDate, amount: Number(account.balance), wholeDay: true });
  }
  if (!cands.length) return null;
  // newest wins; on the same day an alert that's not in the statement is newer than it
  cands.sort((a, b) => a.date.localeCompare(b.date) || (a.wholeDay ? 0 : 1) - (b.wholeDay ? 0 : 1));
  const anchor = cands[cands.length - 1];
  const later = mine.filter((t) => {
    if (anchor.txn && t === anchor.txn) return false;
    if (t.date > anchor.date) return true;
    if (t.date < anchor.date) return false;
    // same day as the anchor
    if (anchor.kind === 'statement') return !inStatement(t); // statement taken mid-day: not in it
    if (anchor.kind === 'account') return false;
    return !inStatement(t) && anchor.at && t.at && t.at > anchor.at;
  }).sort((a, b) => a.date.localeCompare(b.date) || (a.at || 0) - (b.at || 0));
  const balance = r2(anchor.amount + later.reduce((s, t) => s + signedAmt(t), 0));
  const { txn, ...rest } = anchor;
  return { balance, anchor: { ...rest, txnId: txn ? txn.id : null, source: txn ? sourceGroup(txn) : 'statement' }, later };
}

/** Balance now across bank / wallet accounts. */
export function balancesNow(accounts, txns) {
  const out = [];
  for (const a of accounts || []) {
    if (a.type === 'card' || a.balanceKind === 'limit' && !a.statement) continue;
    const b = accountBalance(a, txns);
    if (b) out.push({ account: a, ...b });
  }
  return out;
}
