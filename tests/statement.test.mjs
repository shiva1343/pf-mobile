// Bank statement import on made-up statements (layouts modelled on common Indian banks; every
// name, number and amount here is invented).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  detectColumns, readStatement, matchExisting, pdfItemsToRows, amountOf, dateOf, merchantOf, refOf, statementRowId,
} from '../js/statement.js';

// The vendored SheetJS build is a browser script that sets a global XLSX, as it does in the app.
const ctx = { Uint8Array, ArrayBuffer, DataView, Date, Math, console };
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL('../vendor/xlsx.full.min.js', import.meta.url), 'utf8'), ctx);
const XLSX = ctx.XLSX;

const HDFC = [
  ['HDFC BANK Ltd.'], ['MR TEST USER'], ['Account No : 50100099991111   A/C Open Date : 01/01/20'],
  ['Statement From : 01/12/24 To : 31/12/24'], [],
  ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  ['01/12/24', 'UPI-TEST CAFE-testcafe@okaxis-UTIB0000001-434900000101-UPI', '0000434900000101', '01/12/24', '250.00', '', '9,750.00'],
  ['02/12/24', 'NEFT CR-ABCD0000001-ACME PAYROLL-SALARY DEC', 'ABCDN24000000001', '02/12/24', '', '50,000.00', '59,750.00'],
  ['', 'FOR NOVEMBER', '', '', '', '', ''],
  ['05/12/24', 'POS 4111XXXXXXXX1111 FAKE MART', '0000000000000005', '05/12/24', '1,200.50', '', '58,549.50'],
  ['05/12/24', 'UPI-CHAI STALL-chai@ybl-YESB0000001-434900000102-UPI', '0000434900000102', '05/12/24', '20.00', '', '58,529.50'],
  ['05/12/24', 'UPI-CHAI STALL-chai@ybl-YESB0000001-434900000103-UPI', '0000434900000103', '05/12/24', '20.00', '', '58,509.50'],
  [], ['STATEMENT SUMMARY :-'],
  ['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'],
  ['10,000.00', '4', '1', '1,490.50', '50,000.00', '58,509.50'],
];

const ICICI_NEWEST_FIRST = [
  ['DETAILED STATEMENT'], ['Account Number : XXXXXXXX2222 - TEST USER'], ['ICICI Bank'],
  ['S No.', 'Value Date', 'Transaction Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )'],
  ['3', '10/12/2024', '10/12/2024', '-', 'UPI/434900000203/Groceries/fakegrocer@icici/ICICI Bank', '600.00', '0.00', '4,400.00'],
  ['2', '08/12/2024', '08/12/2024', '-', 'BIL/ONL/000000000001/ELECTRICITY BOARD/', '1,000.00', '0.00', '5,000.00'],
  ['1', '07/12/2024', '07/12/2024', '-', 'MMT/IMPS/434900000201/Refund/FAKESHOP', '0.00', '1,000.00', '6,000.00'],
];

const SBI = [
  ['Account Name', ':', 'TEST USER'], ['Account Number', ':', '00000033333333'], ['State Bank of India'],
  ['Balance as on 1 Dec 2024', ':', '2,000.00'], [],
  ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'],
  ['3 Dec 2024', '3 Dec 2024', 'TO TRANSFER-UPI/DR/434900000301/FAKE PHARMA/SBIN/fakepharma/Payme-', 'TRANSFER TO 4897690000000', '150.00', '', '1,850.00'],
  ['4 Dec 2024', '4 Dec 2024', 'ATM WDL-ATM CASH 000000 FAKE ROAD BRANCH', '', '500.00', '', '1,350.00'],
  ['6 Dec 2024', '6 Dec 2024', 'BY TRANSFER-UPI/CR/434900000302/A FRIEND/HDFC/friend@okhdfc/Payme-', 'TRANSFER FROM 4897690000001', '', '300.00', '1,650.00'],
];

const AXIS = [
  ['Statement of Axis Account No :999999999994444 for the period (From : 01-12-2024 To : 31-12-2024)'],
  ['Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL'],
  ['', '', 'OPENING BALANCE', '', '', '3000.00', ''],
  ['01-12-2024', '', 'UPI/P2M/434900000401/FAKE CINEMAS/Paym/Axis Bank', '400.00', '', '2600.00', '1234'],
  ['02-12-2024', '', 'UPI/P2A/434900000402/SOME PERSON/HDFC/Pay', '', '1000.00', '3600.00', '1234'],
  ['', '', 'TRANSACTION TOTAL', '400.00', '1000.00', '', ''],
  ['', '', 'CLOSING BALANCE', '', '', '3600.00', ''],
];

const KOTAK = [
  ['Kotak Mahindra Bank'], ['Account No. 1234565555'], ['Period 01-Dec-2024 to 31-Dec-2024'],
  ['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'],
  ['1', '01-Dec-2024', '01-Dec-2024', 'UPI/FAKE DINER/434900000501/UPI', 'UPI-434900000501', '350.00', 'DR', '7,650.00', 'CR'],
  ['2', '03-Dec-2024', '03-Dec-2024', 'IMPS-434900000502-SOME CLIENT-REF', 'IMPS-434900000502', '2,500.00', 'CR', '10,150.00', 'CR'],
];

test('HDFC layout: header, wrapped narration, two identical teas, summary', () => {
  const r = readStatement(HDFC, { fileName: 'Acct_Statement.xls' });
  assert.ok(r.ok);
  assert.equal(r.bank, 'HDFC Bank');
  assert.equal(r.last4, '1111');
  assert.equal(r.txns.length, 5);
  assert.equal(r.opening, 10000);
  assert.equal(r.closing, 58509.5);
  assert.deepEqual([r.from, r.to], ['2024-12-01', '2024-12-31'.slice(0, 8) + '05']);
  const sal = r.txns[1];
  assert.equal(sal.type, 'credit'); assert.equal(sal.amount, 50000);
  assert.match(sal.narration, /FOR NOVEMBER$/);
  assert.equal(r.txns[0].merchant, 'Test Cafe');
  assert.equal(r.txns[0].ref, '434900000101');
  assert.equal(r.txns[2].amount, 1200.5);
  assert.equal(r.debits, 1490.5); assert.equal(r.credits, 50000);
});

test('ICICI layout, newest first, comes back oldest first with the right opening balance', () => {
  const r = readStatement(ICICI_NEWEST_FIRST);
  assert.ok(r.ok);
  assert.equal(r.bank, 'ICICI Bank');
  assert.equal(r.last4, '2222');
  assert.deepEqual(r.txns.map((t) => [t.date, t.type, t.amount]), [
    ['2024-12-07', 'credit', 1000], ['2024-12-08', 'debit', 1000], ['2024-12-10', 'debit', 600]]);
  assert.equal(r.opening, 5000);
  assert.equal(r.closing, 4400);
});

test('SBI layout: text dates, ATM, UPI credit', () => {
  const r = readStatement(SBI);
  assert.ok(r.ok);
  assert.equal(r.bank, 'SBI');
  assert.equal(r.last4, '3333');
  assert.equal(r.txns.length, 3);
  assert.equal(r.txns[0].merchant, 'Fake Pharma');
  assert.equal(r.txns[1].merchant, 'ATM withdrawal');
  assert.equal(r.txns[2].type, 'credit');
  assert.equal(r.opening, 2000);
  assert.equal(r.closing, 1650);
});

test('Axis layout: DR / CR / BAL columns, opening and closing rows, totals ignored', () => {
  const r = readStatement(AXIS);
  assert.ok(r.ok);
  assert.equal(r.bank, 'Axis Bank');
  assert.equal(r.last4, '4444');
  assert.equal(r.txns.length, 2);
  assert.equal(r.opening, 3000);
  assert.equal(r.closing, 3600);
  assert.equal(r.txns[0].merchant, 'Fake Cinemas');
});

test('Kotak layout: one Amount column with a Dr/Cr marker', () => {
  const r = readStatement(KOTAK);
  assert.ok(r.ok);
  assert.equal(r.bank, 'Kotak');
  assert.equal(r.last4, '5555');
  assert.deepEqual(r.txns.map((t) => [t.type, t.amount]), [['debit', 350], ['credit', 2500]]);
  assert.equal(r.opening, 8000);
  assert.equal(r.closing, 10150);
});

test('unknown headers: no detection, then works with a user mapping', () => {
  const rows = [['When', 'What', 'Out', 'In', 'Left'], ['01/12/2024', 'Shop one', '100', '', '900'], ['02/12/2024', 'Pay in', '', '50', '950']];
  assert.equal(detectColumns(rows), null);
  const r = readStatement(rows, { map: { date: 0, narration: 1, debit: 2, credit: 3, balance: 4 }, headerIndex: 0 });
  assert.ok(r.ok);
  assert.equal(r.txns.length, 2);
  assert.equal(r.opening, 1000);
});

test('signed single Amount column without a balance', () => {
  const rows = [['Date', 'Description', 'Amount'], ['01/12/2024', 'Coffee', '-120.00'], ['02/12/2024', 'Refund', '40.00']];
  const r = readStatement(rows);
  assert.deepEqual(r.txns.map((t) => t.type), ['debit', 'credit']);
});

test('cells: amounts, dates, refs, merchants', () => {
  assert.equal(amountOf('1,234.50 Dr'), -1234.5);
  assert.equal(amountOf('₹ 99'), 99);
  assert.equal(amountOf('(500.00)'), -500);
  assert.equal(amountOf(''), null);
  assert.equal(dateOf('14/12/24'), '2024-12-14');
  assert.equal(dateOf(45640), '2024-12-14');
  assert.equal(dateOf(new Date(2024, 11, 14)), '2024-12-14');
  assert.equal(refOf('0000434900000101'), '434900000101');
  assert.equal(merchantOf('UPI/P2M/434900000401/FAKE CINEMAS/Paym/Axis Bank'), 'Fake Cinemas');
});

test('dedupe: Gmail/SMS rows are matched once each, by amount, day and account', () => {
  const r = readStatement(HDFC);
  const existing = [
    { date: '2024-12-05', type: 'debit', amount: 20, last4: '1111', ref: '434900000102', source: 'shortcut' },
    { date: '2024-12-01', type: 'debit', amount: 250, last4: '', ref: '', source: 'gmail' },
    { date: '2024-12-05', type: 'debit', amount: 1200.5, last4: '9999', ref: '', source: 'gmail' }, // other account
  ];
  const skip = matchExisting(r.txns, existing, r.last4);
  assert.deepEqual([...skip].sort(), [0, 3]);
  // Importing the same statement twice is caught by the row ids.
  assert.equal(statementRowId(r.txns[3], '1111') === statementRowId(r.txns[4], '1111'), false);
});

test('XLSX and old XLS files round-trip through SheetJS into the same rows', () => {
  for (const bookType of ['xlsx', 'biff8']) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(HDFC), 'Sheet1');
    const buf = XLSX.write(wb, { type: 'array', bookType });
    const back = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true });
    const rows = XLSX.utils.sheet_to_json(back.Sheets[back.SheetNames[0]], { header: 1, raw: true, defval: '' });
    const r = readStatement(rows);
    assert.equal(r.txns.length, 5, bookType);
  }
});

test('text PDF: columns rebuilt from word positions, header repeated on page 2', () => {
  // x positions loosely like a real statement; amounts right-aligned under their headers.
  const head = (y) => [
    { str: 'Date', x: 30, y, w: 20 }, { str: 'Narration', x: 90, y, w: 40 }, { str: 'Withdrawal', x: 330, y, w: 45 },
    { str: 'Amt.', x: 377, y, w: 18 }, { str: 'Deposit Amt.', x: 420, y, w: 55 }, { str: 'Closing Balance', x: 500, y, w: 65 },
  ];
  const p1 = [
    { str: 'HDFC BANK Ltd.', x: 30, y: 20, w: 70 }, { str: 'Account No : 50100099991111', x: 30, y: 35, w: 140 },
    ...head(80),
    { str: '01/12/24', x: 30, y: 100, w: 38 }, { str: 'UPI-TEST CAFE-testcafe@okaxis', x: 90, y: 100, w: 150 },
    { str: '250.00', x: 368, y: 100, w: 27 }, { str: '9,750.00', x: 528, y: 100, w: 37 },
    { str: '02/12/24', x: 30, y: 115, w: 38 }, { str: 'NEFT CR-ACME PAYROLL', x: 90, y: 115, w: 110 },
    { str: '50,000.00', x: 430, y: 115, w: 45 }, { str: '59,750.00', x: 524, y: 115, w: 41 },
    { str: 'SALARY DEC', x: 90, y: 127, w: 55 },
  ];
  const p2 = [
    ...head(40),
    { str: '05/12/24', x: 30, y: 60, w: 38 }, { str: 'POS FAKE MART', x: 90, y: 60, w: 70 },
    { str: '1,200.50', x: 358, y: 60, w: 37 }, { str: '58,549.50', x: 524, y: 60, w: 41 },
    { str: 'Opening Balance', x: 30, y: 200, w: 70 }, { str: '10,000.00', x: 120, y: 200, w: 45 },
  ];
  const rows = pdfItemsToRows([p1, p2]);
  const r = readStatement(rows);
  assert.ok(r.ok, JSON.stringify(rows));
  assert.equal(r.last4, '1111');
  assert.deepEqual(r.txns.map((t) => [t.date, t.type, t.amount, t.balance]), [
    ['2024-12-01', 'debit', 250, 9750], ['2024-12-02', 'credit', 50000, 59750], ['2024-12-05', 'debit', 1200.5, 58549.5]]);
  assert.match(r.txns[1].narration, /SALARY DEC/);
  assert.equal(r.opening, 10000);
});
