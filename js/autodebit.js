// Auto-debits (pure, no DOM, no storage): payments the bank takes by itself (EMIs, RDs, SIPs,
// insurance premiums, loan / credit-line repayments, standing instructions), when they come
// next, and whether each account holds enough for the ones due before the next income.
//
// Settings (kept by the app in IndexedDB meta, passed in here):
//   prefs.flags   { [itemKey]: true | false }  the user's "auto-debit" toggle, wins over detection
//   prefs.accts   { [itemKey]: accountId }      the account an item is taken from
//   prefs.incomeDay  1..31 or 0                 the user's payday; 0 = work it out from entries

import { regularItems, merchantKey } from './summary.js';
import { balancesNow } from './ledger.js';

const DAY = 86400000;
const r2 = (n) => Math.round(n * 100) / 100;
const ym = (iso) => (iso || '').slice(0, 7);
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
function shift(m, n) {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const onDay = (m, d) => `${m}-${String(Math.min(d, lastDay(m))).padStart(2, '0')}`;
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

/** Words banks use for payments they take by themselves. */
export const AUTO_WORDS = /\b(emi|loan|nach|ach\s?(d|dr|debit)|ecs|e-?mandate|mandate|autopay|auto[\s-]?debit|standing instruction|si\s?(dr|debit)|sip|systematic|rd\b|recurring deposit|insurance|premium|lic\b|policy|credit line|flexi ?pay|repayment|instal+ment)\b/i;

/** Is this regular item an auto-debit? The user's toggle wins, then a bill's own flag, then the words. */
export function isAutoDebit(item, { flags = {}, bills = [], txns = [] } = {}) {
  if (flags[item.key] === true || flags[item.key] === false) return flags[item.key];
  if (item.source === 'bill') {
    const b = bills.find((x) => `bill:${x.id}` === item.key);
    if (b && (b.autoDebit === true || b.autoDebit === false)) return b.autoDebit;
  }
  const text = [item.name, ...(item.txns || []).map((t) => `${t.merchant || ''} ${t.raw || ''}`), ...payeeTxns(item, txns).slice(-3).map((t) => t.raw || '')].join(' ');
  return AUTO_WORDS.test(text) || item.category === 'investments';
}

/** Earlier entries for an item that repeats in the entries (auto:<payee>). */
function payeeTxns(item, txns) {
  if (item.source !== 'auto') return [];
  const k = item.key.slice(5);
  return txns.filter((t) => t.type === 'debit' && t.merchant && merchantKey(t.merchant) === k).sort((a, b) => a.date.localeCompare(b.date));
}

/** Which account an item comes from: the user's choice, a bill's own account, or where it was last paid from. */
export function itemAccount(item, { accts = {}, bills = [], txns = [], accounts = [] } = {}) {
  const ok = (id) => id && accounts.some((a) => a.id === id);
  if (ok(accts[item.key])) return accts[item.key];
  if (item.source === 'bill') {
    const b = bills.find((x) => `bill:${x.id}` === item.key);
    if (b && ok(b.accountId)) return b.accountId;
  }
  const seen = [...(item.txns || []), ...payeeTxns(item, txns)].filter((t) => ok(t.accountId)).sort((a, b) => a.date.localeCompare(b.date));
  return seen.length ? seen[seen.length - 1].accountId : null;
}

/**
 * The next income (salary): the biggest income credit in each recent month gives the usual day
 * and amount. prefs.incomeDay overrides the day. Returns
 * { date, day, amount, detected, received } or null when nothing is known.
 */
export function nextIncome({ txns, catOf }, today, incomeDay = 0) {
  const m = ym(today);
  const inc = txns.filter((t) => t.type === 'credit' && (catOf(t.category).income || /\bsalary|sal cr|payroll\b/i.test(`${t.merchant || ''} ${t.raw || ''}`)));
  const best = new Map();
  for (const t of inc) {
    const k = ym(t.date);
    if (k < shift(m, -4) || k > m) continue;
    if (!best.has(k) || t.amount > best.get(k).amount) best.set(k, t);
  }
  const earlier = [...best.entries()].filter(([k]) => k < m).map(([, t]) => t);
  const userDay = Number(incomeDay) >= 1 && Number(incomeDay) <= 31 ? Math.round(Number(incomeDay)) : 0;
  if (!userDay && !earlier.length) return null;
  const day = userDay || Math.round(median(earlier.map((t) => Number(t.date.slice(8, 10)))));
  const amount = earlier.length ? r2(median(earlier.map((t) => t.amount))) : null;
  const thisMonth = best.get(m);
  // received this month already: a big income credit within a week of the usual day (or after it)
  const received = !!thisMonth && (amount == null || thisMonth.amount >= 0.6 * amount)
    && Number(thisMonth.date.slice(8, 10)) >= day - 7;
  let date = onDay(m, day);
  if (received || date < addDays(today, -3)) date = onDay(shift(m, 1), day);
  else if (date < today) date = today; // a little late: expected any day now
  return { date, day, amount, detected: !userDay, received };
}

/**
 * Auto-debits from (today - 7 days) to today + horizon days, soonest first.
 * data: { txns, bills, accounts, catOf }. prefs: { flags, accts }.
 * Each: { key, name, amount, dueDate, days, soon, late, accountId, account, detected, source }.
 */
export function upcomingAutoDebits(data, today, prefs = {}, { horizon = 45, soonDays = 5 } = {}) {
  const { txns = [], bills = [], accounts = [] } = data;
  const m = ym(today);
  const end = addDays(today, horizon);
  const months = [m];
  while (months[months.length - 1] < ym(end)) months.push(shift(months[months.length - 1], 1));
  const ctx = { flags: prefs.flags || {}, accts: prefs.accts || {}, bills, txns, accounts };
  const out = [];
  const cur = regularItems(data, m).items;
  months.forEach((mm, idx) => {
    const items = idx === 0 ? cur : regularItems(data, mm).items.map((i) => ({ ...i, status: 'due', txns: [] }));
    // payees found repeating this month may lack history in later months: carry them forward
    if (idx > 0) {
      for (const i of cur) {
        if (i.source === 'auto' && !items.some((n) => n.key === i.key)) items.push({ ...i, status: 'due', txns: [], dueDate: onDay(mm, Number(i.dueDate.slice(8, 10))) });
      }
    }
    for (const i of items) {
      if (i.status !== 'due' || i.dueDate > end || i.dueDate < addDays(today, -7)) continue;
      const curItem = cur.find((c) => c.key === i.key) || i; // detection uses this month's evidence
      if (!isAutoDebit(curItem, ctx)) continue;
      const accountId = itemAccount(curItem, ctx);
      const account = accounts.find((a) => a.id === accountId) || null;
      const days = daysBetween(today, i.dueDate);
      out.push({
        key: i.key, name: i.name, amount: r2(i.amount), dueDate: i.dueDate, days,
        soon: days >= 0 && days <= soonDays, late: days < 0,
        accountId, account, source: i.source,
        detected: !(ctx.flags[i.key] === true) && !(i.source === 'bill' && (bills.find((b) => `bill:${b.id}` === i.key) || {}).autoDebit === true),
      });
    }
  });
  const seen = new Set();
  return out.filter((d) => { const k = `${d.key}|${d.dueDate}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amount - a.amount);
}

/**
 * Keep balance: per account, the auto-debits due before the next income (late ones that haven't
 * shown up yet count too) against Balance now. Without a known income, the next 30 days.
 * Returns { until, income, rows: [{ accountId, account, total, count, firstDue, balance, known, short, card }] }.
 */
export function keepBalance(data, debits, today, income) {
  const until = income ? income.date : addDays(today, 30);
  const due = debits.filter((d) => d.dueDate < until);
  const balances = balancesNow(data.accounts || [], data.txns || []);
  const groups = new Map();
  for (const d of due) {
    const k = d.accountId || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const rows = [];
  for (const [k, list] of groups) {
    const account = list[0].account;
    const total = r2(list.reduce((s, d) => s + d.amount, 0));
    const firstDue = list.map((d) => d.dueDate).sort()[0];
    const card = !!account && account.type === 'card';
    const b = k ? balances.find((x) => x.account.id === k) : null;
    const known = !!b;
    const balance = known ? b.balance : null;
    rows.push({
      accountId: k || null, account, total, count: list.length, firstDue,
      payBy: firstDue < today ? today : firstDue,
      balance, known, card, short: known && !card ? r2(Math.max(0, total - balance)) : 0,
    });
  }
  rows.sort((a, b) => (b.short > 0) - (a.short > 0) || a.firstDue.localeCompare(b.firstDue));
  return { until, income, rows };
}
