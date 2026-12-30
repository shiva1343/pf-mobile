// Parser unit tests. All messages are invented samples in the style of real alerts;
// account numbers, names and references are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMessage, parseEmail, parseStatement, parseDate, splitMessages, isDuplicate, cleanMerchant,
} from '../js/parser.js';

const cases = [
  // ---------- HDFC ----------
  {
    name: 'HDFC UPI sent',
    sms: 'Sent Rs.450.00\nFrom HDFC Bank A/C *4821\nTo SWIGGY LIMITED\nOn 14/12/24\nRef 434912345678\nNot You?\nCall 18002586161/SMS BLOCK UPI to 7308080808',
    want: { amount: 450, type: 'debit', last4: '4821', bank: 'HDFC Bank', date: '2024-12-14', merchant: 'Swiggy', ref: '434912345678', channel: 'upi' },
  },
  {
    name: 'HDFC credit card spend',
    sms: 'Rs.1,299.00 spent on HDFC Bank Card x7710 at AMAZON PAY INDIA on 2024-12-12:19:42:10. Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 7710 to 7308080808',
    want: { amount: 1299, type: 'debit', last4: '7710', accountType: 'card', date: '2024-12-12', merchant: 'Amazon Pay India' },
  },
  {
    name: 'HDFC account credited NEFT',
    sms: 'Update! INR 52,000.00 deposited in HDFC Bank A/c XX4821 on 01-DEC-24 for NEFT Cr-ACME0001234-ACME TECHNOLOGIES-SALARY DEC.Avl bal INR 61,230.55. Cheque deposits in A/C are subject to clearing',
    want: { amount: 52000, type: 'credit', last4: '4821', date: '2024-12-01', balance: 61230.55, channel: 'neft', merchant: 'Acme Technologies' },
  },
  {
    name: 'HDFC UPI received',
    sms: 'Received Rs.2000.00 in your HDFC Bank A/c xx4821 from riya.k@okaxis on 09-12-24. UPI Ref 434312398765. -HDFC Bank',
    want: { amount: 2000, type: 'credit', last4: '4821', merchant: 'Riya K', date: '2024-12-09', ref: '434312398765' },
  },
  {
    name: 'HDFC debit card ATM',
    sms: 'Rs.5000.00 withdrawn at ATM S1AN0123 using HDFC Bank Debit Card xx3301 on 10-12-2024. Avl bal Rs.14,560.10. Not you? Call 18002586161',
    want: { amount: 5000, type: 'debit', last4: '3301', merchant: 'ATM withdrawal', channel: 'atm', balance: 14560.1, date: '2024-12-10' },
  },
  // ---------- ICICI ----------
  {
    name: 'ICICI UPI debit',
    sms: 'ICICI Bank Acct XX902 debited for Rs 250.00 on 13-Dec-24; ZOMATO credited. UPI:434800112233. Call 18002662 for dispute. SMS BLOCK 902 to 9215676766.',
    want: { amount: 250, type: 'debit', last4: '902', merchant: 'Zomato', date: '2024-12-13', bank: 'ICICI Bank', ref: '434800112233' },
  },
  {
    name: 'ICICI credit card',
    sms: 'INR 3,450.00 spent using ICICI Bank Card XX5521 on 11-Dec-24 on IND*FLIPKART. Avl Limit: INR 1,12,340.00. If not you, call 1800 2080 / SMS BLOCK 5521 to 9215676766',
    want: { amount: 3450, type: 'debit', last4: '5521', accountType: 'card', balance: 112340, balanceKind: 'limit', date: '2024-12-11', merchant: 'Flipkart' },
  },
  {
    name: 'ICICI account credited',
    sms: 'Dear Customer, Acct XX902 is credited with Rs 1,500.00 on 08-Dec-24 from PRIYA SHARMA. UPI:434299887766-ICICI Bank.',
    want: { amount: 1500, type: 'credit', last4: '902', merchant: 'Priya Sharma', date: '2024-12-08' },
  },
  // ---------- SBI ----------
  {
    name: 'SBI UPI debit (no currency word)',
    sms: 'Dear UPI user A/C X6612 debited by 120.0 on date 15Dec24 trf to CHAI POINT Refno 435012349999. If not u? call 1800111109. -SBI',
    want: { amount: 120, type: 'debit', last4: '6612', merchant: 'Chai Point', date: '2024-12-15', bank: 'SBI', ref: '435012349999' },
  },
  {
    name: 'SBI UPI credit',
    sms: 'Dear SBI User, your A/c X6612-credited by Rs.750 on 12Dec24 transfer from AMIT VERMA Ref No 434711223344 -SBI',
    want: { amount: 750, type: 'credit', last4: '6612', merchant: 'Amit Verma', date: '2024-12-12' },
  },
  {
    name: 'SBI card spend',
    sms: 'Rs.899.00 spent on your SBI Credit Card ending 4410 at BOOKMYSHOW on 07/12/24. Trxn. not done by you? Report at https://sbicard.com/Dispute',
    want: { amount: 899, type: 'debit', last4: '4410', accountType: 'card', merchant: 'Bookmyshow', date: '2024-12-07' },
  },
  {
    name: 'SBI account debited with balance',
    sms: 'Your a/c no. XXXXXXXX6612 is debited for Rs.2,100.00 on 05-12-2024 and a/c XXXX7788 credited (IMPS Ref no 434001122334). Avl Bal Rs.9,876.00 -SBI',
    want: { amount: 2100, type: 'debit', last4: '6612', balance: 9876, channel: 'imps', date: '2024-12-05' },
  },
  // ---------- Axis ----------
  {
    name: 'Axis UPI P2M',
    sms: 'INR 340.00 debited\nA/c no. XX3390\n16-12-24, 08:15:22\nUPI/P2M/435112233445/BLINKIT\nNot you? SMS BLOCKUPI Cust ID to 919951860002\nAxis Bank',
    want: { amount: 340, type: 'debit', last4: '3390', merchant: 'Blinkit', date: '2024-12-16', ref: '435112233445', bank: 'Axis Bank' },
  },
  {
    name: 'Axis card spend',
    sms: 'Spent\nCard no. XX8812\nINR 2,499\n17-12-24 21:04:55\nMYNTRA\nAvl Lmt INR 48,210.50\nSMS BLOCK 8812 to 919951860002, if not you - Axis Bank',
    want: { amount: 2499, type: 'debit', last4: '8812', accountType: 'card', balance: 48210.5, balanceKind: 'limit' },
  },
  {
    name: 'Axis credit',
    sms: 'INR 10,000.00 credited to A/c no. XX3390 on 18-12-24 at 10:02:11 IST. Info- NEFT/AXISN1234/RAHUL MEHTA. Avl Bal- INR 22,345.67 - Axis Bank',
    want: { amount: 10000, type: 'credit', last4: '3390', balance: 22345.67, date: '2024-12-18', merchant: 'Rahul Mehta' },
  },
  // ---------- Kotak ----------
  {
    name: 'Kotak UPI sent',
    sms: 'Sent Rs.120.00 from Kotak Bank AC X5567 to rapido.bike@ybl on 19-12-24.UPI Ref 435399887711. Not you, https://kotak.com/fraud',
    want: { amount: 120, type: 'debit', last4: '5567', merchant: 'Rapido Bike', date: '2024-12-19', bank: 'Kotak' },
  },
  {
    name: 'Kotak received',
    sms: 'Received Rs.600.00 in your Kotak Bank AC X5567 from neha.s@okicici on 20-12-24.UPI Ref:435411223399.',
    want: { amount: 600, type: 'credit', last4: '5567', merchant: 'Neha S' },
  },
  {
    name: 'Kotak card',
    sms: 'Transaction of INR 1,050.00 done on Kotak Credit Card XX2201 at UBER INDIA on 21/12/2024. Avl limit INR 75,400.00',
    want: { amount: 1050, type: 'debit', last4: '2201', merchant: 'Uber India', accountType: 'card' },
  },
  // ---------- Others / UPI apps / wallets ----------
  {
    name: 'Paytm wallet',
    sms: 'Paid Rs.250 to Big Basket from Paytm Balance. Updated Balance: Paytm Wallet- Rs 1,050.20. More details: https://p.paytm.me/x',
    want: { amount: 250, type: 'debit', merchant: 'Big Basket', accountType: 'wallet', balance: 1050.2, bank: 'Paytm' },
  },
  {
    name: 'Amazon Pay UPI',
    sms: 'You have paid Rs 199.00 via Amazon Pay UPI to NETFLIX on 22-12-24. UPI Ref No 435611112222.',
    want: { amount: 199, type: 'debit', merchant: 'Netflix', date: '2024-12-22' },
  },
  {
    name: 'IDFC First debit',
    sms: 'Your A/C XXXXXXX1188 has been debited with INR 799.00 on 23-DEC-2024 towards UPI/435700001111/AIRTEL. New Bal: INR 4,560.00 -IDFC FIRST Bank',
    want: { amount: 799, type: 'debit', last4: '1188', bank: 'IDFC First', date: '2024-12-23', merchant: 'Airtel', balance: 4560 },
  },
  {
    name: 'Yes Bank NEFT credit',
    sms: 'INR 15,000.00 credited to your A/c XX4040 on 24-12-2024 by NEFT from GLOBEX SERVICES. Avl Bal INR 31,000.00 -YES BANK',
    want: { amount: 15000, type: 'credit', last4: '4040', merchant: 'Globex Services' },
  },
  {
    name: 'Refund on card',
    sms: 'Refund of Rs.499.00 from MYNTRA has been credited to your HDFC Bank Credit Card xx7710 on 26-12-24.',
    want: { amount: 499, type: 'credit', last4: '7710', merchant: 'Myntra' },
  },
  {
    name: 'Card bill payment received',
    sms: 'Dear Cardmember, payment of Rs 12,000.00 has been received towards your ICICI Bank Credit Card XX5521 on 27-Dec-24. Thank you.',
    want: { amount: 12000, type: 'credit', last4: '5521' },
  },
  {
    name: 'Amount with ₹ symbol',
    sms: '₹75.00 debited from A/c XX9001 to vpa chaiwala@paytm on 28-12-24 Ref 436300009999 -PNB',
    want: { amount: 75, type: 'debit', merchant: 'Chaiwala', bank: 'PNB', last4: '9001' },
  },
];

for (const c of cases) {
  test(c.name, () => {
    const r = parseMessage(c.sms, { date: '2024-12-31' });
    assert.ok(r, `should parse: ${c.sms}`);
    for (const [k, v] of Object.entries(c.want)) {
      if (v === undefined) continue;
      assert.equal(r[k], v, `${k} for "${c.name}" (got ${JSON.stringify(r[k])})`);
    }
  });
}

const ignored = [
  ['OTP', '123456 is your OTP for txn of Rs.2,000.00 at AMAZON on HDFC Bank card xx7710. Valid for 5 mins. Do not share.'],
  ['Mandate', 'Rs.649.00 will be debited from your A/c XX4821 on 05-01-25 for NETFLIX mandate. -HDFC Bank'],
  ['Collect request', 'SURESH has requested money from you on Google Pay. On approving, Rs.500 will be debited from your account.'],
  ['Declined', 'Your transaction of Rs.3,000.00 at CROMA on card XX7710 was declined due to insufficient limit.'],
  ['Promo', 'Get a pre-approved personal loan of up to Rs 5,00,000 at 10.5%. Apply now: http://x.y/z'],
  ['Bill due', 'Your ICICI Bank Credit Card XX5521 statement: Total Amount Due Rs 14,230.00, Minimum Amount Due Rs 720.00, due by 05-Jan-25.'],
  ['No amount', 'Dear customer, your account statement for Nov 2024 is ready.'],
];
for (const [name, sms] of ignored) {
  test(`ignores: ${name}`, () => assert.equal(parseMessage(sms), null));
}

test('UPI merchant followed by " - Bank" signature', () => {
  const r = parseMessage('INR 2,240.00 debited A/c no. XX5678 23-12-24, 11:00:00 UPI/P2M/912000000013/DMART - Axis Bank');
  assert.equal(r.merchant, 'Dmart');
});

test('fallback date when message has none', () => {
  const r = parseMessage('Rs.80 debited from A/c XX1111 to TEA STALL. Ref 123456789. -SBI', { date: '2025-01-02' });
  assert.equal(r.date, '2025-01-02');
});

test('parseDate formats', () => {
  assert.equal(parseDate('on 05/01/25'), '2025-01-05');
  assert.equal(parseDate('on 5-Jan-2025 at'), '2025-01-05');
  assert.equal(parseDate('on 05Jan25 '), '2025-01-05');
  assert.equal(parseDate('Jan 5, 2025'), '2025-01-05');
  assert.equal(parseDate('2025-01-05T10:00'), '2025-01-05');
  assert.equal(parseDate('31-02-25'), null);
});

test('cleanMerchant', () => {
  assert.equal(cleanMerchant('swiggy.instamart@icici'), 'Swiggy Instamart');
  assert.equal(cleanMerchant('ZOMATO PRIVATE LIMITED'), 'Zomato');
  assert.equal(cleanMerchant('A/c XX1234'), null);
  assert.equal(cleanMerchant('123456'), null);
});

test('splitMessages: blank-line separated and one-per-line', () => {
  const a = splitMessages('Sent Rs.10 from A/c X1 to A\n\nSent Rs.20 from A/c X1 to B');
  assert.equal(a.length, 2);
  const b = splitMessages('Rs.10 debited A/c X1\nRs.20 debited A/c X1\nRs.30 debited A/c X1');
  assert.equal(b.length, 3);
  const c = splitMessages('INR 340.00 debited\nA/c no. XX3390\nUPI/P2M/1/BLINKIT');
  assert.equal(c.length, 1);
});

test('dedupe: same SMS twice, SMS vs email, and two real purchases', () => {
  const s = 'Sent Rs.450.00 From HDFC Bank A/C *4821 To SWIGGY On 14/12/24 Ref 434912345678';
  const a = parseMessage(s);
  assert.ok(isDuplicate(a, parseMessage(s)));
  const email = parseEmail({
    subject: 'You have done a UPI txn. Check details!',
    body: 'Dear Customer, Rs.450.00 has been debited from account 4821 to VPA swiggy@icici on 14-12-24. Your UPI transaction reference number is 434912345678.',
  }).txn;
  assert.ok(email);
  assert.ok(isDuplicate(a, email), 'sms + email of same txn');
  const t1 = parseMessage('Rs.20.00 debited from A/c XX4821 at TEA STALL on 14-12-24');
  const t2 = parseMessage('Rs.20.00 debited from A/c XX4821 at METRO CARD on 14-12-24');
  assert.ok(!isDuplicate(t1, t2));
  const r1 = parseMessage('Sent Rs.20.00 From A/C *4821 To X On 14/12/24 Ref 111111111');
  const r2 = parseMessage('Sent Rs.20.00 From A/C *4821 To X On 14/12/24 Ref 222222222');
  assert.ok(!isDuplicate(r1, r2), 'different refs');
});

// ---------- E-mails ----------
test('HDFC HTML alert e-mail', () => {
  const body = `<html><head><style>p{color:red}</style></head><body><table><tr><td>
    <p>Dear Customer,</p><p>Greetings from HDFC Bank!</p>
    <p>Rs.1,299.00 has been debited from your HDFC Bank Credit Card ending 7710 towards AMAZON PAY INDIA on 12 Dec, 2024 at 19:42:10.</p>
    <p>If you did not authorize this transaction, please call 18002586161.</p>
    <p>Get 10% cashback up to Rs 500 on your next booking!</p></td></tr></table></body></html>`;
  const { txn } = parseEmail({ subject: 'Alert : Update on your HDFC Bank Credit Card', body, from: 'alerts@hdfcbank.net' });
  assert.ok(txn);
  assert.equal(txn.amount, 1299);
  assert.equal(txn.type, 'debit');
  assert.equal(txn.last4, '7710');
  assert.equal(txn.date, '2024-12-12');
  assert.equal(txn.bank, 'HDFC Bank');
});

test('ICICI plain-text e-mail with footer amounts', () => {
  const body = `Dear Customer,

Your ICICI Bank Credit Card XX5521 has been used for a transaction of INR 640.00 on Dec 20, 2024 at 13:22:01. Info: DOMINOS PIZZA.

The Available Credit Limit on your card is INR 1,05,000.00 and Total Credit Limit is INR 1,50,000.00.

Earn 5X rewards on dining with offers up to Rs 1,000.`;
  const { txn } = parseEmail({ subject: 'Transaction alert for your ICICI Bank Credit Card', body, from: 'credit_cards@icicibank.com', date: '2024-12-20' });
  assert.ok(txn);
  assert.equal(txn.amount, 640);
  assert.equal(txn.last4, '5521');
  assert.equal(txn.merchant, 'Dominos Pizza');
  assert.equal(txn.date, '2024-12-20');
});

test('Axis e-mail UPI credit', () => {
  const body = 'Dear Customer, INR 2,500.00 has been credited to your A/c no. XX3390 on 21-12-2024 by UPI/P2A/435800002222/KARAN S. Available balance INR 25,000.00. Regards, Axis Bank';
  const { txn } = parseEmail({ subject: 'Credit transaction alert', body, from: 'alerts@axisbank.com' });
  assert.equal(txn.type, 'credit');
  assert.equal(txn.amount, 2500);
  assert.equal(txn.merchant, 'Karan S');
  assert.equal(txn.balance, 25000);
});

test('Card statement e-mail becomes a bill', () => {
  const r = parseEmail({
    subject: 'Your HDFC Bank Credit Card Statement for December 2024',
    body: 'Dear Cardmember, your statement for card ending 7710 is ready. Total Amount Due: Rs. 14,230.50 Minimum Amount Due: Rs. 720.00 Payment Due Date: 05 Jan 2025.',
    from: 'emailstatements.cards@hdfcbank.net',
  });
  assert.ok(r.statement);
  assert.equal(r.statement.amountDue, 14230.5);
  assert.equal(r.statement.minDue, 720);
  assert.equal(r.statement.dueDate, '2025-01-05');
  assert.equal(r.statement.last4, '7710');
});

test('parseStatement returns null on non-statements', () => {
  assert.equal(parseStatement('Hello there, nothing due.'), null);
});
