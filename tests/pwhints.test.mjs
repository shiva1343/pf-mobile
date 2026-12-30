// Statement password hints and candidates, with made-up details.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHint, candidates, expand, formatOf, COMMON_FORMATS, describeFormat } from '../js/pwhints.js';

const ME = { name: 'Test Kumar', dob: '1990-04-15', cards: ['4321', '8765'], pan: 'ABCDE1234F', custId: '99887766', mobile: '9000012345' };

const HINTS = [
  ['The password is the first 4 letters of your name in CAPITALS followed by your date of birth in DDMM format.', 'NAME4+DDMM', 'TEST1504'],
  ['To open the attachment, enter the first four letters of your name (in small letters) and the date and month of your birth.', 'name4+DDMM', 'test1504'],
  ['Your statement is password protected. Password: your date of birth in DDMMYYYY format.', 'DDMMYYYY', '15041990'],
  ['The statement is protected. Use the last 4 digits of your credit card followed by DDMM of your date of birth.', 'CARD4+DDMM', '43211504'],
  ['Please use your PAN in capitals as the password to view the attached statement.', 'PAN', 'ABCDE1234F'],
  ['The password to open this e-statement is your Customer ID.', 'CUSTID', '99887766'],
  ['Password is the last 5 digits of your registered mobile number followed by your date of birth in DDMMYY format.', 'MOB5+DDMMYY', '12345150490'],
  ['Password: date of birth (DDMMYYYY) followed by the last 4 digits of your card.', 'DDMMYYYY+CARD4', '150419904321'],
];

for (const [text, fmt, pw] of HINTS) {
  test(`hint → ${fmt}`, () => {
    const f = parseHint(`Dear Customer, your statement is attached. ${text} Regards, Bank`);
    assert.equal(f[0], fmt, JSON.stringify(f));
    assert.ok(expand(fmt, ME).includes(pw));
  });
}

test('no hint → no formats; common formats still give candidates', () => {
  assert.deepEqual(parseHint('Please find attached your statement for November.'), []);
  const c = candidates(COMMON_FORMATS, ME);
  assert.ok(c.length > 15);
  assert.ok(c.some((x) => x.password === 'test1504' && x.format === 'name4+DDMM'));
  assert.equal(new Set(c.map((x) => x.password)).size, c.length);
});

test('a vague "date of birth" tries the usual date shapes; name case unknown tries both', () => {
  const f = parseHint('Password is the first 4 letters of your name followed by your date of birth.');
  assert.ok(f.includes('NAME4+DDMM') && f.includes('name4+DDMMYYYY'), f.join(','));
});

test('card from the e-mail is tried first; missing details give no candidate', () => {
  const c = candidates(['CARD4+DDMM'], ME, { last4: '1111' });
  assert.equal(c[0].password, '11111504');
  assert.deepEqual(expand('PAN', { name: 'X' }), []);
});

test('formatOf works out the format from a typed password (format kept, not the password)', () => {
  assert.equal(formatOf('TEST1504', ME), 'NAME4+DDMM');
  assert.equal(formatOf('87651504', ME), 'CARD4+DDMM');
  assert.equal(formatOf('nothing-like-it', ME), '');
  assert.match(describeFormat('NAME4+DDMM'), /First 4 letters.*CAPITALS.*Birth day and month/);
});

test('normCards: arrays, older comma lists, junk', async () => {
  const { normCards } = await import('../js/gmailstmt.js');
  assert.deepEqual(normCards(['4321', '8765']), ['4321', '8765']);
  assert.deepEqual(normCards('4321, 8765'), ['4321', '8765']);
  assert.deepEqual(normCards(['4321,8765', '4321', '12', '', null]), ['4321', '8765']);
  assert.deepEqual(normCards('XXXX XXXX XXXX 4321'), ['4321']);
  assert.deepEqual(normCards(undefined), []);
});
