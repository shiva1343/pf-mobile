// Month summary on made-up data: cards (unbilled, last statement), regular vs daily, next month.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary, regularItems, cardSummaries } from '../js/summary.js';
import { DEFAULT_CATEGORIES } from '../js/categories.js';

const catOf = (id) => DEFAULT_CATEGORIES.find((c) => c.id === id) || { id: 'other' };
let n = 0;
const tx = (date, type, amount, merchant, category, extra = {}) => ({ id: `t${n++}`, date, type, amount, merchant, category, raw: '', accountId: 'hdfc-bank-1111', last4: '1111', ...extra });
const card = { accountId: 'icici-bank-2222', last4: '2222', channel: 'card' };

function data() {
  n = 0;
  const txns = [];
  for (const m of ['2024-09', '2024-10', '2024-11', '2024-12']) {
    txns.push(tx(`${m}-01`, 'credit', 80000, 'Acme Payroll', 'income'));
    txns.push(tx(`${m}-05`, 'debit', 15000, 'Home Loan EMI', 'rent'));
    txns.push(tx(`${m}-10`, 'debit', 5000, 'Groww', 'investments'));
    txns.push(tx(`${m}-12`, 'debit', 649, 'Netflix', 'subscriptions', card));
    txns.push(tx(`${m}-14`, 'debit', 900, 'Swiggy', 'food'));
    txns.push(tx(`${m}-20`, 'debit', 1100, 'Petrol Pump', 'transport'));
  }
  // December so far: the SIP hasn't gone out yet; card spends after the 20 Nov statement
  const t = txns.filter((x) => !(x.date === '2024-12-10'));
  t.push(tx('2024-11-25', 'debit', 2000, 'Fake Mart', 'shopping', card));
  t.push(tx('2024-12-03', 'debit', 1500, 'Fake Cinemas', 'entertainment', card));
  t.push(tx('2024-12-04', 'credit', 300, 'Fake Mart', 'shopping', card)); // refund
  t.push(tx('2024-12-06', 'credit', 9000, 'Payment received towards card', 'transfer', card));
  const accounts = [
    { id: 'hdfc-bank-1111', name: 'HDFC Bank ••1111', type: 'bank', last4: '1111' },
    { id: 'icici-bank-2222', name: 'ICICI Bank ••2222', type: 'card', last4: '2222' },
  ];
  const bills = [
    { id: 'card-icici-bank-2222', name: 'ICICI Bank ••2222 bill', amount: 9000, minDue: 450, dueDate: '2024-12-08', statementDate: '2024-11-20', fromStatement: true, paid: false, repeat: 'once' },
    { id: 'b-ins', name: 'Term insurance', amount: 12000, dueDate: '2024-01-28', repeat: 'yearly', category: 'bills' },
    { id: 'b-rd', name: 'Post office RD', amount: 2000, dueDate: '2024-06-15', repeat: 'monthly', category: 'investments' },
  ];
  return { txns: t, accounts, bills, catOf };
}

test('card: unbilled = spends since the statement minus refunds; statement paid by the payment', () => {
  const [c] = cardSummaries(data()).filter((x) => x.last4 === '2222');
  // since 20 Nov: 2000 + 1500 + 649 (Dec Netflix) - 300 refund
  assert.equal(c.unbilled, 3849);
  assert.equal(c.statement.amount, 9000);
  assert.equal(c.statement.minDue, 450);
  assert.equal(c.statement.status, 'paid');
});

test('card statement not paid yet shows due; minimum-only shows part paid', () => {
  const d = data();
  d.txns = d.txns.filter((t) => t.category !== 'transfer');
  assert.equal(cardSummaries(d).find((x) => x.last4 === '2222').statement.status, 'due');
  d.txns.push({ ...d.txns[0], id: 'pmin', date: '2024-12-07', type: 'credit', amount: 450, merchant: 'Payment received', category: 'transfer', accountId: 'icici-bank-2222', last4: '2222' });
  assert.equal(cardSummaries(d).find((x) => x.last4 === '2222').statement.status, 'part');
});

test('regular: EMI, SIP and Netflix found from repeats, RD bill monthly, insurance only in its month', () => {
  const { items } = regularItems(data(), '2024-12');
  const by = Object.fromEntries(items.map((i) => [i.name, i]));
  assert.equal(by['Home Loan EMI'].status, 'paid');
  assert.equal(by.Groww.status, 'due'); // not yet this month
  assert.equal(by.Groww.amount, 5000);
  assert.equal(by.Netflix.status, 'paid');
  assert.equal(by['Post office RD'].status, 'due');
  assert.equal(by['Post office RD'].dueDate, '2024-12-15');
  assert.ok(!by['Term insurance']);
  assert.ok(!by.Swiggy && !by['Petrol Pump'], 'everyday habits stay daily');
  const jan = regularItems(data(), '2025-01').items.map((i) => i.name);
  assert.ok(jan.includes('Term insurance'));
});

test('summary: this month cash view and next month projection', () => {
  const s = buildSummary(data(), '2024-12');
  const c = s.ledger.current; const x = s.ledger.next;
  assert.equal(c.income, 80000);
  // regular: EMI 15000 paid, Netflix 649 paid (card), Swiggy-like repeats may count; SIP 5000 + RD 2000 due
  assert.ok(c.regDue >= 7000, `due ${c.regDue}`);
  assert.equal(c.cards, 9000);
  assert.equal(c.cardDue, 0);
  assert.equal(c.left, Math.round((c.income - c.regular - c.daily - c.cards) * 100) / 100);
  assert.equal(x.projected, true);
  assert.equal(x.income, 80000);
  assert.ok(x.regular >= 15000 + 5000 + 2000 + 12000, `next regular ${x.regular}`); // insurance falls in January
  assert.equal(x.cards, 3849); // this cycle's unbilled spends
  // the average daily spend for next month leaves out the EMI and SIP of earlier months
  assert.ok(x.daily <= 2000 + 0.01, `next daily ${x.daily}`); // Swiggy 900 + Petrol 1100
  // daily spend excludes card spends and regular items
  const dailyIds = s.daily.groups.map((g) => g.id);
  assert.ok(dailyIds.includes('transport'));
  assert.ok(!s.daily.groups.flatMap((g) => g.txns).some((t) => t.merchant === 'Home Loan EMI'));
});

test('no data: everything zero, no crash', () => {
  const s = buildSummary({ txns: [], accounts: [], bills: [], catOf }, '2024-12');
  assert.equal(s.ledger.current.left, 0);
  assert.equal(s.cards.length, 0);
});

test('position: balance now, dues left this month (overdue marked), left after, after daily', () => {
  const d = data();
  d.accounts[0].balance = 30000; d.accounts[0].balanceDate = '2024-12-08';
  d.accounts.push({ id: 'sbi-3333', type: 'bank', last4: '3333', balance: 5000, balanceDate: '2024-12-07' });
  d.accounts.push({ id: 'card-limit', type: 'card', last4: '9999', balance: 90000, balanceKind: 'limit' });
  d.txns = d.txns.filter((t) => t.category !== 'transfer'); // card bill (due 8 Dec) not paid
  const p = buildSummary(d, '2024-12', '2024-12-10').position;
  // 30000 seen on 8 Dec, then Swiggy 900 (14th) and petrol 1100 (20th) on that account; SBI 5000
  assert.equal(p.balance, 33000);
  assert.equal(p.accounts, 2);
  assert.equal(p.asOf, '2024-12-07');
  const names = p.dues.map((x) => x.name);
  assert.ok(names.includes('Groww') && names.includes('Post office RD'), names.join(','));
  const cardDue = p.dues.find((x) => x.kind === 'card');
  assert.equal(cardDue.amount, 9000);
  assert.equal(cardDue.overdue, true);
  assert.equal(p.dues.find((x) => x.name === 'Post office RD').overdue, false);
  assert.equal(p.afterDues, Math.round((33000 - p.pending) * 100) / 100);
  assert.ok(p.restDaily > 0 && p.afterDaily < p.afterDues);
});

test('position without any known balance', () => {
  const p = buildSummary(data(), '2024-12', '2024-12-10').position;
  assert.equal(p.balance, null);
  assert.equal(p.afterDues, null);
  assert.ok(p.pending > 0);
});
