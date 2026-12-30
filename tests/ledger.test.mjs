// Accounts, duplicates and balance now, on made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAccount, sameTxn, dedupeTxns, mergeAccounts, accountBalance, balancesNow } from '../js/ledger.js';

let n = 0;
const tx = (o) => ({ id: `t${n++}`, type: 'debit', merchant: '', raw: '', createdAt: n, ...o });

test('accounts: last 4 + bank join a statement and alerts; two accounts at one bank stay apart', () => {
  const accts = [
    { id: 'hdfc-bank-1111', bank: 'HDFC Bank', last4: '1111', type: 'bank' },
    { id: 'hdfc-bank-2222', bank: 'HDFC Bank', last4: '2222', type: 'bank' },
  ];
  assert.equal(resolveAccount(accts, { bank: 'HDFC Bank', last4: '2222', accountType: 'bank' }).account.id, 'hdfc-bank-2222');
  // statement whose bank wasn't recognised still lands on the numbered account
  assert.equal(resolveAccount(accts, { bank: '', last4: '1111', accountType: 'bank', statement: true }).account.id, 'hdfc-bank-1111');
  // no number, bank with two accounts: can't tell, a new one is made (the preview asks)
  assert.equal(resolveAccount(accts, { bank: 'HDFC Bank', last4: '', statement: true }).created, true);
  // a card with the same last 4 is a different account
  assert.equal(resolveAccount(accts, { bank: 'HDFC Bank', last4: '1111', accountType: 'card' }).created, true);
  // other bank, same digits: new
  assert.equal(resolveAccount(accts, { bank: 'SBI', last4: '1111' }).created, true);
  // only one bank account and the statement says nothing: that one
  assert.equal(resolveAccount([accts[0]], { statement: true }).account.id, 'hdfc-bank-1111');
});

test('mergeAccounts joins a bare statement account and an unknown-bank copy into the alert account', () => {
  const m = mergeAccounts([
    { id: 'hdfc-bank-1111', bank: 'HDFC Bank', last4: '1111', type: 'bank', balance: 100, balanceDate: '2024-12-01' },
    { id: 'acct-1111', bank: '', last4: '1111', type: 'bank', statement: { from: '2024-11-01', to: '2024-11-30', closing: 5000 } },
    { id: 'hdfc-bank-2222', bank: 'HDFC Bank', last4: '2222', type: 'bank' },
  ]);
  assert.deepEqual(m.accounts.map((a) => a.id).sort(), ['hdfc-bank-1111', 'hdfc-bank-2222']);
  assert.equal(m.moved.get('acct-1111'), 'hdfc-bank-1111');
  assert.equal(m.accounts.find((a) => a.id === 'hdfc-bank-1111').statement.closing, 5000);
});

test('same payment from statement, Gmail and SMS folds into one; two real teas stay', () => {
  const base = { accountId: 'a', last4: '1111', amount: 450, date: '2024-12-03' };
  const st = tx({ ...base, source: 'statement', raw: 'UPI-FAKECAFE-434900000777', ref: '434900000777', balance: 9550, merchant: 'FAKECAFE' });
  const gm = tx({ ...base, source: 'gmail', raw: 'Rs 450 debited ... UPI ref 434900000777', ref: '434900000777', merchant: 'Fake Cafe', sourceId: 'g1' });
  const sm = tx({ ...base, date: '2024-12-04', source: 'shortcut', raw: 'Rs.450 debited A/c XX1111 to Fake Cafe', merchant: 'Fake Cafe' });
  const tea1 = tx({ ...base, amount: 20, source: 'shortcut', raw: 'tea one' });
  const tea2 = tx({ ...base, amount: 20, source: 'shortcut', raw: 'tea two' });
  assert.equal(sameTxn(st, gm), true);
  assert.equal(sameTxn(tea1, tea2), false);
  // refs disagree: different payments
  assert.equal(sameTxn(st, { ...gm, ref: '434900000999' }), false);
  // other account: different
  assert.equal(sameTxn(st, { ...sm, accountId: 'b', last4: '2222' }), false);
  const d = dedupeTxns([sm, tea1, gm, st, tea2]);
  assert.equal(d.kept.length, 3);
  const keep = d.kept.find((t) => t.amount === 450);
  assert.equal(keep, st);
  assert.deepEqual(keep.sources.sort(), ['gmail', 'sms', 'statement']);
  assert.equal(keep.merchant, 'Fake Cafe');
  assert.ok(keep.sourceIds.includes('g1'));
});

test('balance now = statement closing + later entries; same-day ones only if not in the statement', () => {
  const a = { id: 'a', type: 'bank', statement: { from: '2024-11-01', to: '2024-11-30', closing: 10000 } };
  const txns = [
    tx({ accountId: 'a', date: '2024-11-30', amount: 500, source: 'statement', sources: ['statement'], balance: 10000 }),
    tx({ accountId: 'a', date: '2024-11-30', amount: 500, source: 'statement', sources: ['statement', 'sms'], balance: 10000 }),
    tx({ accountId: 'a', date: '2024-11-30', amount: 75, source: 'shortcut' }), // after the statement was made
    tx({ accountId: 'a', date: '2024-12-02', amount: 1200, source: 'gmail' }),
    tx({ accountId: 'a', date: '2024-12-05', type: 'credit', amount: 3000, source: 'shortcut' }),
    tx({ accountId: 'b', date: '2024-12-05', amount: 999, source: 'shortcut' }),
  ];
  const b = accountBalance(a, txns);
  assert.equal(b.anchor.kind, 'statement');
  assert.equal(b.anchor.date, '2024-11-30');
  assert.equal(b.later.length, 3);
  assert.equal(b.balance, 10000 - 75 - 1200 + 3000);
});

test('an SMS "Avl bal" newer than the statement becomes the anchor', () => {
  const a = { id: 'a', type: 'bank', statement: { from: '2024-11-01', to: '2024-11-30', closing: 10000 } };
  const avl = tx({ accountId: 'a', date: '2024-12-03', amount: 400, source: 'shortcut', balance: 8200, at: 1000 });
  const txns = [
    tx({ accountId: 'a', date: '2024-12-01', amount: 1400, source: 'gmail' }), // before the SMS: inside 8200
    avl,
    tx({ accountId: 'a', date: '2024-12-03', amount: 100, source: 'shortcut', at: 2000 }), // same day, later
    tx({ accountId: 'a', date: '2024-12-03', amount: 50, source: 'shortcut', at: 500 }), // same day, earlier
    tx({ accountId: 'a', date: '2024-12-06', amount: 300, source: 'gmail' }),
  ];
  const b = accountBalance(a, txns);
  assert.equal(b.anchor.kind, 'alert');
  assert.equal(b.anchor.source, 'sms');
  assert.equal(b.later.length, 2);
  assert.equal(b.balance, 8200 - 100 - 300);
});

test('an alert older than the statement is ignored; cards and limits are left out', () => {
  const a = { id: 'a', type: 'bank', statement: { from: '2024-11-01', to: '2024-11-30', closing: 10000 } };
  const txns = [tx({ accountId: 'a', date: '2024-11-20', amount: 10, source: 'shortcut', balance: 123 })];
  assert.equal(accountBalance(a, txns).balance, 10000);
  const all = balancesNow([a, { id: 'c', type: 'card', balance: 50000, balanceKind: 'limit', balanceDate: '2024-12-01' }], txns);
  assert.equal(all.length, 1);
});

test('no statement: the newest statement row with a running balance anchors', () => {
  const a = { id: 'a', type: 'bank' };
  const txns = [
    tx({ accountId: 'a', date: '2024-11-29', amount: 100, source: 'statement', balance: 900 }),
    // same day, two rows: the last is the one no other row starts from (700 → 600)
    tx({ accountId: 'a', date: '2024-11-30', amount: 100, source: 'statement', balance: 600 }),
    tx({ accountId: 'a', date: '2024-11-30', amount: 200, source: 'statement', balance: 700 }),
  ];
  assert.equal(accountBalance(a, txns).balance, 600);
});
