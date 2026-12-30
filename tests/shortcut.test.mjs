// Checks the iOS Shortcut (built by tools/build_shortcut.py) on made-up SMS, and the app's
// handling of the link it opens. The Shortcut has no sender or OTP filter any more: only a loose
// "looks like money" ICU regex, so Safari doesn't open for every chat message. Passbook's
// parser then decides what is a transaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseMessage } from '../js/parser.js';

const py = readFileSync(new URL('../tools/build_shortcut.py', import.meta.url), 'utf8');
const pattern = py.match(/^MONEY_PATTERN = r'([^']*)'/m)[1];
// ICU "(?i)" prefix → JS flag.
const money = new RegExp(pattern.replace(/^\(\?i\)/, ''), 'iu');

const real = [
  ['AX-HDFCBK-S', 'Sent Rs.450.00 From HDFC Bank A/C *1234 To SWIGGY On 14/12/24 Ref 434900000001 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808'],
  ['VM-ICICIT', 'INR 1,234.00 spent using ICICI Bank Card XX9876 on 14-Dec-24 on AMAZON. Avl Limit: INR 50,000.00. If not you, call 1800 2662/SMS BLOCK 9876 to 9215676766'],
  ['JD-SBIUPI-S', 'Dear UPI user A/C X5678 debited by 50.0 on date 14Dec24 trf to CHAI POINT Refno 434912345678. If not u? call 1800111109. -SBI'],
  ['AD-KOTAKB-S', 'Rs.120.00 debited from a/c XX4444 on 12-12-24 to VPA chai@upi. UPI Ref 400000000009. Never share your OTP with anyone. -Kotak Bank'],
  ['VK-AXISBK', 'INR 40.00 debited A/c no. XX2222 14-12-24 10:15:01 UPI/P2M/434900000002/ZOMATO Not you? SMS BLOCKUPI Cust ID to 919951860002 Axis Bank'],
];

test('lets real Indian bank SMS through (any sender prefix/suffix)', () => {
  for (const [s, body] of real) assert.ok(money.test(body), s);
});

test('stays quiet for ordinary chat messages', () => {
  for (const t of ['See you at 7?', 'Happy birthday!!', 'Call me when free', 'Your Uber is arriving']) {
    assert.ok(!money.test(t), t);
  }
});

test('the parser still takes txns whose footer says "never share your OTP"', () => {
  const t = parseMessage(real[3][1], { sender: real[3][0] });
  assert.ok(t);
  assert.equal(t.amount, 120);
  assert.equal(t.type, 'debit');
});

test('the parser still drops real OTP messages', () => {
  assert.equal(parseMessage('482913 is the OTP for your Kotak txn of Rs 500. Do not share it with anyone.'), null);
  assert.equal(parseMessage('Your OTP is 123456 for a transaction of INR 999.00 at FLIPKART. Valid for 5 mins.'), null);
});

test('parser takes every sample', () => {
  for (const [s, body] of real) assert.ok(parseMessage(body, { sender: s }), s);
});

test('signed shortcut file is in the repo, with no import question but the address', () => {
  const f = new URL('../shortcuts/Passbook-SMS.shortcut', import.meta.url);
  assert.ok(existsSync(f));
  assert.equal(readFileSync(f).subarray(0, 4).toString(), 'AEA1');
  assert.ok(!/DEFAULT_BANKS|Sender'\)/.test(py), 'no bank list or Sender property any more');
  assert.match(py, /WFWorkflowNoInputBehaviorAskForInput/);
});
