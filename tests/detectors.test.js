import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, isValidIban } from '../js/detectors.js';
import { apply } from '../js/masker.js';

const ALL = ['iban', 'email', 'phone', 'card'];
const redact = (text, categories = ALL) =>
  apply(text, scan(text, categories).filter(h => h.selected));

// All numbers below are published examples or made up.
const cases = {
  'IBAN in a sentence': ['Pay to DE89 3704 0044 0532 0130 00 please', 'Pay to [IBAN] please'],
  'IBAN followed by a BIC': ['IBAN DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX', 'IBAN [IBAN] BIC COBADEFFXXX'],
  'unspaced IBAN followed by a BIC': ['DE89370400440532013000 BIC COBADEFFXXX', '[IBAN] BIC COBADEFFXXX'],
  'IBAN glued to its label': ['IBANDE89370400440532013000', 'IBAN[IBAN]'],
  'lowercase IBAN': ['de89 3704 0044 0532 0130 00', '[IBAN]'],
  'two IBANs on one line': ['DE89 3704 0044 0532 0130 00 NL91 ABNA 0417 1643 00', '[IBAN] [IBAN]'],
  'IBAN wrapped over two lines': ['DE89 3704 0044\n0532 0130 00', '[IBAN]'],
  'IBAN with non-breaking spaces': ['DE89\u00a03704\u00a00044\u00a00532\u00a00130\u00a000', '[IBAN]'],
  'IBAN with a typo': ['DE88 3704 0044 0532 0130 00', '[IBAN]'],
  'IBAN then a phone number': ['DE89 3704 0044 0532 0130 00 040 76210034', '[IBAN] [PHONE]'],

  'email': ['mail jan@example.com now', 'mail [EMAIL] now'],
  'email with umlauts': ['jörg.müller@bücher.example', '[EMAIL]'],
  'email at the end of a sentence': ['Write to jan@example.co.uk.', 'Write to [EMAIL].'],
  'email in brackets': ['Jan <jan+test@example.com>', 'Jan <[EMAIL]>'],
  'phone number inside an email': ['0401234567@example.com', '[EMAIL]'],

  'German mobile, international': ['Tel +49 170 1234567', 'Tel [PHONE]'],
  'international with (0)': ['+49 (0)40 7621 0034', '[PHONE]'],
  'international with 00': ['0049 40 76210034', '[PHONE]'],
  'area code in brackets': ['Tel (040) 7621 0034', 'Tel [PHONE]'],
  'area code with slash': ['Tel 040/76210034', 'Tel [PHONE]'],
  'area code with spaced dash': ['040 - 7621 0034', '[PHONE]'],
  'area code with en dash': ['040\u201376210034', '[PHONE]'],
  'Dutch number': ['020-1234567', '[PHONE]'],
  'French number in pairs': ['01.23.45.67.89', '[PHONE]'],
  'US number': ['Call (212) 555-0123', 'Call [PHONE]'],

  'Visa': ['4111 1111 1111 1111', '[CARD]'],
  'Visa followed by an expiry date': ['4111 1111 1111 1111 12/28', '[CARD] 12/28'],
  'Amex unspaced': ['378282246310005', '[CARD]'],
  'Amex spaced': ['3782 822463 10005', '[CARD]'],
  'card right after a phone number': ['+49 170 1234567 4111 1111 1111 1111', '[PHONE] [CARD]'],

  'date and time': ['Datum 01.12.2026 10:30', 'Datum 01.12.2026 10:30'],
  'short date and time': ['01.12.26 10:30', '01.12.26 10:30'],
  'ISO date and time': ['2026-12-01 08:15:00', '2026-12-01 08:15:00'],
  'date followed by a phone number': ['01.12.2026 040 76210034', '01.12.2026 [PHONE]'],
  'amounts': ['EUR 1.012.345,67 and 0.12345678', 'EUR 1.012.345,67 and 0.12345678'],
  'card number with a wrong check digit': ['4111 1111 1111 1112', '4111 1111 1111 1112'],
  'plain text': ['Room 12, floor 3, 20095 Hamburg', 'Room 12, floor 3, 20095 Hamburg'],
};

for (const [name, [input, expected]] of Object.entries(cases)) {
  test(name, () => assert.equal(redact(input), expected));
}

test('order numbers are listed but not pre-selected', () => {
  const hits = scan('Bestellung 0012345678', ALL);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].selected, false);
});

test('an IBAN with wrong check digits is marked as uncertain', () => {
  assert.equal(scan('DE88 3704 0044 0532 0130 00', ALL)[0].confidence, 'medium');
});

test('disabled categories are not reported, also not as something else', () => {
  assert.deepEqual(scan('DE89 3704 0044 0532 0130 00', ['phone', 'card']), []);
});

test('offsets match the text, ids are unique and hits never overlap', () => {
  const text = 'a@b.example DE89 3704 0044 0532 0130 00\n040/76210034, 4111111111111111 c@d.example';
  const hits = scan(text, ALL);
  assert.equal(hits.length, 5);
  assert.equal(new Set(hits.map(h => h.id)).size, hits.length);
  hits.forEach((h, i) => {
    assert.equal(text.slice(h.start, h.end), h.text);
    if (i) assert.ok(hits[i - 1].end <= h.start);
  });
});

test('IBAN checksum', () => {
  for (const iban of ['GB82WEST12345698765432', 'FR1420041010050500013M02606', 'NO9386011117947',
    'CH9300762011623852957', 'AT611904300234573201', 'BE68539007547034', 'ES9121000418450200051332',
    'MT84MALT011000012345MTLCAST001S']) assert.ok(isValidIban(iban), iban);
  assert.ok(!isValidIban('GB82WEST12345698765431'));
});

test('large inputs stay fast', () => {
  for (const chunk of ['lorem ipsum 2026 ', '0 ', 'a', '1', 'DE89 ', 'a.', '+49 ']) {
    const text = chunk.repeat(Math.ceil(200_000 / chunk.length));
    const t = performance.now();
    scan(text, ALL);
    const ms = performance.now() - t;
    assert.ok(ms < 3000, `${JSON.stringify(chunk)} took ${Math.round(ms)} ms`);
  }
});
