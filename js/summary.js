// Month summary (pure, no DOM): credit cards, regular vs daily spending, this month and next.
//
// Cash view: card spends are paid when the card bill is due, so "Daily spend" in the month
// ledger counts only bank / UPI / cash spends, and cards show up as "Card bills".

import { balancesNow } from './ledger.js';

const DAY = 86400000;
const ym = (iso) => (iso || '').slice(0, 7);
function shift(m, n) {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const onDay = (m, d) => `${m}-${String(Math.min(d, lastDay(m))).padStart(2, '0')}`;
const r2 = (n) => Math.round(n * 100) / 100;
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const near = (a, b, tol = 0.12) => Math.abs(a - b) <= Math.max(1, tol * Math.max(a, b));
export const merchantKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const REGULAR_WORDS = /\b(emi|loan|nach|ach d|ecs|mandate|autopay|auto debit|standing instruction|si\b|sip|systematic|mutual fund|rd\b|recurring deposit|insurance|premium|lic\b|policy|rent|subscription|netflix|spotify|prime|hotstar|youtube premium|icloud|broadband|postpaid)\b/i;
const REGULAR_CATS = new Set(['rent', 'investments', 'subscriptions']);
// Everyday categories: a steady habit (the same fuel top-up) isn't a fixed monthly payment
// unless its text says so (EMI, SIP, ...).
const DAILY_CATS = new Set(['food', 'groceries', 'shopping', 'transport', 'entertainment', 'health', 'cash', 'travel']);

/** Which account a transaction is on, and is it a card? */
function cardIds(accounts) { return new Set(accounts.filter((a) => a.type === 'card').map((a) => a.id)); }

function isSpend(t, catOf) {
  const c = catOf(t.category);
  return t.type === 'debit' && !c.excluded && !c.income;
}

/**
 * Recurring payments for month m: the user's own bills (not card statements) plus repeats found
 * in the entries (same payee, similar amount, in 2 of the 3 months before m; or EMI / SIP / RD /
 * rent / insurance / subscription words seen in an earlier month).
 * Returns [{ key, name, amount, dueDate, status: 'paid'|'due', paid, txns, source, category }].
 */
export function regularItems({ txns, bills, catOf }, m) {
  const items = [];
  const used = new Set();
  const inMonth = txns.filter((t) => ym(t.date) === m && isSpend(t, catOf));
  const matchTxn = (name, amount, pool) => {
    const k = merchantKey(name);
    const words = k.split(' ').filter((w) => w.length >= 3);
    return pool.find((t) => !used.has(t) && near(t.amount, amount, 0.1)
      && (words.some((w) => merchantKey(`${t.merchant} ${t.raw || ''}`).includes(w))));
  };
  // 1. the user's bills
  for (const b of bills || []) {
    if (b.fromStatement || !b.dueDate || !b.amount) continue;
    const day = Number(b.dueDate.slice(8, 10));
    let due = null;
    if (b.repeat === 'monthly' && b.dueDate.slice(0, 7) <= m) due = onDay(m, day);
    else if (b.repeat === 'yearly' && b.dueDate.slice(5, 7) === m.slice(5, 7) && b.dueDate.slice(0, 7) <= m) due = onDay(m, day);
    else if (ym(b.dueDate) === m) due = b.dueDate;
    // a monthly bill marked paid for an earlier month still counts this month
    if (!due && b.repeat === 'monthly' && ym(b.dueDate) > m) due = onDay(m, day);
    if (!due) continue;
    const hit = matchTxn(b.name, b.amount, inMonth);
    if (hit) used.add(hit);
    const paid = !!hit || (b.paid && ym(b.dueDate) === m);
    items.push({ key: `bill:${b.id}`, name: b.name, amount: hit ? hit.amount : b.amount, dueDate: due, status: paid ? 'paid' : 'due', txns: hit ? [hit] : [], source: 'bill', category: b.category || 'bills' });
  }
  // 2. repeats in the entries
  const prev = [shift(m, -1), shift(m, -2), shift(m, -3)];
  const groups = new Map();
  for (const t of txns) {
    if (!isSpend(t, catOf) || !t.merchant || t.merchant === 'ATM withdrawal') continue;
    const mm = ym(t.date);
    if (mm !== m && !prev.includes(mm)) continue;
    const k = merchantKey(t.merchant);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const [k, list] of groups) {
    const earlier = list.filter((t) => prev.includes(ym(t.date)));
    if (!earlier.length) continue;
    const amt = median(earlier.map((t) => t.amount));
    const months = new Set(earlier.filter((t) => near(t.amount, amt)).map((t) => ym(t.date)));
    const wordy = list.some((t) => REGULAR_WORDS.test(`${t.merchant} ${t.raw || ''}`) || REGULAR_CATS.has(t.category));
    const daily = DAILY_CATS.has(list[list.length - 1].category);
    if (daily ? !(wordy && months.size >= 1) : (months.size < 2 && !(wordy && months.size >= 1))) continue;
    if (items.some((i) => i.source === 'bill' && near(i.amount, amt, 0.1) && merchantKey(i.name).split(' ').some((w) => w.length >= 3 && k.includes(w)))) continue;
    const day = median(earlier.map((t) => Number(t.date.slice(8, 10))));
    const hits = list.filter((t) => ym(t.date) === m && !used.has(t) && near(t.amount, amt, 0.15));
    hits.forEach((t) => used.add(t));
    items.push({
      key: `auto:${k}`, name: list[list.length - 1].merchant, amount: hits.length ? r2(hits.reduce((s, t) => s + t.amount, 0)) : amt,
      dueDate: onDay(m, Math.round(day)), status: hits.length ? 'paid' : 'due', txns: hits, source: 'auto', category: list[list.length - 1].category,
    });
  }
  items.sort((a, b) => (a.status === b.status ? a.dueDate.localeCompare(b.dueDate) : a.status === 'due' ? -1 : 1));
  return { items, used };
}

/** Credit cards: last statement (amount, minimum, due date, paid) and spends since then. */
export function cardSummaries({ txns, accounts, bills }) {
  const cards = accounts.filter((a) => a.type === 'card');
  // statement bills whose card isn't an account yet still get a row
  for (const b of bills || []) {
    if (!b.fromStatement) continue;
    const last4 = (b.id.match(/-(\d{4}|x)$/) || [])[1];
    if (!cards.some((c) => c.last4 && c.last4 === last4)) cards.push({ id: `bill:${b.id}`, name: b.name.replace(/ bill$/, ''), last4: last4 === 'x' ? '' : last4, type: 'card', _virtual: true });
  }
  return cards.map((c) => {
    const st = (bills || []).filter((b) => b.fromStatement && ((c.last4 && b.id.endsWith(`-${c.last4}`)) || b.id === c.id.replace(/^bill:/, '')))
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate))[0] || null;
    const stDate = st ? (st.statementDate || isoMinus(st.dueDate, 20)) : null;
    const mine = txns.filter((t) => t.accountId === c.id || (c.last4 && t.last4 === c.last4 && (t.channel === 'card' || t.accountId === c.id || !t.accountId)));
    const after = mine.filter((t) => !stDate || t.date > stDate);
    const payments = after.filter((t) => t.type === 'credit' && (t.category === 'transfer' || /payment|received towards|thank you/i.test(t.raw || t.merchant || '')));
    const spends = after.filter((t) => t.type === 'debit');
    const refunds = after.filter((t) => t.type === 'credit' && !payments.includes(t));
    const paidAmt = r2(payments.reduce((s, t) => s + t.amount, 0));
    const unbilled = r2(spends.reduce((s, t) => s + t.amount, 0) - refunds.reduce((s, t) => s + t.amount, 0));
    let status = null;
    if (st) status = st.paid || paidAmt >= st.amount - 0.5 ? 'paid' : paidAmt > 0 && st.minDue && paidAmt >= st.minDue - 0.5 ? 'part' : 'due';
    return {
      id: c.id, name: c.name, last4: c.last4 || '', unbilled: Math.max(0, unbilled), spends: spends.concat(refunds).sort((a, b) => b.date.localeCompare(a.date)),
      statement: st ? { amount: st.amount, minDue: st.minDue ?? null, dueDate: st.dueDate, statementDate: stDate, status, paidAmt, billId: st.id } : null,
    };
  });
}
function isoMinus(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  return new Date(d.getTime() - days * DAY).toISOString().slice(0, 10);
}

/** Daily (irregular) spending in month m, by category, biggest first. */
export function dailySpending({ txns, catOf }, m, used) {
  const by = new Map();
  for (const t of txns) {
    if (ym(t.date) !== m || !isSpend(t, catOf) || used.has(t)) continue;
    if (!by.has(t.category)) by.set(t.category, []);
    by.get(t.category).push(t);
  }
  return [...by.entries()].map(([id, list]) => ({ id, total: r2(list.reduce((s, t) => s + t.amount, 0)), txns: list.sort((a, b) => b.date.localeCompare(a.date)) }))
    .sort((a, b) => b.total - a.total);
}

function monthCash(data, m, cards, regularKeys = null) {
  const { txns, catOf } = data;
  const cardSet = cardIds(data.accounts);
  const income = r2(txns.filter((t) => ym(t.date) === m && t.type === 'credit' && catOf(t.category).income).reduce((s, t) => s + t.amount, 0));
  const reg = regularItems(data, m);
  const daily = dailySpending(data, m, reg.used);
  // regularKeys: payees known to be regular now, so an early month (with no history of its own)
  // doesn't count the EMI as daily spend when it's used for the average.
  const dailyCash = r2(daily.flatMap((g) => g.txns).filter((t) => !cardSet.has(t.accountId) && t.channel !== 'card'
    && !(regularKeys && regularKeys.has(merchantKey(t.merchant)))).reduce((s, t) => s + t.amount, 0));
  const dailyAll = r2(daily.reduce((s, g) => s + g.total, 0));
  const regPaid = r2(reg.items.filter((i) => i.status === 'paid').reduce((s, i) => s + i.amount, 0));
  const regDue = r2(reg.items.filter((i) => i.status === 'due').reduce((s, i) => s + i.amount, 0));
  const cardBills = cards.filter((c) => c.statement && ym(c.statement.dueDate) === m);
  const cardDue = r2(cardBills.filter((c) => c.statement.status !== 'paid').reduce((s, c) => s + c.statement.amount, 0));
  const cardPaid = r2(cardBills.filter((c) => c.statement.status === 'paid').reduce((s, c) => s + c.statement.amount, 0));
  return { m, income, reg, regPaid, regDue, daily, dailyCash, dailyAll, cardDue, cardPaid };
}

/**
 * Everything the summary screen needs for month m (normally the current month).
 * data: { txns, accounts, bills, catOf }.
 */
export function buildSummary(data, m, today = null) {
  const cards = cardSummaries(data);
  const cur = monthCash(data, m, cards);
  const next = shift(m, 1);
  // Projections: averages of up to 3 earlier months that have entries.
  const regularKeys = new Set(cur.reg.items.flatMap((i) => [i.source === 'auto' ? i.key.slice(5) : '', ...i.txns.map((t) => merchantKey(t.merchant))]).filter(Boolean));
  const hist = [1, 2, 3].map((n) => monthCash(data, shift(m, -n), cards, regularKeys)).filter((x) => x.income || x.dailyCash || x.reg.items.length);
  const avg = (f) => (hist.length ? r2(hist.reduce((s, x) => s + f(x), 0) / hist.length) : 0);
  const nextReg = regularItems(data, next).items.map((i) => ({ ...i, status: 'due', txns: [] }));
  // regular items seen this month but not (yet) predicted for next month: carry them forward
  for (const i of cur.reg.items) {
    if (!nextReg.some((n) => n.key === i.key) && (i.source === 'auto' || i.source === 'bill')) {
      const day = Number(i.dueDate.slice(8, 10));
      if (i.source === 'auto') nextReg.push({ ...i, status: 'due', txns: [], dueDate: onDay(next, day) });
    }
  }
  const unbilled = r2(cards.reduce((s, c) => s + c.unbilled, 0));
  const nextCard = r2(cards.filter((c) => c.statement && ym(c.statement.dueDate) === next && c.statement.status !== 'paid').reduce((s, c) => s + c.statement.amount, 0) + unbilled);
  const nextIn = avg((x) => x.income) || cur.income;
  const nextDaily = avg((x) => x.dailyCash) || cur.dailyCash;
  const nextRegTotal = r2(nextReg.reduce((s, i) => s + i.amount, 0));
  const ledger = {
    current: {
      income: cur.income, regular: r2(cur.regPaid + cur.regDue), regPaid: cur.regPaid, regDue: cur.regDue,
      daily: cur.dailyCash, cards: r2(cur.cardDue + cur.cardPaid), cardDue: cur.cardDue,
    },
    next: { income: nextIn, regular: nextRegTotal, daily: nextDaily, cards: nextCard, projected: true },
  };
  for (const k of ['current', 'next']) { const l = ledger[k]; l.left = r2(l.income - l.regular - l.daily - l.cards); }
  const position = cashPosition(data, m, cur, cards, nextDaily, today);
  return {
    month: m, next, ledger, cards, unbilled, position,
    regular: { items: cur.reg.items, paid: cur.regPaid, due: cur.regDue },
    nextRegular: nextReg,
    daily: { groups: cur.daily, total: cur.dailyAll },
  };
}

/**
 * Where you stand right now: bank balance, what's still to pay this month (regular items and
 * card bills, overdue ones included), and what's left after paying them, and after the usual
 * daily spending for the rest of the month.
 */
function cashPosition(data, m, cur, cards, avgDaily, today) {
  const now = today || new Date().toISOString().slice(0, 10);
  // per account: newest known balance (statement closing or a later "Avl bal") + entries after it
  const banks = balancesNow(data.accounts || [], data.txns || []);
  const balance = banks.length ? r2(banks.reduce((s, b) => s + b.balance, 0)) : null;
  const asOf = banks.map((b) => b.anchor.date).filter(Boolean).sort()[0] || null;
  const dues = [];
  for (const i of cur.reg.items) if (i.status === 'due') dues.push({ name: i.name, amount: i.amount, dueDate: i.dueDate, kind: 'regular', category: i.category });
  const end = `${m}-${String(lastDay(m)).padStart(2, '0')}`;
  for (const c of cards) {
    const st = c.statement;
    if (!st || st.status === 'paid' || st.dueDate > end) continue;
    const left = r2(Math.max(0, st.amount - (st.paidAmt || 0)));
    if (left > 0) dues.push({ name: `${c.name} card bill`, amount: left, dueDate: st.dueDate, kind: 'card', minDue: st.minDue, billId: st.billId });
  }
  dues.forEach((d) => { d.overdue = d.dueDate < now; });
  dues.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const pending = r2(dues.reduce((s, d) => s + d.amount, 0));
  // Daily spending still to come this month, at the usual pace.
  const dim = lastDay(m);
  const daysLeft = ym(now) === m ? Math.max(0, dim - Number(now.slice(8, 10))) : ym(now) < m ? dim : 0;
  const elapsed = dim - daysLeft;
  const pace = avgDaily ? avgDaily / dim : (elapsed ? cur.dailyCash / elapsed : 0);
  const restDaily = r2(pace * daysLeft);
  return {
    balance, asOf, accounts: banks.length, banks, dues, pending,
    afterDues: balance == null ? null : r2(balance - pending),
    restDaily, afterDaily: balance == null ? null : r2(balance - pending - restDaily),
  };
}
