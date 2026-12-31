// Auto-debits on made-up data: detection, toggle, account, next income, keep-balance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upcomingAutoDebits, keepBalance, nextIncome, isAutoDebit, AUTO_WORDS } from '../js/autodebit.js';
import { DEFAULT_CATEGORIES } from '../js/categories.js';

const catOf = (id) => DEFAULT_CATEGORIES.find((c) => c.id === id) || { id: 'other' };
let n = 0;
const SAV = 'demo-bank-1111';
const SAL = 'other-bank-3333';
const tx = (date, type, amount, merchant, category, extra = {}) => ({ id: `t${n++}`, date, type, amount, merchant, category, raw: '', accountId: SAV, ...extra });

function data({ balance = 20000, salaryDay = '01' } = {}) {
  n = 0;
  const txns = [];
  for (const m of ['2025-01', '2025-02', '2025-03']) {
    if (m !== '2025-03') txns.push(tx(`${m}-${salaryDay}`, 'credit', 60000, 'Example Corp', 'income', { raw: 'Salary credited' }));
    txns.push(tx(`${m}-04`, 'debit', 12000, 'Car Loan', 'bills', { raw: 'NACH DR car loan EMI' }));
    txns.push(tx(`${m}-07`, 'debit', 3000, 'Demo MF', 'investments', { accountId: SAL }));
    txns.push(tx(`${m}-15`, 'debit', 900, 'Gym Club', 'health'));
    txns.push(tx(`${m}-16`, 'debit', 499, 'Music App', 'subscriptions', { raw: 'monthly plan' }));
  }
  // March so far: only up to the 2nd; balance seen on 2 Mar
  const t = txns.filter((x) => x.date <= '2025-03-02');
  t.push(tx('2025-03-02', 'debit', 100, 'Tea Stall', 'food', { balance }));
  const accounts = [
    { id: SAV, name: 'Demo Bank ••1111', type: 'bank', last4: '1111' },
    { id: SAL, name: 'Other Bank ••3333', type: 'bank', last4: '3333' },
  ];
  const bills = [{ id: 'b1', name: 'Term insurance premium', amount: 2500, dueDate: '2025-03-10', repeat: 'monthly', category: 'bills' }];
  return { txns: t, accounts, bills, catOf };
}

test('AUTO_WORDS: the usual bank wording', () => {
  for (const s of ['NACH DR car loan', 'ACH D- demo', 'ECS debit', 'e-mandate', 'SIP instalment', 'RD installment', 'LIC premium', 'Auto-debit', 'credit line repayment']) assert.ok(AUTO_WORDS.test(s), s);
  for (const s of ['Swiggy order', 'Petrol pump', 'Music App monthly plan']) assert.ok(!AUTO_WORDS.test(s), s);
});

test('upcoming: EMI, SIP, premium detected; gym and music app not; soonest first with accounts', () => {
  const d = data();
  const up = upcomingAutoDebits(d, '2025-03-02', {});
  const march = up.filter((x) => x.dueDate.startsWith('2025-03'));
  assert.deepEqual(march.map((x) => [x.name, x.dueDate, x.amount]), [
    ['Car Loan', '2025-03-04', 12000], ['Demo MF', '2025-03-07', 3000], ['Term insurance premium', '2025-03-10', 2500]]);
  assert.equal(march[0].days, 2); assert.equal(march[0].soon, true);
  assert.equal(march[1].soon, true); // 5 days
  assert.equal(march[2].soon, false);
  assert.equal(march[0].accountId, SAV);
  assert.equal(march[1].accountId, SAL);
  assert.equal(march[2].accountId, null); // bill with no account yet
  assert.ok(!up.some((x) => /Gym|Music/.test(x.name)));
  assert.ok(up.some((x) => x.name === 'Car Loan' && x.dueDate === '2025-04-04'), 'next month too');
});

test('toggle: the user can switch detection off and on, and pick the account', () => {
  const d = data();
  const up = upcomingAutoDebits(d, '2025-03-02', { flags: { 'auto:car loan': false, 'auto:music app': true }, accts: { 'bill:b1': SAV } });
  assert.ok(!up.some((x) => x.name === 'Car Loan'));
  const music = up.find((x) => x.name === 'Music App');
  assert.ok(music && music.detected === false);
  assert.equal(up.find((x) => x.key === 'bill:b1').accountId, SAV);
  // a bill's own flag
  d.bills[0].autoDebit = false;
  assert.ok(!upcomingAutoDebits(d, '2025-03-02', {}).some((x) => x.key === 'bill:b1'));
  assert.equal(isAutoDebit({ key: 'x', name: 'Rent', source: 'bill' }, {}), false);
});

test('next income: detected day, received this month, user payday', () => {
  const d = data();
  assert.deepEqual(nextIncome(d, '2025-02-20'), { date: '2025-03-01', day: 1, amount: 60000, detected: true, received: true });
  // March salary not seen yet on the 2nd: expected any day now
  assert.equal(nextIncome(d, '2025-03-02').date, '2025-03-02');
  assert.equal(nextIncome(d, '2025-03-02', 28).date, '2025-03-28');
  assert.equal(nextIncome(d, '2025-03-02', 28).detected, false);
  const late = data({ salaryDay: '25' });
  assert.equal(nextIncome(late, '2025-03-02').date, '2025-03-25');
  assert.equal(nextIncome({ txns: [], catOf }, '2025-03-02'), null);
});

test('keep balance: short account says how much and by when; unknown balance is flagged', () => {
  const d = data({ balance: 10000, salaryDay: '25' });
  const up = upcomingAutoDebits(d, '2025-03-02', { accts: { 'bill:b1': SAV } });
  const inc = nextIncome(d, '2025-03-02');
  const kb = keepBalance(d, up, '2025-03-02', inc);
  assert.equal(kb.until, '2025-03-25');
  const sav = kb.rows.find((r) => r.accountId === SAV);
  assert.equal(sav.total, 14500); // 12000 EMI + 2500 premium
  assert.equal(sav.balance, 10000);
  assert.equal(sav.short, 4500);
  assert.equal(sav.payBy, '2025-03-04');
  const other = kb.rows.find((r) => r.accountId === SAL);
  assert.equal(other.known, false); // no balance seen for this account
  assert.equal(other.total, 3000);
  assert.equal(kb.rows[0].accountId, SAV, 'short first');
  // enough money: nothing short
  const rich = data({ balance: 50000, salaryDay: '25' });
  const kb2 = keepBalance(rich, upcomingAutoDebits(rich, '2025-03-02', { accts: { 'bill:b1': SAV } }), '2025-03-02', nextIncome(rich, '2025-03-02'));
  assert.equal(kb2.rows.find((r) => r.accountId === SAV).short, 0);
});

test('keep balance: no income known looks 30 days ahead; no account set is its own row', () => {
  const d = data({ balance: 10000 });
  d.txns = d.txns.filter((t) => t.type !== 'credit');
  const up = upcomingAutoDebits(d, '2025-03-02', {});
  const kb = keepBalance(d, up, '2025-03-02', null);
  assert.equal(kb.until, '2025-04-01');
  const none = kb.rows.find((r) => r.accountId === null);
  assert.ok(none && none.total === 2500 && none.known === false);
});
