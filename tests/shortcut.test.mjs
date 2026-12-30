// Checks the filter the iOS Shortcut uses (built by tools/build_shortcut.py) on made-up SMS.
// The Shortcut runs an ICU regex "(?is)^(?=.*(BANKS))(?=.*(TXN))(?!.*(NOT))"; JS supports the
// same lookaheads, with the i/s flags passed separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const py = readFileSync(new URL('../tools/build_shortcut.py', import.meta.url), 'utf8');
const constant = (name) => py.match(new RegExp(`^${name} = '([^']*)'`, 'm'))[1];
const filter = (banks) => new RegExp(`^(?=.*(${banks}))(?=.*(${constant('TXN_WORDS')}))(?!.*(${constant('NOT_WORDS')}))`, 'is');

const runs = (banks, sender, body) => filter(banks).test(`${sender}\n${body}`);

test('fires for a chosen bank by sender code', () => {
  assert.ok(runs('KOTAKB', 'AD-KOTAKB', 'Rs.120.00 debited from a/c XX4444 on 12-12-24 to VPA chai@upi. UPI Ref 400000000009.'));
});

test('fires for a chosen bank by name in the text when sender is unknown', () => {
  assert.ok(runs('KOTAKB|Kotak', '', 'Sent Rs.75 from Kotak Bank AC X4444 to snacks@upi on 13-12-24.'));
});

test('ignores OTP messages from the same bank', () => {
  assert.ok(!runs('KOTAKB|Kotak', 'VM-KOTAKB', '482913 is the OTP for your Kotak txn of Rs 500. Do not share.'));
});

test('ignores banks that are handled by Gmail', () => {
  assert.ok(!runs('KOTAKB|Kotak', 'JD-HDFCBK', 'Rs.450.00 debited from HDFC Bank A/c XX1111 on 14-12-24.'));
});

test('ignores non-transaction messages from the bank', () => {
  assert.ok(!runs('KOTAKB|Kotak', 'AX-KOTAKB', 'Your Kotak card statement is ready. Download the app to view it.'));
});

test('default bank list covers the major banks', () => {
  const banks = constant('DEFAULT_BANKS');
  for (const [s, b] of [['AD-HDFCBK', 'Rs 10 debited'], ['VM-ICICIT', 'INR 20 spent'], ['JD-SBIUPI', 'debited by 30'], ['AX-AXISBK', 'INR 40 debited'], ['VK-KOTAKB', 'Sent Rs.50']]) {
    assert.ok(runs(banks, s, b), s);
  }
});

test('signed shortcut file is in the repo', () => {
  const f = new URL('../shortcuts/Passbook-SMS.shortcut', import.meta.url);
  assert.ok(existsSync(f));
  assert.equal(readFileSync(f).subarray(0, 4).toString(), 'AEA1');
});
