// Passbook: a personal-finance PWA. All data lives in this browser's IndexedDB.
import * as db from './db.js';
import { parseMessage, splitMessages, isDuplicate, dedupeKey, detectBank } from './parser.js';
import { DEFAULT_CATEGORIES, categorize } from './categories.js';
import { toCSV, parseCSV } from './csv.js';
import * as gmail from './gmail.js';
import { SAMPLE_SMS } from './samples.js';
import { buildSummary } from './summary.js';
import { upcomingAutoDebits, keepBalance, nextIncome, AUTO_WORDS } from './autodebit.js';
import { readStatement, matchExisting, statementRowId, FIELDS, FIELD_LABELS } from './statement.js';
import * as gst from './gmailstmt.js';
import { TOKENS, describeFormat, hintText } from './pwhints.js';
import { resolveAccount, findSame, mergeInto, mergeAccounts, dedupeTxns, sourceGroup } from './ledger.js';

// ---------- state ----------
const S = {
  txns: [], accounts: [], categories: [], rules: [], budgets: [], bills: [],
  view: 'home',
  month: new Date().toISOString().slice(0, 7),
  filter: { q: '', type: 'all', cat: '', account: '' },
  lastGmailSync: 0,
  gmailStmts: [], // statements found in Gmail: { id, attId, filename, sender, from, subject, date, month, status, detail, ... }
  gmailQuery: gmail.DEFAULT_QUERY,
  busy: false,
};
let dupIndex = new Map();

const $ = (sel, el = document) => el.querySelector(sel);
const app = () => $('#view');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const today = () => localISO(new Date());
function localISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => (Math.round(n) === Number(n) ? inr0 : inr2).format(n || 0);
const moneyRound = (n) => inr0.format(Math.round(n || 0));

function fmtDay(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}
function fmtMonth(ym) {
  const d = new Date(`${ym}-01T00:00:00`);
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}
function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(y, m - 1 + n + 1, 0).getDate();
  return localISO(new Date(y, m - 1 + n, Math.min(d, last)));
}
const daysUntil = (iso) => Math.round((new Date(`${iso}T00:00:00`) - new Date(`${today()}T00:00:00`)) / 86400000);

const cat = (id) => S.categories.find((c) => c.id === id) || { id: 'other', name: 'Other', color: '#6B7280' };
const acct = (id) => S.accounts.find((a) => a.id === id);

// ---------- loading ----------
async function load() {
  const [txns, accounts, categories, rules, budgets, bills] = await Promise.all(
    ['txns', 'accounts', 'categories', 'rules', 'budgets', 'bills'].map(db.getAll));
  S.txns = txns; S.accounts = accounts; S.rules = rules; S.budgets = budgets; S.bills = bills;
  if (!categories.length) {
    await db.putMany('categories', DEFAULT_CATEGORIES);
    S.categories = DEFAULT_CATEGORIES.slice();
  } else S.categories = categories;
  S.lastGmailSync = await db.getMeta('lastGmailSync', 0);
  S.gmailQuery = await db.getMeta('gmailQuery', gmail.DEFAULT_QUERY);
  if (gmail.OLD_QUERIES.includes(S.gmailQuery)) S.gmailQuery = gmail.DEFAULT_QUERY;
  S.gmailStmts = await db.getMeta('gmailStatements', []);
  S.auto = { flags: await db.getMeta('autoDebitFlags', {}), accts: await db.getMeta('autoDebitAccounts', {}), incomeDay: await db.getMeta('incomeDay', 0) };
  if ((await db.getMeta('dataVersion', 1)) < 2) await migrate();
  rebuildIndex();
}

/**
 * One-time clean-up (v2): join accounts that are really one (same last 4 digits and bank),
 * tie loose entries to their account, and fold the duplicates the same payment left when it
 * came from a statement, Gmail and SMS.
 */
async function migrate() {
  const m = mergeAccounts(S.accounts);
  S.accounts = m.accounts;
  const touched = new Set();
  for (const t of S.txns) {
    if (t.accountId && m.moved.has(t.accountId)) { t.accountId = m.moved.get(t.accountId); touched.add(t); }
    if (!t.accountId && (t.last4 || t.bank)) {
      const r = resolveAccount(S.accounts, { bank: t.bank, last4: t.last4, accountType: t.channel === 'card' ? 'card' : 'bank' });
      if (r.account && !r.created) { t.accountId = r.account.id; touched.add(t); }
    }
  }
  const d = dedupeTxns(S.txns);
  S.txns = d.kept;
  d.changed.forEach((t) => touched.add(t));
  for (const t of d.removed) touched.delete(t);
  // Before v2 a statement row matching an existing SMS / e-mail wasn't added; that entry is
  // inside the statement, so it mustn't be counted again after the closing balance.
  for (const a of S.accounts) {
    const st = a.statement;
    if (!st || !st.from || !st.to) continue;
    const rows = S.txns.filter((t) => t.accountId === a.id && t.source === 'statement');
    const importedAt = Math.max(0, ...rows.map((t) => t.createdAt || 0));
    for (const t of S.txns) {
      if (t.accountId !== a.id || t.source === 'statement' || t.date < st.from || t.date > st.to) continue;
      if (importedAt && (t.createdAt || 0) > importedAt) continue;
      const src = new Set(t.sources || [sourceGroup(t)]); src.add('statement'); t.sources = [...src]; touched.add(t);
    }
  }
  for (const id of m.removed) await db.del('accounts', id);
  for (const t of d.removed) await db.del('txns', t.id);
  if (S.accounts.length) await db.putMany('accounts', S.accounts);
  if (touched.size) await db.putMany('txns', [...touched]);
  await db.setMeta('dataVersion', 2);
  if (d.removed.length || m.removed.length) console.info(`Passbook clean-up: ${d.removed.length} duplicate entries folded, ${m.removed.length} accounts joined`);
}

function rebuildIndex() {
  dupIndex = new Map();
  for (const t of S.txns) indexTxn(t);
}
function indexTxn(t) {
  const k = dedupeKey(t);
  if (!dupIndex.has(k)) dupIndex.set(k, []);
  dupIndex.get(k).push(t);
  if (t.ref) {
    const rk = `ref:${t.ref}`;
    if (!dupIndex.has(rk)) dupIndex.set(rk, []);
    dupIndex.get(rk).push(t);
  }
}
function findDuplicate(t) {
  const pool = [...(dupIndex.get(dedupeKey(t)) || []), ...(t.ref ? dupIndex.get(`ref:${t.ref}`) || [] : [])];
  const hit = pool.find((o) => isDuplicate(o, t) && (!o.accountId || !t.accountId || o.accountId === t.accountId));
  if (hit) return hit;
  // The same payment from a statement, Gmail and SMS reads differently: match on account,
  // direction, amount, day (±1) and reference number (ledger.js sameTxn).
  return findSame(S.txns, t);
}

// ---------- ingest ----------
/** The account for a message / statement, by last 4 digits + bank (made if new). */
function accountFor(p) {
  const r = resolveAccount(S.accounts, p);
  const a = r.account;
  if (!a) return null;
  if (r.created) { S.accounts.push(a); a._new = true; }
  if (r.fill && p.last4 && !a.last4) {
    a.last4 = p.last4; a._dirty = true;
    if (!/••\d{4}/.test(a.name)) a.name = `${a.name} ••${p.last4}`;
  }
  if (!a.bank && p.bank) { a.bank = p.bank; a._dirty = true; }
  if (p.balance != null && (!a.balanceDate || (p.date || '') >= a.balanceDate)) {
    a.balance = p.balance; a.balanceDate = p.date; a.balanceKind = p.balanceKind; a.balanceAt = p.at || null; a._dirty = true;
  }
  return a;
}

/** Add parsed transactions. Returns {added, dupes}. */
async function ingest(parsed, source) {
  const fresh = [];
  const linked = [];
  let dupes = 0;
  for (const p of parsed) {
    if (!p || !p.amount) continue;
    const t = {
      id: uid(), date: p.date || today(), type: p.type, amount: Math.round(p.amount * 100) / 100,
      merchant: p.merchant || '', last4: p.last4 || '', bank: p.bank || '', channel: p.channel || '',
      ref: p.ref || '', balance: p.balance ?? null, balanceKind: p.balanceKind || null, note: p.note || '',
      raw: (p.raw || '').slice(0, 600), source: p.source || source, sourceId: p.sourceId || '', createdAt: Date.now(),
      // when it happened, as near as we know: the e-mail's time, or now for an SMS just in
      at: p.at || (/^(shortcut|paste|sms)$/.test(p.source || source) && (p.date || today()) === today() ? Date.now() : null),
    };
    const a = p.accountId ? acct(p.accountId) : accountFor({ ...p, date: t.date });
    t.accountId = a ? a.id : '';
    const dup = findDuplicate(t);
    if (dup) {
      mergeInto(dup, t);
      if (!linked.includes(dup)) linked.push(dup);
      dupes++; continue;
    }
    t.category = p.category || categorize(t, S.rules);
    S.txns.push(t);
    indexTxn(t);
    fresh.push(t);
  }
  const touched = S.accounts.filter((a) => a._new || a._dirty);
  touched.forEach((a) => { delete a._new; delete a._dirty; });
  if (touched.length) await db.putMany('accounts', touched);
  if (fresh.length || linked.length) await db.putMany('txns', fresh.concat(linked));
  return { added: fresh.length, dupes, txns: fresh };
}

async function ingestText(text, source) {
  const msgs = splitMessages(text);
  const parsed = msgs.map((m) => parseMessage(m, { date: today() })).filter(Boolean);
  const r = await ingest(parsed, source);
  r.skipped = msgs.length - parsed.length;
  return r;
}

async function ingestStatements(list) {
  let n = 0;
  for (const st of list) {
    if (!st.amountDue || !st.dueDate) continue;
    const id = `card-${(st.bank || 'card').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${st.last4 || 'x'}`;
    const prev = S.bills.find((b) => b.id === id);
    if (prev && prev.dueDate >= st.dueDate && prev.amount === st.amountDue) continue;
    const bill = {
      ...(prev || {}), id, name: `${st.bank || 'Card'}${st.last4 ? ` ••${st.last4}` : ''} bill`,
      amount: st.amountDue, minDue: st.minDue, dueDate: st.dueDate, repeat: 'once', category: 'transfer',
      fromStatement: true, paid: false, statementDate: st.statementDate || st.date || prev?.statementDate || null,
    };
    S.bills = S.bills.filter((b) => b.id !== id).concat(bill);
    await db.put('bills', bill);
    n++;
  }
  return n;
}

const GMAIL_CURRENT = 'pf-gmail-current'; // which e-mail was being read, kept if the app froze or closed

// ---------- URL fragment intake (iOS Shortcut) ----------
function signInReturned(back) {
  if (!back) return;
  S.view = 'more'; render();
  if (back.ok && back.resume === 'gmail-sync') gmailSync(); // carry on with the check that started the sign-in
  else if (!back.ok) toast(back.error.message);
}

async function handleFragment() {
  const h = location.hash.slice(1);
  if (!h) return;
  const back = gmail.consumeRedirect(); // Google's full-page sign-in reply, not an SMS
  if (back) { signInReturned(back); return; }
  // The Shortcut's URL Encode may leave '&', '+' or '=' as they are, so take everything
  // after "sms=" literally instead of splitting it like a query string.
  let text = '';
  const m = h.match(/^(sms|text)=([\s\S]*)$/);
  if (m) {
    try { text = decodeURIComponent(m[2]); } catch { text = m[2]; }
  } else {
    const params = new URLSearchParams(h);
    text = params.get('sms') || params.get('text') || '';
  }
  // Clear the fragment right away so a reload doesn't re-import and the text
  // doesn't linger in history.
  history.replaceState(null, '', location.pathname + location.search);
  if (!text) return;
  const r = await ingestText(text, 'shortcut');
  if (r.added) toast(`Added ${r.added} transaction${r.added > 1 ? 's' : ''} from SMS`);
  else if (r.dupes) toast('Already recorded this one');
  else toast('That message didn’t look like a transaction');
  render();
}

// ---------- summaries ----------
function monthTxns(ym) { return S.txns.filter((t) => t.date.startsWith(ym)); }

function summary(ym) {
  let income = 0; let spend = 0;
  const byCat = new Map();
  for (const t of monthTxns(ym)) {
    const c = cat(t.category);
    if (c.excluded) continue;
    const signed = t.type === 'debit' ? t.amount : -t.amount;
    if (c.income) { income -= signed; continue; }
    spend += signed;
    byCat.set(c.id, (byCat.get(c.id) || 0) + signed);
  }
  return { income, spend, left: income - spend, byCat };
}

// ---------- rendering ----------
function render() {
  document.querySelectorAll('.tabbar [data-view]').forEach((b) => b.setAttribute('aria-current', b.dataset.view === S.view ? 'page' : 'false'));
  const v = { home: viewHome, activity: viewActivity, plan: viewPlan, more: viewMore }[S.view] || viewHome;
  app().innerHTML = standaloneWarning() + v();
  app().querySelectorAll('[data-w]').forEach((el) => { el.style.width = `${el.dataset.w}%`; });
  app().querySelectorAll('[data-color]').forEach((el) => { el.style.setProperty('--c', el.dataset.color); });
  app().dataset.view = S.view;
  if (S.view === 'more') gmail.preload(); // Google sign-in ready before the Check Gmail tap (loads once)
}

function monthBar() {
  const isNow = S.month === today().slice(0, 7);
  return `<div class="monthbar">
    <button class="icon-btn" data-action="month" data-n="-1" aria-label="Previous month">‹</button>
    <h1 class="month-title">${esc(fmtMonth(S.month))}</h1>
    <button class="icon-btn" data-action="month" data-n="1" aria-label="Next month" ${isNow ? 'disabled' : ''}>›</button>
  </div>`;
}

function emptyState() {
  return `<section class="empty" data-testid="get-started">
    <h2>Get your last month</h2>
    <p>Two steps bring in your recent spending and balances. Everything stays on this phone.</p>
    <ol class="steps start-steps">
      <li><b>Connect Gmail.</b> Reads your bank alert e-mails from the last 90 days.
        <button class="btn primary" data-action="go" data-view="more" data-anchor="gmail">Connect Gmail</button></li>
      <li><b>Import a statement</b> for banks that don’t e-mail you. Download last month’s statement (PDF, Excel or CSV) in the bank’s app, then pick it.
        ${stmtPicker('Import statement')}</li>
    </ol>
    <div class="stack">
      <button class="btn" data-action="go" data-view="more" data-anchor="shortcut">Set up the SMS Shortcut (new SMS)</button>
      <button class="btn" data-action="open-add">Paste bank SMS</button>
      <button class="btn ghost" data-action="load-samples">Try it with sample data</button>
    </div>
  </section>`;
}

const STMT_ACCEPT = '.pdf,.csv,.xls,.xlsx,application/pdf,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
function stmtPicker(label, cls = 'btn') {
  return `<label class="${cls} file">${esc(label)}<input type="file" class="stmt-file" data-testid="stmt-file" accept="${STMT_ACCEPT}"></label>`;
}

function viewHome() {
  if (!S.txns.length) return monthBar() + emptyState() + installHint();
  const sm = buildSummary({ txns: S.txns, accounts: S.accounts, bills: S.bills, catOf: cat }, S.month, today());
  const s = summary(S.month);
  const budgets = S.budgets.filter((b) => b.amount > 0).map((b) => ({ ...b, spent: s.byCat.get(b.id) || 0 }))
    .sort((a, b) => b.spent / b.amount - a.spent / a.amount);
  const recent = S.txns.slice().sort(byDateDesc).slice(0, 5);

  return `${monthBar()}
  ${autoDebitBlock()}
  ${positionBlock(sm)}

  ${monthLedger(sm)}
  ${cardsFold(sm)}
  ${regularFold(sm)}
  ${dailyFold(sm)}

  <section class="block">
    <div class="block-head"><h2 class="block-title">Budgets</h2><button class="link" data-action="go" data-view="plan">Edit</button></div>
    ${budgets.length ? `<ul class="budgets">${budgets.map(budgetRow).join('')}</ul>`
      : '<p class="muted">Set a monthly limit for a category in Plan to track it here.</p>'}
  </section>

  <section class="block">
    <div class="block-head"><h2 class="block-title">Latest entries</h2><button class="link" data-action="go" data-view="activity">All</button></div>
    ${ledger(recent, { grouped: false })}
  </section>
  ${installHint()}`;
}

// ---------- auto-debits: what the bank takes by itself, and is the money there ----------
const autoData = () => ({ txns: S.txns, accounts: S.accounts, bills: S.bills, catOf: cat });
const acctName = (a) => (a ? a.name : '');
const dayStub = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return `<time class="ad-stub" datetime="${esc(iso)}"><b>${d.getDate()}</b><span>${esc(d.toLocaleDateString('en-IN', { month: 'short' }))}</span></time>`;
};
const inDays = (n) => (n < 0 ? `${-n} day${n === -1 ? '' : 's'} ago, not seen yet` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

/** Top of Home: the next auto-debits, and whether each account holds enough until the next income. */
function autoDebitBlock() {
  const t = today();
  const up = upcomingAutoDebits(autoData(), t, S.auto);
  if (!up.length) return '';
  const income = nextIncome(autoData(), t, S.auto.incomeDay);
  const kb = keepBalance(autoData(), up, t, income);
  const row = (d) => `<li><button class="ad-row${d.soon ? ' soon' : ''}${d.late ? ' late' : ''}" data-action="auto-edit" data-key="${esc(d.key)}">
      ${dayStub(d.dueDate)}
      <span class="ad-what"><span class="ad-name">${esc(d.name)}</span>
        <span class="ad-from">${d.account ? `from ${esc(acctName(d.account))}` : '<span class="warn-text">account not set</span>'}</span></span>
      <span class="ad-amt"><span class="num">−${moneyRound(d.amount)}</span><span class="ad-when">${esc(inDays(d.days))}</span></span>
    </button></li>`;
  const first = up.slice(0, 4);
  const rest = up.slice(4);
  const untilTxt = income ? `your next income on ${fmtDay(kb.until)}` : `${fmtDay(kb.until)} (30 days; set your payday to be exact)`;
  const kRow = (r) => {
    const name = r.account ? esc(acctName(r.account)) : 'No account set';
    if (!r.account) return `<li class="kb-row unknown"><p class="kb-head">${moneyRound(r.total)} has no account set</p><p class="kb-sub">Tap the item above and choose the account it’s taken from.</p></li>`;
    if (r.card) return `<li class="kb-row ok"><p class="kb-head">${name}</p><p class="kb-sub">${moneyRound(r.total)} is charged to this card; it comes out of the card bill.</p></li>`;
    if (!r.known) return `<li class="kb-row unknown"><p class="kb-head">${name}: balance not known</p><p class="kb-sub">${moneyRound(r.total)} goes out before ${esc(fmtDay(kb.until))}. Import a statement, or let a bank SMS or e-mail with the balance come in.</p></li>`;
    if (r.short > 0) return `<li class="kb-row short" data-testid="kb-short"><p class="kb-head">Add ${moneyRound(r.short)} to ${name} before ${esc(fmtDay(r.payBy))}</p><p class="kb-sub">${moneyRound(r.total)} goes out by auto-debit; balance now ${signed(r.balance)}.</p></li>`;
    return `<li class="kb-row ok"><p class="kb-head">${name} is covered</p><p class="kb-sub">${moneyRound(r.total)} goes out; balance now ${signed(r.balance)}, ${signed(r.balance - r.total)} left after.</p></li>`;
  };
  return `<section class="block autodebits" data-testid="autodebits" aria-labelledby="ad-title">
    <div class="block-head"><h2 class="block-title" id="ad-title">Next auto-debits</h2><span class="small muted">taken by the bank</span></div>
    <ul class="ad-list">${first.map(row).join('')}</ul>
    ${rest.length ? `<details class="ad-more"><summary>${rest.length} more in the next weeks</summary><ul class="ad-list">${rest.map(row).join('')}</ul></details>` : ''}
    <div class="keep" data-testid="keep-balance">
      <h3 class="keep-title">Keep in the account until ${esc(untilTxt)}</h3>
      ${kb.rows.length ? `<ul class="kb-list">${kb.rows.map(kRow).join('')}</ul>` : '<p class="small muted">No auto-debits before then.</p>'}
      <button class="link small" data-action="income-edit">${income ? (income.detected ? `Payday worked out as the ${ordinal(income.day)}. Change` : `Payday: the ${ordinal(income.day)}. Change`) : 'Set your payday'}</button>
    </div>
  </section>`;
}
const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/** One regular payment: is it an auto-debit, and which account is it taken from? */
function autoSheet(key) {
  const t = today();
  const m = t.slice(0, 7);
  const sm = buildSummary({ txns: S.txns, accounts: S.accounts, bills: S.bills, catOf: cat }, m, t);
  const item = [...sm.regular.items, ...sm.nextRegular].find((i) => i.key === key);
  const d = upcomingAutoDebits(autoData(), t, S.auto).find((x) => x.key === key);
  const name = (d || item || {}).name || 'Payment';
  const on = !!d || S.auto.flags[key] === true;
  const accountId = d ? d.accountId : S.auto.accts[key] || '';
  const opts = S.accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === accountId ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  openSheet(`<h2 class="sheet-title">${esc(name)}</h2>
    <form id="auto-form" data-key="${esc(key)}">
      <label class="check"><input type="checkbox" name="auto" ${on ? 'checked' : ''}> The bank takes this automatically (auto-debit)</label>
      <label class="field">Taken from<select name="accountId"><option value="">Not set</option>${opts}</select></label>
      <p class="small muted">Auto-debits show at the top of Home, and Passbook checks the account holds enough for them until your next income. Nothing is sent anywhere.</p>
      <div class="row-btns"><button class="btn primary" type="submit">Save</button></div>
    </form>`);
}

function incomeSheet() {
  const inc = nextIncome(autoData(), today(), 0);
  openSheet(`<h2 class="sheet-title">Payday</h2>
    <form id="income-form">
      <label class="field">Day of the month your salary or main income comes in
        <input name="day" inputmode="numeric" pattern="[0-9]*" maxlength="2" value="${S.auto.incomeDay || ''}" placeholder="${inc ? inc.day : '1'}"></label>
      <p class="small muted">${inc ? `From your entries it looks like the ${ordinal(inc.day)}${inc.amount ? ` (about ${moneyRound(inc.amount)})` : ''}. Leave empty to use that.` : 'No income found in your entries yet.'}</p>
      <div class="row-btns"><button class="btn primary" type="submit">Save</button></div>
    </form>`);
}

/** First thing on Home: balance now, what's still to pay this month, and what's left after. */
function positionBlock(sm) {
  const p = sm.position;
  const known = p.balance != null;
  const rows = p.dues.map((d) => {
    const dd = daysUntil(d.dueDate);
    const when = d.overdue ? `<span class="tag late">${-dd} day${dd === -1 ? '' : 's'} overdue</span>` : `<span class="due-when">${dd === 0 ? 'today' : esc(fmtDay(d.dueDate))}</span>`;
    return `<li class="due-row${d.overdue ? ' overdue' : ''}"><span class="due-name">${esc(d.name)}${when}</span><span class="num">−${moneyRound(d.amount)}</span></li>`;
  }).join('');
  return `<section class="balance-line position" aria-label="Where you stand" data-testid="position">
    <p class="bl-label">Balance now</p>
    ${known ? `<p class="bl-amount plain ${p.balance < 0 ? 'neg' : ''}">${signed(p.balance)}</p>
      <p class="small muted">${p.accounts === 1 ? 'In your bank account' : `Across ${p.accounts} bank accounts`}</p>
      ${p.banks.map(balanceWorking).join('')}`
      : `<p class="bl-unknown">Not known yet</p><p class="small muted">Import a bank statement, or let a bank SMS or e-mail that shows your balance come in.</p>`}
  </section>
  <section class="block dues" data-testid="dues">
    <div class="block-head"><h2 class="block-title">Still to pay in ${esc(monthShort(sm.month))}</h2><span class="num dues-total">${moneyRound(p.pending)}</span></div>
    ${p.dues.length ? `<ul class="due-list">${rows}</ul>` : '<p class="muted">Nothing left to pay this month.</p>'}
    ${known ? `<dl class="after">
      <div class="after-main ${p.afterDues < 0 ? 'neg' : ''}"><dt>Left after these are paid</dt><dd class="num">${signed(p.afterDues)}</dd></div>
      ${p.restDaily > 0 ? `<div class="after-daily ${p.afterDaily < 0 ? 'neg' : ''}"><dt>After usual daily spending<span class="ml-sub">about ${moneyRound(p.restDaily)} more this month</span></dt><dd class="num">≈ ${signed(p.afterDaily)}</dd></div>` : ''}
    </dl>` : ''}
  </section>`;
}

/** How one account's balance now was worked out; tap to see the later entries. */
function balanceWorking(b) {
  const a = b.anchor;
  const from = a.kind === 'statement' ? `statement of ${fmtDay(a.date)}`
    : a.kind === 'alert' ? `${a.source === 'gmail' ? 'e-mail' : 'SMS'} balance on ${fmtDay(a.date)}` : `balance seen on ${fmtDay(a.date)}`;
  const n = b.later.length;
  const line = `from ${from} (${moneyRound(a.amount)}) + ${n} later transaction${n === 1 ? '' : 's'}`;
  return `<details class="bl-how" data-testid="bl-how" data-acct="${esc(b.account.id)}">
    <summary><span class="bl-acct">${esc(b.account.name)}</span> <span class="num">${signed(b.balance)}</span><span class="bl-from">${esc(line)}</span></summary>
    ${n ? ledger(b.later.slice().reverse(), { grouped: false }) : '<p class="small muted">Nothing since then.</p>'}
  </details>`;
}

const monthShort = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long' });
const signed = (n) => (n < 0 ? `−${moneyRound(-n)}` : moneyRound(n));

/** The two-column page: this month in ink, next month pencilled in. */
function monthLedger(sm) {
  const c = sm.ledger.current; const n = sm.ledger.next;
  const row = (label, a, b, cls = '', sub = '') => `<tr class="${cls}"><th scope="row">${label}${sub ? `<span class="ml-sub">${sub}</span>` : ''}</th><td class="num">${a}</td><td class="num proj">${b}</td></tr>`;
  return `<section class="block month-ledger" data-testid="month-ledger">
    <table class="mledger">
      <caption class="sr-only">${esc(monthShort(sm.month))} so far, and ${esc(monthShort(sm.next))} projected</caption>
      <thead><tr><td></td><th scope="col">${esc(monthShort(sm.month))}</th><th scope="col" class="proj">${esc(monthShort(sm.next))}<span class="ml-sub">projected</span></th></tr></thead>
      <tbody>
        ${row('Money in', moneyRound(c.income), `≈ ${moneyRound(n.income)}`, 'in')}
        ${row('Regular payments', moneyRound(c.regular), `≈ ${moneyRound(n.regular)}`, '', c.regDue ? `${moneyRound(c.regDue)} still due` : c.regular ? 'all paid' : '')}
        ${row('Daily spend', moneyRound(c.daily), `≈ ${moneyRound(n.daily)}`, '', 'bank, UPI and cash')}
        ${row('Card bills', moneyRound(c.cards), `≈ ${moneyRound(n.cards)}`, '', c.cardDue ? `${moneyRound(c.cardDue)} still due` : '')}
      </tbody>
      <tfoot>${row('Left', signed(c.left), `≈ ${signed(n.left)}`, c.left < 0 ? 'neg' : '')}</tfoot>
    </table>
    <p class="small muted">Card spends count when the card bill is due. Next month uses your regular payments, the card bills coming up and your average daily spend.</p>
  </section>`;
}

function fold(name, total, body, { testid = '', sub = false, dot = '' } = {}) {
  return `<details class="fold${sub ? ' fold-sub' : ''}"${testid ? ` data-testid="${testid}"` : ''}>
    <summary>${dot ? `<span class="dot" data-color="${esc(dot)}"></span>` : ''}<span class="fold-name">${name}</span><span class="fold-sum">${total}</span></summary>
    <div class="fold-body">${body}</div>
  </details>`;
}

function cardsFold(sm) {
  if (!sm.cards.length) return '';
  const body = sm.cards.map((c) => {
    const st = c.statement;
    const d = st ? daysUntil(st.dueDate) : null;
    const tag = !st ? '' : st.status === 'paid' ? '<span class="tag paid">Paid</span>'
      : st.status === 'part' ? '<span class="tag part">Minimum paid</span>'
      : `<span class="tag ${d < 0 ? 'late' : 'due'}">${d < 0 ? `${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? 'Due today' : `Due in ${d} day${d === 1 ? '' : 's'}`}</span>`;
    const stmt = st ? `<dl class="kv card-kv">
        <dt>Last statement</dt><dd>${esc(money(st.amount))}</dd>
        ${st.minDue != null ? `<dt>Minimum due</dt><dd>${esc(money(st.minDue))}</dd>` : ''}
        <dt>Due date</dt><dd>${esc(fmtDay(st.dueDate))}</dd>
        <dt>Status</dt><dd>${tag}</dd>
      </dl>
      ${st.status !== 'paid' ? `<button class="btn small" data-action="bill-paid" data-id="${esc(st.billId)}">Mark statement paid</button>` : ''}`
      : '<p class="small muted">No statement yet. Card statements arrive with Gmail.</p>';
    const since = st ? `Spent since the statement on ${esc(fmtDay(st.statementDate))}` : 'Spends on this card';
    return fold(`${esc(c.name)}`, `<span class="fold-k">unbilled</span> ${moneyRound(c.unbilled)}`,
      `${stmt}<h3 class="sub">${since}</h3>${c.spends.length ? ledger(c.spends, { grouped: false }) : '<p class="small muted">Nothing yet.</p>'}`, { sub: true });
  }).join('');
  return `<section class="block folds">${fold('Credit cards', `<span class="fold-k">unbilled</span> ${moneyRound(sm.unbilled)}`, body, { testid: 'fold-cards' })}</section>`;
}

function regularFold(sm) {
  const items = sm.regular.items;
  const autoKeys = new Set(upcomingAutoDebits(autoData(), today(), S.auto, { horizon: 62 }).map((d) => d.key));
  const rows = items.map((i) => {
    const d = daysUntil(i.dueDate);
    const tag = i.status === 'paid' ? '<span class="tag paid">Paid</span>' : `<span class="tag ${d < 0 ? 'late' : 'due'}">${d < 0 ? 'Overdue' : `Due ${esc(fmtDay(i.dueDate))}`}</span>`;
    const isAuto = autoKeys.has(i.key);
    return `<li class="reg-row"><span class="dot" data-color="${esc(cat(i.category).color)}"></span><span class="reg-name">${esc(i.name)}${i.source === 'auto' ? '<span class="ml-sub">repeats monthly</span>' : ''}<button class="chip${isAuto ? ' on' : ''}" data-action="auto-edit" data-key="${esc(i.key)}" aria-pressed="${isAuto}">${isAuto ? 'Auto-debit' : 'Mark as auto-debit'}</button></span>${tag}<span class="num">${money(i.amount)}</span></li>`;
  }).join('');
  // Header: what's still to pay leads; what's already gone out sits under it.
  const sum = !items.length ? moneyRound(0) : sm.regular.due
    ? `${moneyRound(sm.regular.due)} <span class="fold-k">due</span><small>${moneyRound(sm.regular.paid)} paid</small>`
    : `${moneyRound(sm.regular.paid)} <span class="fold-k">paid</span>`;
  const body = items.length ? `<ul class="reg-list">${rows}</ul><p class="small muted">EMIs, SIPs, RDs, rent, insurance and subscriptions: your bills in Plan, plus payments that repeat each month.</p>`
    : '<p class="small muted">Nothing regular yet. Add rent, EMIs or SIPs as bills in Plan, or they’ll show up here once they repeat for two months.</p>';
  return `<section class="block folds">${fold('Regular payments', sum, body, { testid: 'fold-regular' })}</section>`;
}

function dailyFold(sm) {
  const g = sm.daily.groups;
  const body = g.length ? g.map((x) => fold(esc(cat(x.id).name), moneyRound(x.total), ledger(x.txns, { grouped: false }), { sub: true, dot: cat(x.id).color })).join('')
    : '<p class="small muted">No daily spending this month yet.</p>';
  return `<section class="block folds">${fold('Daily spending', moneyRound(sm.daily.total), body, { testid: 'fold-daily' })}</section>`;
}

function budgetRow(b) {
  const c = cat(b.id);
  const pct = Math.round((b.spent / b.amount) * 100);
  const state = pct >= 100 ? 'over' : pct >= 80 ? 'near' : '';
  return `<li class="budget ${state}">
    <div class="budget-top"><span class="dot" data-color="${esc(c.color)}"></span><span class="bname">${esc(c.name)}</span>
      <span class="num">${moneyRound(b.spent)} <span class="muted">of ${moneyRound(b.amount)}</span></span></div>
    <div class="meter"><span data-w="${Math.min(100, Math.max(0, pct))}"></span></div>
    <p class="budget-note">${pct >= 100 ? `${moneyRound(b.spent - b.amount)} over` : `${moneyRound(b.amount - b.spent)} left`}</p>
  </li>`;
}

const byDateDesc = (a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt;

function ledger(list, { grouped = true } = {}) {
  if (!list.length) return '<p class="muted pad">No entries match.</p>';
  let html = '<div class="ledger" role="list"><div class="ledger-head" aria-hidden="true"><span>Particulars</span><span>Dr</span><span>Cr</span></div>';
  let lastDay = '';
  for (const t of list) {
    if (grouped && t.date !== lastDay) {
      html += `<div class="ledger-day" role="presentation">${esc(fmtDay(t.date))}</div>`;
      lastDay = t.date;
    }
    const c = cat(t.category);
    const a = acct(t.accountId);
    html += `<button class="entry" role="listitem" data-action="edit" data-id="${esc(t.id)}">
      <span class="part"><span class="m">${esc(t.merchant || (t.type === 'credit' ? 'Money received' : 'Payment'))}</span>
        <span class="meta"><span class="dot" data-color="${esc(c.color)}"></span>${esc(c.name)}${a ? ` <span class="sep">/</span> ${esc(a.name)}` : ''}${grouped ? '' : ` <span class="sep">/</span> ${esc(fmtDay(t.date))}`}</span></span>
      <span class="num dr">${t.type === 'debit' ? money(t.amount) : ''}</span>
      <span class="num cr">${t.type === 'credit' ? money(t.amount) : ''}</span>
    </button>`;
  }
  return `${html}</div>`;
}

function filtered() {
  const f = S.filter;
  const q = f.q.trim().toLowerCase();
  return S.txns.filter((t) => {
    if (f.type !== 'all' && t.type !== f.type) return false;
    if (f.cat && t.category !== f.cat) return false;
    if (f.account && t.accountId !== f.account) return false;
    if (!f.q && !f.cat && !f.account && !t.date.startsWith(S.month)) return false;
    if (q) {
      const hay = `${t.merchant} ${t.note} ${cat(t.category).name} ${t.amount} ${t.raw}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort(byDateDesc);
}

function results(list = filtered()) {
  const total = list.reduce((acc, t) => acc + (t.type === 'debit' ? -t.amount : t.amount), 0);
  return `<p class="count muted">${list.length} entr${list.length === 1 ? 'y' : 'ies'}, net ${total < 0 ? '−' : '+'}${moneyRound(Math.abs(total))}</p>${ledger(list)}`;
}

function viewActivity() {
  const f = S.filter;
  const searching = f.q || f.cat || f.account;
  return `${searching ? '<div class="monthbar"><h1 class="month-title">All months</h1></div>' : monthBar()}
  <div class="filters">
    <input type="search" id="q" placeholder="Search merchant, note, amount" value="${esc(f.q)}" autocomplete="off" enterkeyhint="search" aria-label="Search">
    <div class="seg" role="group" aria-label="Type">
      ${[['all', 'All'], ['debit', 'Spent'], ['credit', 'Received']].map(([v, l]) => `<button data-action="ftype" data-v="${v}" aria-pressed="${f.type === v}">${l}</button>`).join('')}
    </div>
    <div class="selects">
      <select id="fcat" aria-label="Category"><option value="">Any category</option>${S.categories.map((c) => `<option value="${esc(c.id)}" ${f.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <select id="facct" aria-label="Account"><option value="">Any account</option>${S.accounts.map((a) => `<option value="${esc(a.id)}" ${f.account === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    </div>
  </div>
  <div id="results">${results()}</div>
  <button class="fab" data-action="open-add" aria-label="Add transactions">+</button>`;
}

function viewPlan() {
  const s = summary(S.month);
  const spendCats = S.categories.filter((c) => !c.income && !c.excluded);
  const bills = S.bills.slice().sort((a, b) => (a.paid - b.paid) || a.dueDate.localeCompare(b.dueDate));
  return `<div class="monthbar"><h1 class="month-title">Plan</h1></div>
  <section class="block">
    <h2 class="block-title">Monthly budgets</h2>
    <p class="muted">Leave blank for no limit. Spent figures are for ${esc(fmtMonth(S.month))}.</p>
    <ul class="budget-edit">${spendCats.map((c) => {
      const b = S.budgets.find((x) => x.id === c.id);
      return `<li><label for="b-${esc(c.id)}"><span class="dot" data-color="${esc(c.color)}"></span>${esc(c.name)}
        <span class="muted small">${moneyRound(s.byCat.get(c.id) || 0)} spent</span></label>
        <input id="b-${esc(c.id)}" class="budget-input" data-id="${esc(c.id)}" inputmode="numeric" pattern="[0-9]*" placeholder="No limit" value="${b && b.amount ? b.amount : ''}"></li>`;
    }).join('')}</ul>
  </section>
  <section class="block">
    <div class="block-head"><h2 class="block-title">Bills and reminders</h2><button class="link" data-action="bill-new">Add bill</button></div>
    ${bills.length ? `<ul class="bills">${bills.map((b) => `<li class="bill ${b.paid ? 'paid' : daysUntil(b.dueDate) < 0 ? 'overdue' : ''}">
      <button class="bill-open" data-action="bill-edit" data-id="${esc(b.id)}"><p class="bill-name">${esc(b.name)}</p>
      <p class="bill-when">${b.paid ? 'Paid' : esc(fmtDay(b.dueDate))} · ${esc({ monthly: 'every month', yearly: 'every year', once: 'one time' }[b.repeat] || '')}</p></button>
      <span class="num">${money(b.amount)}</span>
      ${b.paid ? '' : `<button class="btn small" data-action="bill-paid" data-id="${esc(b.id)}">Mark paid</button>`}
    </li>`).join('')}</ul>` : '<p class="muted">Add rent, SIPs, phone and card bills to get reminders on the Home screen. Card statements found in Gmail appear here automatically.</p>'}
  </section>`;
}

function viewMore() {
  const hasId = !!gmail.clientId();
  const base = `${location.origin}${location.pathname}`;
  const sync = S.lastGmailSync ? `Last checked ${new Date(S.lastGmailSync * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not checked yet';
  return `<div class="monthbar"><h1 class="month-title">More</h1></div>
  <section class="block" id="gmail">
    <h2 class="block-title">Gmail</h2>
    ${hasId ? `<p class="muted">Reads bank alert e-mails and card statements on this phone. Google only sees the sign-in and the read request.</p>
      <p class="small muted">${esc(sync)}</p>
      ${gmailStalled()}
      <div class="row-btns"><button class="btn primary" data-action="gmail-sync" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Checking…' : 'Check Gmail'}</button>
      ${gmail.isSignedIn() ? '<button class="btn" data-action="gmail-signout">Disconnect</button>' : ''}</div>
      <p class="small muted debug-line" id="gmail-status" aria-live="polite"></p>
      <details><summary>Search used</summary><textarea id="gq" rows="3" aria-label="Gmail search">${esc(S.gmailQuery)}</textarea>
      <button class="btn small" data-action="gmail-query">Save search</button> <button class="btn small ghost" data-action="gmail-query-reset">Reset</button></details>`
      : '<p class="muted">Gmail isn’t set up yet. Put your own Google client ID in <code>config.js</code> — SETUP.md walks through it in about ten minutes.</p>'}
  </section>

  ${hasId ? stmtPasswordsBlock() : ''}

  <section class="block" id="shortcut">
    <h2 class="block-title">Bank SMS automation</h2>
    <p class="muted">For banks that don’t email every transaction. One Shortcut passes each SMS that mentions an amount to Passbook, which keeps only real transactions. OTPs and other messages are ignored.</p>
    <a class="btn primary" href="shortcuts/Passbook-SMS.shortcut" download="Passbook-SMS.shortcut" data-testid="get-shortcut">Get the Shortcut</a>
    <p class="small muted">When Shortcuts asks for your Passbook address, paste this:</p>
    <div class="copyline"><code id="sc-url">${esc(base)}</code><button class="btn small" data-action="copy" data-target="sc-url">Copy</button></div>
    <ol class="steps">
      <li>Tap <b>Get the Shortcut</b>, then <b>Add Shortcut</b>, and paste the address above when asked.</li>
      <li>Test it: in Shortcuts tap <b>Passbook SMS</b>, paste a bank SMS, tap <b>Done</b>. Safari should open Passbook and add it.</li>
      <li>In Shortcuts open <b>Automation</b>, tap <b>+</b>, then <b>Message</b>. Leave Sender and Message Contains empty. Choose <b>Run Immediately</b>, tap <b>Next</b>, pick <b>Passbook SMS</b>.</li>
    </ol>
    <p class="small muted">Safari can only open while the iPhone is unlocked. SMS that arrive while it’s locked may not reach Passbook; paste those with <b>+</b>.</p>
    <p class="small muted">The message travels after the # in the link, so it never reaches any server, not even the one hosting this app.</p>
  </section>

  <section class="block">
    <h2 class="block-title">Accounts</h2>
    ${S.accounts.length ? `<ul class="accounts">${S.accounts.map((a) => `<li><button class="acct" data-action="acct-edit" data-id="${esc(a.id)}">
      <span><span class="bill-name">${esc(a.name)}</span><span class="small muted">${esc({ bank: 'Bank account', card: 'Card', wallet: 'Wallet', cash: 'Cash' }[a.type] || '')}</span></span>
      <span class="num">${a.balance != null ? `${esc(a.balanceKind === 'limit' ? 'Limit ' : '')}${money(a.balance)}` : ''}</span></button></li>`).join('')}</ul>`
      : '<p class="muted">Accounts appear as messages come in.</p>'}
  </section>

  <section class="block">
    <h2 class="block-title">Category rules</h2>
    ${S.rules.length ? `<ul class="rules">${S.rules.map((r) => `<li><span>“${esc(r.match)}” goes to ${esc(cat(r.category).name)}</span>
      <button class="link danger" data-action="rule-del" data-id="${esc(r.id)}">Remove</button></li>`).join('')}</ul>`
      : '<p class="muted">When you change a category you can tick “Always for this merchant” to make a rule.</p>'}
  </section>

  <section class="block" id="statement">
    <h2 class="block-title">Bank statement</h2>
    <p class="muted">For past months, or banks that don’t e-mail every payment. Download a statement in your bank’s app or netbanking (PDF, Excel or CSV), save it to Files, then pick it here. It’s read on this phone only.</p>
    ${stmtPicker('Import statement', 'btn primary')}
    <p class="small muted">Password-protected PDF? Passbook asks for the password (your bank’s e-mail says what it is) and doesn’t keep it.</p>
  </section>

  <section class="block">
    <h2 class="block-title">Backup</h2>
    <p class="muted">Your data is only on this phone. Save a backup to Files now and then.</p>
    <div class="row-btns"><button class="btn" data-action="export-json">Save backup (JSON)</button><button class="btn" data-action="export-csv">Export CSV</button></div>
    <label class="btn file">Restore or import<input type="file" id="import-file" accept=".json,.csv,application/json,text/csv"></label>
  </section>

  <section class="block">
    <h2 class="block-title">Privacy</h2>
    <p class="muted">No accounts, no analytics, no server. Data is kept in this browser’s storage; deleting the app from the Home Screen deletes it.</p>
    ${S.txns.some((t) => t.source === 'sample') ? '<button class="btn" data-action="clear-samples">Remove sample data</button>' : ''}
    <button class="btn danger" data-action="erase">Erase everything on this phone</button>
  </section>`;
}

function gmailStalled() {
  if (S.busy) return '';
  let c = null;
  try { c = JSON.parse(localStorage.getItem(GMAIL_CURRENT) || 'null'); } catch {}
  if (!c) return '';
  return `<p class="small hint warn" data-testid="gmail-stalled">The last Gmail check stopped while reading an e-mail from ${esc(c.from)} (“${esc(c.subject)}”, id ${esc(c.id)}). Checking again skips e-mails already saved.</p>`;
}

function installHint() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (!ios) return '';
  // The SMS Shortcut opens links in Safari, and a Home Screen web app keeps its own separate
  // storage on iPhone. So Passbook should always run in Safari; the Home Screen icon should
  // just open Safari ("Open as Web App" off).
  if (standalone) return '';
  return `<aside class="hint"><b>Add a Home Screen icon:</b> tap Share, then Add to Home Screen. Switch <b>Open as Web App</b> off so the icon opens Safari. That way the app and the SMS Shortcut share the same data. It works offline too.</aside>`;
}

function isStandalone() {
  return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

function standaloneWarning() {
  if (!isStandalone() || !/iphone|ipad|ipod/i.test(navigator.userAgent)) return '';
  return `<aside class="hint warn" data-testid="standalone-warning"><b>Use Passbook in Safari.</b> This copy opened as a separate web app, which keeps its own data, so SMS sent by the Shortcut won’t show up here. Delete this icon, open the address in Safari, tap Share, then Add to Home Screen, and switch <b>Open as Web App</b> off. If you already added data here, save a backup in More first and restore it in Safari.</aside>`;
}

// ---------- sheets ----------
const sheet = () => $('#sheet');
function openSheet(html, onReady) {
  const d = sheet();
  $('#sheet-body').innerHTML = html;
  $('#sheet-body').querySelectorAll('[data-color]').forEach((el) => el.style.setProperty('--c', el.dataset.color));
  if (!d.open) d.showModal();
  onReady && onReady(d);
}
const closeSheet = () => sheet().open && sheet().close();

function addSheet() {
  openSheet(`<h2 class="sheet-title">Add transactions</h2>
    <div class="seg" role="tablist"><button role="tab" data-action="add-tab" data-v="paste" aria-pressed="true">Paste SMS</button><button role="tab" data-action="add-tab" data-v="manual" aria-pressed="false">Enter by hand</button></div>
    <div id="add-paste">
      <label for="paste" class="small muted">Paste one or more bank messages. Separate them with a blank line.</label>
      <textarea id="paste" rows="7" placeholder="Sent Rs.450.00 From HDFC Bank A/C *1234 To SWIGGY On 14/12/24 …"></textarea>
      <div class="row-btns"><button class="btn primary" data-action="paste-add">Add</button>
      ${navigator.clipboard && navigator.clipboard.readText ? '<button class="btn" data-action="paste-clip">Paste from clipboard</button>' : ''}</div>
      <p id="paste-out" class="small" aria-live="polite"></p>
    </div>
    <form id="add-manual" hidden>${txnFields({ type: 'debit', date: today(), category: 'other' })}
      <div class="row-btns"><button class="btn primary" type="submit">Save</button></div></form>`);
}

function txnFields(t) {
  return `<div class="seg" role="group" aria-label="Type">
      <label><input type="radio" name="type" value="debit" ${t.type === 'debit' ? 'checked' : ''}><span>Spent</span></label>
      <label><input type="radio" name="type" value="credit" ${t.type === 'credit' ? 'checked' : ''}><span>Received</span></label></div>
    <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required value="${t.amount ?? ''}" placeholder="0"></label>
    <label class="field">Merchant or person<input name="merchant" value="${esc(t.merchant || '')}" autocomplete="off"></label>
    <label class="field">Date<input name="date" type="date" required value="${esc(t.date)}"></label>
    <label class="field">Category<select name="category">${S.categories.map((c) => `<option value="${esc(c.id)}" ${t.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="field">Account<select name="accountId"><option value="">None</option>${S.accounts.map((a) => `<option value="${esc(a.id)}" ${t.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <label class="field">Note<input name="note" value="${esc(t.note || '')}"></label>`;
}

function editSheet(id) {
  const t = S.txns.find((x) => x.id === id);
  if (!t) return;
  openSheet(`<h2 class="sheet-title">${esc(t.merchant || 'Transaction')}</h2>
    <form id="edit-form" data-id="${esc(t.id)}">${txnFields(t)}
      ${t.merchant ? `<label class="check"><input type="checkbox" name="always"> Always use this category for “${esc(t.merchant)}”</label>` : ''}
      ${t.raw ? `<details><summary>Original message</summary><p class="raw">${esc(t.raw)}</p></details>` : ''}
      <div class="row-btns"><button class="btn primary" type="submit">Save</button>
      <button class="btn danger" type="button" data-action="txn-del" data-id="${esc(t.id)}">Delete</button></div>
    </form>`);
}

function billSheet(id) {
  const b = S.bills.find((x) => x.id === id) || { id: '', name: '', amount: '', dueDate: today(), repeat: 'monthly', category: 'bills' };
  const autoOn = b.id ? upcomingAutoDebits(autoData(), today(), S.auto, { horizon: 400 }).some((d) => d.key === `bill:${b.id}`) : false;
  openSheet(`<h2 class="sheet-title">${b.id ? 'Edit bill' : 'New bill'}</h2>
    <form id="bill-form" data-id="${esc(b.id)}">
      <label class="field">Name<input name="name" required value="${esc(b.name)}" placeholder="Rent, phone, SIP…"></label>
      <label class="field">Amount (₹)<input name="amount" inputmode="decimal" required value="${b.amount}"></label>
      <label class="field">Next due date<input name="dueDate" type="date" required value="${esc(b.dueDate)}"></label>
      <label class="field">Repeats<select name="repeat">${[['monthly', 'Every month'], ['yearly', 'Every year'], ['once', 'One time']].map(([v, l]) => `<option value="${v}" ${b.repeat === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" name="autoDebit" ${autoOn ? 'checked' : ''} ${b.id ? 'data-touched="1"' : ''}> The bank takes this automatically (auto-debit)</label>
      <label class="field">Taken from<select name="accountId"><option value="">Not set</option>${S.accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === b.accountId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <div class="row-btns"><button class="btn primary" type="submit">Save</button>
      ${b.id ? `<button class="btn danger" type="button" data-action="bill-del" data-id="${esc(b.id)}">Delete</button>` : ''}</div>
    </form>`);
}

function acctSheet(id) {
  const a = acct(id);
  if (!a) return;
  openSheet(`<h2 class="sheet-title">Account</h2>
    <form id="acct-form" data-id="${esc(a.id)}">
      <label class="field">Name<input name="name" required value="${esc(a.name)}"></label>
      <label class="field">Type<select name="type">${[['bank', 'Bank account'], ['card', 'Card'], ['wallet', 'Wallet'], ['cash', 'Cash']].map(([v, l]) => `<option value="${v}" ${a.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <p class="small muted">${a.balance != null ? `Last ${a.balanceKind === 'limit' ? 'available limit' : 'balance'} seen: ${money(a.balance)} on ${esc(fmtDay(a.balanceDate))}` : 'No balance seen in messages yet.'}</p>
      <div class="row-btns"><button class="btn primary" type="submit">Save</button></div>
    </form>`);
}

// ---------- bank statement import ----------
let STMT = null; // { file, rows, result } while a statement is being imported; the password is never kept

const fmtShort = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

async function startStatement(file, password) {
  STMT = { file };
  openSheet(`<h2 class="sheet-title">Reading statement…</h2><p class="muted">${esc(file.name)}</p>`);
  let rows;
  try {
    const m = await import('./stmtfile.js');
    rows = await m.fileToRows(file, password);
  } catch (e) {
    if (e && e.name === 'NeedPassword') { passwordSheet(e.wrong); return; }
    openSheet(`<h2 class="sheet-title">Couldn’t read that file</h2><p>${esc(e && e.message ? e.message : 'Unknown error')}</p>
      <p class="small muted">Statements in PDF (with text), Excel (.xls, .xlsx) or CSV work.</p>
      <div class="row-btns"><button class="btn" data-action="close-sheet">Close</button></div>`);
    return;
  }
  STMT.rows = rows;
  const r = readStatement(rows, { fileName: file.name });
  if (!r.ok) { mapSheet(); return; }
  previewStatement(r);
}

function passwordSheet(wrong) {
  openSheet(`<h2 class="sheet-title">PDF password</h2>
    <form id="stmt-pw-form" autocomplete="off">
      <p class="muted">This statement is locked. Your bank’s e-mail says what the password is (often part of your name and date of birth, or your customer ID).</p>
      ${wrong ? '<p class="warn-text" role="alert">That password didn’t work. Try again.</p>' : ''}
      <label for="stmt-pw" class="small muted">Password (used once, not saved)</label>
      <input id="stmt-pw" name="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required>
      <div class="row-btns"><button class="btn primary" type="submit">Open</button><button class="btn" type="button" data-action="close-sheet">Cancel</button></div>
    </form>`, () => { const i = $('#stmt-pw'); i && i.focus(); });
}

const colName = (i) => (i < 26 ? String.fromCharCode(65 + i) : `C${i + 1}`);
const cellText = (v) => (v instanceof Date ? localISO(v) : String(v ?? '').trim());

/** Let the user say which column is which, when the headers weren't recognised. */
function mapSheet(headerIndex) {
  const rows = STMT.rows || [];
  const cands = [];
  for (let i = 0; i < Math.min(rows.length, 60); i++) if ((rows[i] || []).filter((c) => cellText(c)).length >= 3) cands.push(i);
  if (!cands.length) {
    openSheet(`<h2 class="sheet-title">No table found</h2><p>Passbook couldn’t find a table of transactions in this file. Try the Excel or CSV download instead.</p><div class="row-btns"><button class="btn" data-action="close-sheet">Close</button></div>`);
    return;
  }
  const h = headerIndex ?? cands[0];
  const head = rows[h] || [];
  const width = Math.max(...rows.slice(h, h + 20).map((r) => (r || []).length));
  const opts = (sel) => `<option value="">—</option>${Array.from({ length: width }, (_, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(colName(i))}: ${esc(cellText(head[i]).slice(0, 24) || '(blank)')}</option>`).join('')}`;
  const sample = rows.slice(h + 1, h + 4).map((r) => `<tr>${Array.from({ length: width }, (_, i) => `<td>${esc(cellText((r || [])[i]).slice(0, 18))}</td>`).join('')}</tr>`).join('');
  const fields = ['date', 'narration', 'debit', 'credit', 'amount', 'drcr', 'balance'];
  openSheet(`<h2 class="sheet-title">Which column is which?</h2>
    <form id="stmt-map-form" data-h="${h}">
      <p class="muted">Passbook didn’t recognise this bank’s layout. Pick the header row, then the columns. Use Withdrawal and Deposit, or one Amount column.</p>
      <label for="stmt-hdr" class="small muted">Header row</label>
      <select id="stmt-hdr">${cands.map((i) => `<option value="${i}" ${i === h ? 'selected' : ''}>Row ${i + 1}: ${esc((rows[i] || []).map(cellText).filter(Boolean).join(' | ').slice(0, 50))}</option>`).join('')}</select>
      <div class="table-scroll"><table class="mini"><tr>${Array.from({ length: width }, (_, i) => `<th>${esc(colName(i))}</th>`).join('')}</tr>${sample}</table></div>
      ${fields.map((f) => `<label class="small muted" for="map-${f}">${esc(FIELD_LABELS[f])}</label><select id="map-${f}" name="${f}">${opts(null)}</select>`).join('')}
      <div class="row-btns"><button class="btn primary" type="submit">Continue</button><button class="btn" type="button" data-action="close-sheet">Cancel</button></div>
    </form>`);
}

const idsOf = (t) => [t.sourceId, ...(t.sourceIds || [])].filter(Boolean);

function statementPlan(r, last4) {
  const have = new Set(S.txns.flatMap(idsOf));
  const skip = matchExisting(r.txns, S.txns.filter((t) => !(t.sources || []).includes('statement')), last4);
  const repeat = r.txns.filter((t) => have.has(statementRowId(t, last4)));
  const fresh = r.txns.filter((t) => !have.has(statementRowId(t, last4)));
  const matched = r.txns.filter((t, i) => skip.has(i) && !repeat.includes(t)).length;
  return { fresh, repeat: repeat.length, matched, newCount: fresh.length - matched, already: repeat.length + matched };
}

/** Bank accounts a statement could belong to, the likely one first. */
function statementAccountChoice(r, last4) {
  const res = resolveAccount(S.accounts, { bank: r.bank, last4, accountType: r.accountType || 'bank', statement: true });
  return res.account && !res.created ? res.account.id : '';
}

function previewStatement(r) {
  STMT.result = r;
  const plan = statementPlan(r, r.last4);
  const name = `${r.bank || 'Bank account'}${r.last4 ? ` ••${r.last4}` : ''}`;
  const list = plan.fresh.slice(0, 8).map((t) => `<li><span>${esc(fmtShort(t.date))} · ${esc(t.merchant || t.narration.slice(0, 30))}</span><b class="${t.type}">${t.type === 'credit' ? '+' : '−'}${esc(money(t.amount))}</b></li>`).join('');
  const guess = statementAccountChoice(r, r.last4);
  const banks = S.accounts.filter((a) => a.type !== 'card');
  openSheet(`<h2 class="sheet-title">${esc(name)}</h2>
    <form id="stmt-import-form" data-testid="stmt-preview">
      <p class="muted">${esc(fmtShort(r.from))} to ${esc(fmtShort(r.to))}</p>
      <dl class="kv">
        ${r.opening != null ? `<dt>Opening balance</dt><dd>${esc(money(r.opening))}</dd>` : ''}
        ${r.closing != null ? `<dt>Closing balance</dt><dd>${esc(money(r.closing))}</dd>` : ''}
        <dt>Money out</dt><dd>${esc(money(r.debits))}</dd>
        <dt>Money in</dt><dd>${esc(money(r.credits))}</dd>
      </dl>
      <p data-testid="stmt-counts"><b>${plan.newCount}</b> new transaction${plan.newCount === 1 ? '' : 's'}${plan.already ? `; ${plan.already} already in Passbook (from Gmail, SMS or an earlier import) won’t be counted twice` : ''}.</p>
      ${banks.length ? `<label for="stmt-acct" class="small muted">Account</label><select id="stmt-acct" name="acct" data-testid="stmt-acct">
        ${banks.map((a) => `<option value="${esc(a.id)}" ${a.id === guess ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        <option value="" ${guess ? '' : 'selected'}>A new account</option></select>` : ''}
      ${r.last4 ? '' : `<label for="stmt-last4" class="small muted">Last 4 digits of the account number (helps match SMS and e-mails)</label><input id="stmt-last4" name="last4" inputmode="numeric" maxlength="4" pattern="\\d{4}">`}
      <ul class="mini-list">${list}</ul>${plan.fresh.length > 8 ? `<p class="small muted">and ${plan.fresh.length - 8} more</p>` : ''}
      <div class="row-btns"><button class="btn primary" type="submit" ${plan.fresh.length || r.closing != null ? '' : 'disabled'}>Import</button><button class="btn" type="button" data-action="stmt-map">Columns look wrong?</button></div>
    </form>`);
}

/**
 * Save a read statement: its rows (each SMS / e-mail entry for the same payment is folded
 * into the statement row), and its closing balance and dates on the account, which "Balance
 * now" starts from. opts: { last4, accountId }. Returns { added, merged, already, account }.
 */
async function applyStatement(r, opts = {}) {
  const last4 = /^\d{4}$/.test(opts.last4 || '') ? opts.last4 : r.last4;
  const plan = statementPlan(r, last4);
  let a = opts.accountId ? acct(opts.accountId) : null;
  if (!a && opts.accountId !== '') {
    const res = resolveAccount(S.accounts, { bank: r.bank, last4, accountType: r.accountType || 'bank', statement: true });
    if (res.account && !res.created) a = res.account;
  }
  if (!a) a = accountFor({ bank: r.bank, last4, accountType: r.accountType || 'bank', statement: true });
  if (a && last4 && !a.last4) { a.last4 = last4; if (!/••\d{4}/.test(a.name)) a.name = `${a.name} ••${last4}`; }
  if (a && !a.bank && r.bank) a.bank = r.bank;
  if (a && a.type !== 'card') {
    if (r.closing != null && (!a.balanceDate || r.to >= a.balanceDate)) {
      a.balance = r.closing; a.balanceDate = r.to; a.balanceKind = 'balance';
    }
    if (!a.statement || r.to >= (a.statement.to || '')) a.statement = { from: r.from, to: r.to, opening: r.opening, closing: r.closing, importedAt: Date.now() };
  }
  const out = plan.fresh.map((x) => {
    const t = {
      id: uid(), date: x.date, type: x.type, amount: Math.round(x.amount * 100) / 100, merchant: x.merchant || '',
      last4: last4 || '', bank: r.bank || '', channel: r.accountType === 'card' ? 'card' : '', ref: x.ref || '', balance: x.balance ?? null, note: '',
      raw: x.narration.slice(0, 600), source: 'statement', sources: ['statement'], sourceId: statementRowId(x, last4), createdAt: Date.now(),
      accountId: a ? a.id : '',
    };
    t.category = categorize(t, S.rules);
    return t;
  });
  // fold the SMS / e-mail copies of these payments into the statement rows
  const gone = []; const changed = [];
  const others = S.txns.filter((t) => !(t.sources || [sourceGroup(t)]).includes('statement'));
  for (const t of out) {
    const hit = others.find((o) => !gone.includes(o) && findSame([o], t));
    if (hit) { mergeInto(t, hit); if (hit.userEdited || hit.category !== 'other') t.category = hit.category; gone.push(hit); }
  }
  // re-imported rows already here: nothing to add
  S.txns = S.txns.filter((t) => !gone.includes(t)).concat(out);
  rebuildIndex();
  if (a) await db.put('accounts', a);
  for (const t of gone) await db.del('txns', t.id);
  if (out.length || changed.length) await db.putMany('txns', out.concat(changed));
  return { added: out.length - gone.length, merged: gone.length, already: plan.repeat, account: a };
}

async function importStatement(v) {
  const r = STMT.result;
  const res = await applyStatement(r, { last4: v.last4, accountId: v.acct });
  STMT = null;
  closeSheet();
  S.view = 'home'; S.month = r.to.slice(0, 7);
  const already = res.merged + res.already;
  toast(`Added ${res.added} from the statement${already ? ` (${already} were already here)` : ''}${r.closing != null ? `. Balance ${money(r.closing)}` : ''}`);
  render();
}

// ---------- actions ----------
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}

function download(name, type, text) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function markBillPaid(id) {
  const b = S.bills.find((x) => x.id === id);
  if (!b) return;
  if (b.repeat === 'monthly') b.dueDate = addMonths(b.dueDate, 1);
  else if (b.repeat === 'yearly') b.dueDate = addMonths(b.dueDate, 12);
  else b.paid = true;
  await db.put('bills', b);
  toast(b.paid ? `${b.name} marked paid` : `${b.name} paid. Next due ${fmtDay(b.dueDate)}`);
  render();
}

// ---------- statements from Gmail ----------
const monthOfIso = (iso) => (iso || '').slice(0, 7);

/**
 * Download one statement PDF from Gmail, unlock it (typed password, saved one, remembered
 * format, the e-mail's hint, common formats) and import it. Updates S.gmailStmts.
 * mail: { id, from, subject, date, body | hint, statement }; att: { attachmentId, filename }.
 */
async function readGmailStatement(mail, att, { password = '', remember = false } = {}) {
  const key = `${mail.id}:${att.attachmentId}`;
  const prev = S.gmailStmts.find((x) => x.key === key);
  const rec = {
    ...(prev || {}), key, id: mail.id, attId: att.attachmentId, filename: att.filename, from: mail.from, sender: gst.senderOf(mail.from),
    subject: String(mail.subject || '').slice(0, 120), date: mail.date, hint: (mail.hint ?? hintText(mail.body)).slice(0, 700),
    last4: (mail.statement && mail.statement.last4) || (prev && prev.last4) || '', checkedAt: Date.now(),
  };
  try {
    const bytes = await gmail.attachment(mail.id, att.attachmentId);
    const sf = await import('./stmtfile.js');
    const res = await gst.unlock({ from: mail.from, subject: mail.subject, body: rec.hint, statement: mail.statement || (rec.last4 ? { last4: rec.last4 } : null) }, bytes, {
      password, accounts: S.accounts.map((a) => a.last4).filter(Boolean), readRows: sf.pdfRowsTrying,
    });
    if (!rec.bank) rec.bank = detectBank(`${mail.subject} ${mail.from}`) || '';
    rec.hintFormats = res.hintFormats; rec.isCard = res.isCard; rec.last4 = rec.last4 || res.last4;
    rec.status = res.status; rec.detail = res.detail || '';
    if (res.status === 'ok') {
      if (res.typed && remember) gst.savePassword(rec.sender, password);
      if (res.format) { gst.setFormat(rec.sender, res.format); rec.format = res.format; }
      const r = readStatement(res.rows, { fileName: att.filename, last4: rec.last4 || undefined });
      if (!r.ok) { rec.status = 'error'; rec.detail = 'Opened, but no table of transactions was found in it.'; }
      else {
        r.accountType = res.isCard ? 'card' : 'bank';
        if (!r.bank) r.bank = detectBank(`${mail.subject} ${mail.from}`) || '';
        const out = await applyStatement(r, { last4: rec.last4 || r.last4 });
        Object.assign(rec, { month: monthOfIso(r.to), bank: r.bank || (out.account && out.account.bank) || detectBank(`${mail.subject} ${mail.from}`) || '', added: out.added, merged: out.merged + out.already, closing: res.isCard ? null : r.closing, accountId: out.account ? out.account.id : '' });
        rec.detail = `${out.added} new, ${out.merged + out.already} already here`;
      }
    } else if (res.status === 'password' && password && !res.typed) {
      rec.detail = 'That password didn’t open it.';
    }
  } catch (e) {
    rec.status = 'error'; rec.detail = (e && e.message) || 'Couldn’t download it.';
    if (/sign-in expired/i.test(rec.detail)) rec.status = prev ? prev.status : 'error';
  }
  if (!rec.month) rec.month = monthOfIso(mail.date);
  S.gmailStmts = [rec, ...S.gmailStmts.filter((x) => x.key !== key)].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 60);
  await db.setMeta('gmailStatements', S.gmailStmts);
  return rec;
}

async function retryGmailStatement(key, password, remember) {
  const rec = S.gmailStmts.find((x) => x.key === key);
  if (!rec) return;
  S.busy = true; render();
  try {
    const out = await readGmailStatement({ id: rec.id, from: rec.from, subject: rec.subject, date: rec.date, hint: rec.hint, statement: rec.last4 ? { last4: rec.last4 } : null },
      { attachmentId: rec.attId, filename: rec.filename }, { password, remember });
    toast(out.status === 'ok' ? `Statement read: ${out.detail}` : out.status === 'password' ? 'That password didn’t open it' : out.detail);
  } finally { S.busy = false; render(); }
}

const STMT_STATUS = { ok: ['paid', 'Read OK'], password: ['due', 'Password needed'], error: ['late', 'Couldn’t read'] };

function unlockForm(rec, testid = '') {
  return `<form class="stmt-unlock" data-key="${esc(rec.key)}"${testid ? ` data-testid="${testid}"` : ''} autocomplete="off">
    <label class="small muted" for="pw-${esc(rec.key)}">Password for this statement</label>
    <input id="pw-${esc(rec.key)}" name="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required>
    <label class="check small"><input type="checkbox" name="remember"> Remember for this bank (kept on this phone only)</label>
    <button class="btn small primary" type="submit" ${S.busy ? 'disabled' : ''}>Open</button>
  </form>`;
}

function gmailStatementsList() {
  if (!S.gmailStmts.length) return '';
  return `<h3 class="sub">Statements found in Gmail</h3><ul class="stmt-list" data-testid="gmail-stmts">${S.gmailStmts.map((r) => {
    const [cls, label] = STMT_STATUS[r.status] || STMT_STATUS.error;
    const who = r.bank || r.sender;
    return `<li class="stmt-item" data-status="${esc(r.status)}" data-key="${esc(r.key)}">
      <div class="stmt-top"><span><b>${esc(who)}</b>${r.isCard ? ' card' : ''} · ${esc(r.month ? fmtMonth(r.month) : '')}</span><span class="tag ${cls}">${label}</span></div>
      <p class="small muted stmt-subj">${esc(r.subject)}</p>
      ${r.detail ? `<p class="small muted">${esc(r.detail)}</p>` : ''}
      ${r.status === 'password' ? unlockForm(r, 'stmt-unlock') : ''}
      ${r.status === 'error' ? `<button class="btn small" data-action="stmt-retry" data-key="${esc(r.key)}">Try again</button>` : ''}
    </li>`;
  }).join('')}</ul>`;
}

const cardInput = (c = '') => `<span class="card-in"><input name="card" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" placeholder="1234" aria-label="Card last 4 digits" value="${esc(c)}"><button class="icon-x" type="button" data-action="card-remove" aria-label="Remove card">×</button></span>`;
const FORMAT_LIST = ['NAME4+DDMM', 'name4+DDMM', 'NAME4+DDMMYYYY', 'DDMMYYYY', 'DDMMYY', 'CARD4+DDMM', 'DDMMYYYY+CARD4', 'NAME4+CARD4', 'MOB5+DDMMYY', 'PAN', 'CUSTID'];

/** More → Statement passwords: your details, then per bank its format and a password box. */
function stmtPasswordsBlock() {
  const d = gst.getDetails();
  const formats = gst.getFormats();
  const senders = [];
  for (const r of S.gmailStmts) if (!senders.some((x) => x.sender === r.sender)) senders.push(r); // newest per sender
  const rows = senders.map((r) => {
    const f = formats[r.sender] || (r.hintFormats && r.hintFormats[0]) || '';
    const detected = !formats[r.sender] && f;
    const [cls, label] = STMT_STATUS[r.status] || STMT_STATUS.error;
    return `<li class="sender" data-sender="${esc(r.sender)}"><details ${r.status === 'ok' ? '' : 'open'}>
      <summary class="stmt-top"><span><b>${esc(r.bank || r.sender)}</b>${r.isCard ? ' card' : ''}<span class="small muted sender-addr">${esc(r.sender)}${f ? ` · ${esc(f)}` : ''}</span></span><span class="tag ${cls}">${label}</span></summary>
      <form class="sender-form" data-sender="${esc(r.sender)}" data-key="${esc(r.key)}" autocomplete="off">
        <label class="small muted" for="fmt-${esc(r.key)}">Password format${detected ? ' (read from the bank’s e-mail)' : ''}</label>
        <input id="fmt-${esc(r.key)}" name="format" list="fmt-list" value="${esc(f)}" placeholder="e.g. NAME4+DDMM" autocapitalize="off" spellcheck="false">
        ${f ? `<p class="small muted fmt-say">${esc(describeFormat(f))}</p>` : ''}
        <label class="small muted" for="spw-${esc(r.key)}">Password, to open the latest statement now (optional)</label>
        <input id="spw-${esc(r.key)}" name="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
        <label class="check small"><input type="checkbox" name="remember" ${gst.hasSavedPassword(r.sender) ? 'checked' : ''}> Remember the password for this bank (this phone only)</label>
        <div class="row-btns"><button class="btn small primary" type="submit" ${S.busy ? 'disabled' : ''}>Save and read latest</button>
        ${gst.hasSavedPassword(r.sender) ? `<button class="btn small ghost" type="button" data-action="forget-pw" data-sender="${esc(r.sender)}">Forget saved password</button>` : ''}</div>
      </form></details></li>`;
  }).join('');
  return `<section class="block" id="stmt-passwords" data-testid="stmt-passwords">
    <h2 class="block-title">Statement passwords</h2>
    <p class="muted">Banks lock e-mailed statements with a password made from your details. Fill these in and Passbook works the password out from the bank’s e-mail. They’re saved on this phone only and never sent anywhere.</p>
    <form id="stmt-details-form" autocomplete="off">
      <label class="field">Name (as the bank has it)<input name="name" value="${esc(d.name || '')}" autocapitalize="words" spellcheck="false"></label>
      <label class="field">Date of birth<input name="dob" type="date" value="${esc(d.dob || '')}"></label>
      <fieldset class="field cards-field" data-testid="card-inputs"><legend>Card last 4 digits (one box per card)</legend>
        <div class="card-list">${(d.cards && d.cards.length ? d.cards : ['']).map(cardInput).join('')}</div>
        <button class="btn small ghost" type="button" data-action="card-add">+ Add card</button>
      </fieldset>
      <label class="field">PAN (optional)<input name="pan" value="${esc(d.pan || '')}" autocapitalize="characters" spellcheck="false" maxlength="10"></label>
      <label class="field">Customer ID / CRN (optional)<input name="custId" value="${esc(d.custId || '')}" spellcheck="false"></label>
      <label class="field">Mobile number (optional)<input name="mobile" type="tel" inputmode="numeric" value="${esc(d.mobile || '')}"></label>
      <div class="row-btns"><button class="btn primary" type="submit">Save details</button>
      ${gst.hasDetails(d) ? '<button class="btn ghost" type="button" data-action="forget-details">Forget all</button>' : ''}</div>
    </form>
    <datalist id="fmt-list">${FORMAT_LIST.map((f) => `<option value="${esc(f)}">${esc(describeFormat(f))}</option>`).join('')}</datalist>
    <details class="small"><summary>Format words</summary><ul class="fmt-words">${Object.entries(TOKENS).map(([k, v]) => `<li><code>${esc(k)}</code> ${esc(v)}</li>`).join('')}</ul><p class="muted">Join them with +, e.g. NAME4+DDMM. Anything else is used as typed.</p></details>
    ${rows ? `<h3 class="sub">Banks and cards</h3><ul class="senders" data-testid="senders">${rows}</ul>` : '<p class="small muted">Banks appear here after Check Gmail finds a statement.</p>'}
    ${gmailStatementsList()}
  </section>`;
}

function gmailStatus(text) {
  const el = $('#gmail-status');
  if (el) el.textContent = text;
}

async function gmailSync() {
  if (S.busy) return;
  // Sign in FIRST, synchronously inside the tap: iOS Safari blocks a popup opened after an await
  // or a re-render. Resolves at once when a token from this session is still valid.
  const signing = gmail.signIn();
  S.busy = true; render();
  const btn = (t) => { const b = $('[data-action="gmail-sync"]'); if (b) b.textContent = t; };
  const totals = { added: 0, dupes: 0, bills: 0 };
  const files = [];
  try {
    btn('Signing in…');
    await signing;
    const started = Math.floor(Date.now() / 1000);
    btn('Searching…');
    const skip = new Set(S.txns.flatMap((t) => [t.sourceId, ...(t.sourceIds || [])]).filter((x) => x && !/^stmt:/.test(x)));
    for (const g of await db.getMeta('gmailStatements', [])) if (g.status === 'ok') skip.add(g.id);
    const r = await gmail.fetchAlerts({
      query: S.gmailQuery,
      afterEpoch: S.lastGmailSync ? S.lastGmailSync - 86400 : 0,
      skip,
      onProgress: (n, total) => btn(`Reading ${n} of ${total}…`),
      onStart: ({ id, from, subject, done, total }) => {
        const who = (from.match(/<([^>]+)>/) || [, from])[1];
        try { localStorage.setItem(GMAIL_CURRENT, JSON.stringify({ id, from: who, subject: subject.slice(0, 80), at: Date.now() })); } catch {}
        gmailStatus(`${done + 1}/${total} · ${who} · ${subject.slice(0, 40)} · ${id}`);
      },
      onBatch: async ({ txns, statements, files: found = [] }) => {
        const a = await ingest(txns, 'gmail');
        totals.added += a.added; totals.dupes += a.dupes;
        totals.bills += await ingestStatements(statements);
        if (files.length < 40) files.push(...found);
      },
    });
    let read = 0; let locked = 0;
    for (let i = 0; i < files.length; i++) {
      btn(`Statement ${i + 1} of ${files.length}…`);
      for (const att of files[i].attachments.slice(0, 2)) {
        const rec = await readGmailStatement(files[i], att);
        if (rec.status === 'ok') read++; else if (rec.status === 'password') locked++;
      }
    }
    btn('Saving…');
    try { localStorage.removeItem(GMAIL_CURRENT); } catch {}
    S.lastGmailSync = started;
    await db.setMeta('lastGmailSync', started);
    const extra = [r.failed ? `${r.failed} couldn’t be read` : '', r.more ? 'more remain, check again' : ''].filter(Boolean).join('; ');
    const st = files.length ? `, ${read} statement${read === 1 ? '' : 's'} read${locked ? `, ${locked} need${locked === 1 ? 's' : ''} a password` : ''}` : '';
    toast(`Read ${r.scanned} e-mails: ${totals.added} new, ${totals.dupes} already here${totals.bills ? `, ${totals.bills} bill${totals.bills > 1 ? 's' : ''}` : ''}${st}${extra ? ` (${extra})` : ''}`);
  } catch (e) {
    try { localStorage.removeItem(GMAIL_CURRENT); } catch {}
    if (e.code === 'redirecting') { toast(e.message); return; } // the page is leaving for Google's sign-in
    toast(`${e.message || 'Gmail check failed'}${totals.added ? ` (${totals.added} saved before it stopped)` : ''}`);
  } finally {
    S.busy = false; render();
  }
}

async function importFile(file) {
  const text = await file.text();
  if (/\.json$/i.test(file.name) || text.trim().startsWith('{')) {
    let data;
    try { data = JSON.parse(text); } catch { toast('That file isn’t a valid backup'); return; }
    if (!data || data.app !== 'pf-mobile') { toast('That file isn’t a Passbook backup'); return; }
    await db.restoreAll(data.data);
    await load();
    toast(`Restored ${data.data.txns ? data.data.txns.length : 0} transactions`);
  } else {
    const rows = parseCSV(text);
    const byName = new Map(S.accounts.map((a) => [a.name.toLowerCase(), a.id]));
    const catBy = new Map(S.categories.flatMap((c) => [[c.id, c.id], [c.name.toLowerCase(), c.id]]));
    const parsed = rows.map((r) => ({
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null,
      type: /^(credit|cr|received)$/i.test(r.type) ? 'credit' : 'debit',
      amount: Math.abs(parseFloat(String(r.amount).replace(/[^\d.-]/g, ''))),
      merchant: r.merchant || r.description || '', note: r.note || '',
      category: catBy.get((r.category || '').toLowerCase()) || undefined,
      accountId: byName.get((r.account || '').toLowerCase()) || undefined,
      balance: r.balance ? parseFloat(r.balance) : null, ref: r.ref || '', source: r.source || 'csv',
    })).filter((p) => p.date && p.amount > 0);
    const res = await ingest(parsed, 'csv');
    toast(`Imported ${res.added} rows${res.dupes ? `, skipped ${res.dupes} duplicates` : ''}`);
  }
  render();
}

const actions = {
  'close-sheet': () => { STMT = null; closeSheet(); },
  'stmt-map': () => mapSheet(STMT.result ? STMT.result.headerIndex : undefined),
  go: (el) => {
    S.view = el.dataset.view; render(); window.scrollTo(0, 0);
    if (el.dataset.anchor) requestAnimationFrame(() => { const a = document.getElementById(el.dataset.anchor); a && a.scrollIntoView(); });
  },
  month: (el) => { S.month = shiftMonth(S.month, Number(el.dataset.n)); render(); },
  ftype: (el) => { S.filter.type = el.dataset.v; render(); },
  'open-add': () => addSheet(),
  'add-tab': (el) => {
    const manual = el.dataset.v === 'manual';
    $('#add-paste').hidden = manual; $('#add-manual').hidden = !manual;
    el.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
  },
  'paste-clip': async () => {
    try { $('#paste').value = await navigator.clipboard.readText(); } catch { toast('Clipboard access was blocked'); }
  },
  'paste-add': async () => {
    const r = await ingestText($('#paste').value, 'paste');
    $('#paste-out').textContent = `${r.added} added${r.dupes ? `, ${r.dupes} already recorded` : ''}${r.skipped ? `, ${r.skipped} not recognised as transactions` : ''}.`;
    if (r.added) { $('#paste').value = ''; render(); }
  },
  edit: (el) => editSheet(el.dataset.id),
  'txn-del': async (el) => {
    if (el.dataset.armed !== '1') { el.dataset.armed = '1'; el.textContent = 'Tap again to delete'; return; }
    S.txns = S.txns.filter((t) => t.id !== el.dataset.id);
    await db.del('txns', el.dataset.id);
    rebuildIndex(); closeSheet(); toast('Deleted'); render();
  },
  'bill-new': () => billSheet(''),
  'bill-edit': (el) => billSheet(el.dataset.id),
  'auto-edit': (el) => autoSheet(el.dataset.key),
  'income-edit': () => incomeSheet(),
  'bill-paid': (el) => markBillPaid(el.dataset.id),
  'bill-del': async (el) => {
    S.bills = S.bills.filter((b) => b.id !== el.dataset.id);
    await db.del('bills', el.dataset.id); closeSheet(); toast('Bill deleted'); render();
  },
  'acct-edit': (el) => acctSheet(el.dataset.id),
  'rule-del': async (el) => {
    S.rules = S.rules.filter((r) => r.id !== el.dataset.id);
    await db.del('rules', el.dataset.id); render();
  },
  copy: async (el) => {
    const text = document.getElementById(el.dataset.target).textContent;
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy blocked; select the text instead'); }
  },
  'gmail-sync': () => gmailSync(),
  'stmt-retry': (el) => retryGmailStatement(el.dataset.key, '', false),
  'forget-pw': (el) => { gst.savePassword(el.dataset.sender, ''); toast('Saved password forgotten'); render(); },
  'card-add': (el) => {
    const list = el.closest('form').querySelector('.card-list');
    list.insertAdjacentHTML('beforeend', cardInput());
    list.lastElementChild.querySelector('input').focus();
  },
  'card-remove': (el) => {
    const list = el.closest('.card-list');
    if (list.children.length > 1) el.closest('.card-in').remove();
    else list.querySelector('input').value = '';
  },
  'forget-details': (el) => {
    if (el.dataset.armed !== '1') { el.dataset.armed = '1'; el.textContent = 'Tap again to forget'; return; }
    gst.forgetAll(); toast('Details, formats and saved passwords forgotten'); render();
  },
  'gmail-signout': () => { gmail.signOut(); toast('Disconnected from Gmail'); render(); },
  'gmail-query': async () => { S.gmailQuery = $('#gq').value.trim() || gmail.DEFAULT_QUERY; await db.setMeta('gmailQuery', S.gmailQuery); toast('Search saved'); },
  'gmail-query-reset': async () => { S.gmailQuery = gmail.DEFAULT_QUERY; await db.setMeta('gmailQuery', S.gmailQuery); render(); },
  'export-json': async () => {
    const data = await db.dumpAll();
    download(`passbook-backup-${today()}.json`, 'application/json', JSON.stringify({ app: 'pf-mobile', version: 1, exportedAt: new Date().toISOString(), data }, null, 1));
  },
  'export-csv': () => {
    const rows = S.txns.slice().sort(byDateDesc).map((t) => ({ ...t, category: cat(t.category).name, account: acct(t.accountId)?.name || '' }));
    download(`passbook-${today()}.csv`, 'text/csv', toCSV(rows));
  },
  'load-samples': async () => {
    const r = await ingest(SAMPLE_SMS().map((s) => ({ ...parseMessage(s.text, { date: s.date }), source: 'sample' })), 'sample');
    if (!S.budgets.length) {
      S.budgets = [{ id: 'food', amount: 6000 }, { id: 'groceries', amount: 8000 }, { id: 'shopping', amount: 5000 }, { id: 'transport', amount: 3000 }];
      await db.putMany('budgets', S.budgets);
    }
    if (!S.bills.length) {
      const fifth = `${today().slice(0, 8)}05`;
      S.bills = [
        { id: 'sample-rent', name: 'Rent', amount: 18000, dueDate: today() > fifth ? addMonths(fifth, 1) : fifth, repeat: 'monthly', category: 'rent', sample: true },
        { id: 'sample-phone', name: 'Phone recharge', amount: 299, dueDate: localISO(new Date(Date.now() + 3 * 86400000)), repeat: 'monthly', category: 'bills', sample: true },
      ];
      await db.putMany('bills', S.bills);
    }
    toast(`Loaded ${r.added} sample transactions`); render();
  },
  'clear-samples': async () => {
    const gone = S.txns.filter((t) => t.source === 'sample');
    S.txns = S.txns.filter((t) => t.source !== 'sample');
    for (const t of gone) await db.del('txns', t.id);
    for (const b of S.bills.filter((x) => x.sample)) await db.del('bills', b.id);
    S.bills = S.bills.filter((b) => !b.sample);
    rebuildIndex(); toast('Sample data removed'); render();
  },
  erase: async (el) => {
    if (el.dataset.armed !== '1') { el.dataset.armed = '1'; el.textContent = 'Tap again to erase everything'; return; }
    for (const s of db.STORES) await db.clear(s);
    gst.forgetAll();
    await load(); toast('All data erased'); render();
  },
};

function onClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) {
    if (e.target === sheet()) closeSheet(); // tap on backdrop
    return;
  }
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
}

async function onSubmit(e) {
  const f = e.target;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f).entries());
  if (f.id === 'stmt-details-form') {
    gst.setDetails({ ...v, cards: new FormData(f).getAll('card') }); f.reset(); toast('Saved on this phone'); render();
    return;
  }
  if (f.classList.contains('stmt-unlock')) {
    const pw = v.pw; f.reset();
    await retryGmailStatement(f.dataset.key, pw, !!v.remember);
    return;
  }
  if (f.classList.contains('sender-form')) {
    const pw = v.pw; f.querySelector('[name="pw"]').value = '';
    gst.setFormat(f.dataset.sender, (v.format || '').trim());
    if (!v.remember) gst.savePassword(f.dataset.sender, '');
    await retryGmailStatement(f.dataset.key, pw || '', !!v.remember);
    return;
  }
  if (f.id === 'stmt-pw-form') {
    const pw = v.pw; f.reset(); // don't leave it in the form
    await startStatement(STMT.file, pw);
    return;
  }
  if (f.id === 'stmt-map-form') {
    const map = {};
    for (const k of FIELDS) if (v[k] !== undefined && v[k] !== '') map[k] = Number(v[k]);
    if (map.date == null || (map.amount == null && map.debit == null && map.credit == null)) { toast('Pick at least the date and an amount column'); return; }
    const r = readStatement(STMT.rows, { map, headerIndex: Number(f.dataset.h), fileName: STMT.file.name });
    if (!r.ok) { toast('No rows with a date and an amount in those columns'); return; }
    previewStatement(r);
    return;
  }
  if (f.id === 'stmt-import-form') { await importStatement(v); return; }
  if (f.id === 'edit-form' || f.id === 'add-manual') {
    const amount = Math.abs(parseFloat(String(v.amount).replace(/,/g, '')));
    if (!(amount > 0)) { toast('Enter an amount'); return; }
    if (f.id === 'add-manual') {
      await ingest([{ type: v.type, amount, merchant: v.merchant.trim(), date: v.date, category: v.category, accountId: v.accountId, note: v.note, source: 'manual', raw: '' }], 'manual');
      closeSheet(); toast('Saved'); render(); return;
    }
    const t = S.txns.find((x) => x.id === f.dataset.id);
    Object.assign(t, { type: v.type, amount, merchant: v.merchant.trim(), date: v.date, category: v.category, accountId: v.accountId, note: v.note, userEdited: true });
    await db.put('txns', t);
    if (v.always && t.merchant) {
      const match = t.merchant.toLowerCase();
      const existing = S.rules.find((r) => r.match === match);
      const rule = existing ? Object.assign(existing, { category: v.category }) : { id: uid(), match, category: v.category };
      if (!existing) S.rules.push(rule);
      await db.put('rules', rule);
      const same = S.txns.filter((x) => x.merchant && x.merchant.toLowerCase().includes(match) && x.category !== v.category);
      same.forEach((x) => { x.category = v.category; });
      if (same.length) await db.putMany('txns', same);
      toast(`Saved. ${same.length ? `Updated ${same.length} other entr${same.length === 1 ? 'y' : 'ies'}.` : 'Rule added.'}`);
    } else toast('Saved');
    rebuildIndex(); closeSheet(); render();
  } else if (f.id === 'bill-form') {
    const amount = Math.abs(parseFloat(String(v.amount).replace(/,/g, '')));
    const b = S.bills.find((x) => x.id === f.dataset.id) || { id: uid(), category: 'bills' };
    Object.assign(b, { name: v.name.trim(), amount, dueDate: v.dueDate, repeat: v.repeat, paid: false, autoDebit: !!v.autoDebit, accountId: v.accountId || null });
    if (S.auto.flags[`bill:${b.id}`] !== undefined) { const fl = { ...S.auto.flags }; delete fl[`bill:${b.id}`]; S.auto.flags = fl; await db.setMeta('autoDebitFlags', fl); }
    if (!S.bills.includes(b)) S.bills.push(b);
    await db.put('bills', b); closeSheet(); toast('Bill saved'); render();
  } else if (f.id === 'auto-form') {
    const key = f.dataset.key;
    S.auto.flags = { ...S.auto.flags, [key]: !!v.auto };
    const accts = { ...S.auto.accts };
    if (v.accountId) accts[key] = v.accountId; else delete accts[key];
    S.auto.accts = accts;
    await db.setMeta('autoDebitFlags', S.auto.flags);
    await db.setMeta('autoDebitAccounts', S.auto.accts);
    closeSheet(); toast(v.auto ? 'Marked as auto-debit' : 'Not an auto-debit'); render();
  } else if (f.id === 'income-form') {
    const day = parseInt(String(v.day).replace(/\D/g, ''), 10);
    S.auto.incomeDay = day >= 1 && day <= 31 ? day : 0;
    await db.setMeta('incomeDay', S.auto.incomeDay);
    closeSheet(); toast(S.auto.incomeDay ? `Payday set to the ${ordinal(S.auto.incomeDay)}` : 'Payday worked out from your entries'); render();
  } else if (f.id === 'acct-form') {
    const a = acct(f.dataset.id);
    Object.assign(a, { name: v.name.trim(), type: v.type });
    await db.put('accounts', a); closeSheet(); render();
  }
}

let qTimer;
function onInput(e) {
  // new bill: tick "auto-debit" for EMI / SIP / premium style names until the user decides
  if (e.target.name === 'name' && e.target.form && e.target.form.id === 'bill-form') {
    const box = e.target.form.querySelector('[name="autoDebit"]');
    if (box && !box.dataset.touched) box.checked = AUTO_WORDS.test(e.target.value);
  }
  if (e.target.name === 'autoDebit') e.target.dataset.touched = '1';
  if (e.target.name === 'card' && /\D/.test(e.target.value)) e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  if (e.target.id === 'q') {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      const wasSearching = !!S.filter.q;
      S.filter.q = e.target.value;
      if (wasSearching !== !!S.filter.q) {
        // Header switches between month and "All months"; keep the keyboard up.
        const pos = e.target.selectionStart;
        render();
        const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos);
      } else {
        $('#results').innerHTML = results();
        app().querySelectorAll('#results [data-color]').forEach((el) => el.style.setProperty('--c', el.dataset.color));
      }
    }, 200);
  }
}

async function onChange(e) {
  const el = e.target;
  if (el.id === 'fcat') { S.filter.cat = el.value; render(); }
  else if (el.id === 'facct') { S.filter.account = el.value; render(); }
  else if (el.classList.contains('budget-input')) {
    const amount = parseInt(el.value.replace(/\D/g, ''), 10) || 0;
    const b = { id: el.dataset.id, amount };
    S.budgets = S.budgets.filter((x) => x.id !== b.id);
    if (amount) { S.budgets.push(b); await db.put('budgets', b); } else await db.del('budgets', b.id);
    toast(amount ? `Budget set: ${moneyRound(amount)} a month` : 'Budget removed');
  } else if (el.id === 'import-file' && el.files[0]) {
    await importFile(el.files[0]);
  } else if (el.classList.contains('stmt-file') && el.files[0]) {
    const f = el.files[0];
    el.value = '';
    await startStatement(f);
  } else if (el.id === 'stmt-hdr') {
    mapSheet(Number(el.value));
  }
}

// ---------- boot ----------
async function boot() {
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  window.addEventListener('hashchange', handleFragment);
  const back = gmail.consumeRedirect(); // coming back from Google's full-page sign-in? (before the #sms= intake)
  await load();
  if (back) S.view = 'more';
  render();
  await handleFragment();
  db.persist();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
  document.documentElement.dataset.ready = '1';
  signInReturned(back);
}

boot().catch((e) => {
  app().innerHTML = `<section class="empty"><h2>Couldn’t open your data</h2><p>${esc(e.message)}</p><p>Private browsing blocks storage. Open the app normally and try again.</p></section>`;
});
