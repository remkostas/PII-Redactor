/**
 * Pattern-based PII detectors.
 *
 * A missed item leaks data, a false positive costs one click in the review step.
 * Where the two conflict, these detectors flag the item and mark it "medium".
 *
 * @typedef {{
 *   id: string,
 *   category: 'iban'|'email'|'phone'|'card',
 *   text: string,
 *   start: number,
 *   end: number,
 *   confidence: 'high'|'medium',
 *   selected: boolean
 * }} Hit
 */

// Horizontal spaces and dashes that turn up inside numbers copied from PDFs and Word.
const SPACE = ' \\t\\u00a0\\u2007\\u2009\\u202f';
const DASH = '\\-\\u2010-\\u2015';
const IS_SEPARATOR = new RegExp(`[${SPACE}${DASH}.]`);
const IS_ALNUM = /[\p{L}\p{N}]/u;
const IS_DIGIT = /\d/;

// Replaces text that is already claimed, so later detectors cannot match it.
const BLANK = '\uffff';

function hit(category, text, start, end, confidence, selected = true) {
  return { category, text: text.slice(start, end), start, end, confidence, selected };
}

function blankOut(text, start, end) {
  return text.slice(0, start) + BLANK.repeat(end - start) + text.slice(end);
}

/**
 * Read exactly `count` characters accepted by `accepts`, starting at `start` and
 * skipping one separator (or, if allowed, one line break) between them.
 * Returns the characters without separators and the end offset, or null.
 */
function readGrouped(text, start, count, accepts, allowLineBreak = false) {
  let chars = '';
  let i = start;
  while (true) {
    if (i >= text.length || !accepts.test(text[i])) return null;
    chars += text[i++];
    if (chars.length === count) return { chars, end: i };
    if (allowLineBreak) {
      const lineBreak = /^[ \t]?\r?\n[ \t]?/.exec(text.slice(i, i + 4));
      if (lineBreak) { i += lineBreak[0].length; continue; }
    }
    if (i < text.length && IS_SEPARATOR.test(text[i])) i++;
  }
}

// ── IBAN ─────────────────────────────────────────────────────────────────────

const IBAN_LENGTHS = {
  AD:24, AE:23, AL:28, AT:20, AZ:28, BA:20, BE:16, BG:22, BH:22, BR:29,
  BY:28, CH:21, CR:22, CY:28, CZ:24, DE:22, DK:18, DO:28, EE:20, EG:29,
  ES:24, FI:18, FO:18, FR:27, GB:22, GE:22, GI:23, GL:18, GR:27, GT:28,
  HR:21, HU:28, IE:22, IL:23, IQ:23, IS:26, IT:27, JO:30, KW:30, KZ:20,
  LB:28, LC:32, LI:21, LT:20, LU:20, LV:21, LY:25, MC:27, MD:24, ME:22,
  MK:19, MR:27, MT:31, MU:30, NL:18, NO:15, PK:24, PL:28, PS:29, PT:25,
  QA:29, RO:24, RS:22, SA:24, SC:31, SD:18, SE:24, SI:19, SK:24, SM:27,
  ST:25, SV:28, TL:23, TN:24, TR:26, UA:29, VA:22, VG:24, XK:20,
};

export function isValidIban(chars) {
  const s = chars.toUpperCase();
  if (IBAN_LENGTHS[s.slice(0, 2)] !== s.length) return false;
  let remainder = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) {
    const value = IS_DIGIT.test(c) ? c : String(c.charCodeAt(0) - 55); // A=10 … Z=35
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function detectIbans(text) {
  const hits = [];
  const startRe = new RegExp(`[A-Za-z]{2}[${SPACE}]?\\d[${SPACE}]?\\d`, 'g');
  let m;
  while ((m = startRe.exec(text)) !== null) {
    const start = m.index;
    startRe.lastIndex = start + 1;
    const length = IBAN_LENGTHS[text.slice(start, start + 2).toUpperCase()];
    if (!length) continue;

    // The country fixes the length, so text after the IBAN can never be swallowed.
    const full = readGrouped(text, start, length, /[A-Za-z0-9]/, true);
    if (full && isValidIban(full.chars)) {
      hits.push(hit('iban', text, start, full.end, 'high'));
      startRe.lastIndex = full.end;
      continue;
    }

    // Right country, length and shape but wrong check digits: probably a typo.
    const typo = readGrouped(text, start, length, /[A-Za-z0-9]/);
    const standsAlone = typo
      && !(start > 0 && IS_ALNUM.test(text[start - 1]))
      && !(typo.end < text.length && IS_ALNUM.test(text[typo.end]));
    if (standsAlone && typo.chars.slice(4).replace(/\D/g, '').length >= 10) {
      hits.push(hit('iban', text, start, typo.end, 'medium'));
      startRe.lastIndex = typo.end;
    }
  }
  return hits;
}

// ── Credit card ───────────────────────────────────────────────────────────────

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// 16 digits passes for any issuer; other lengths need a matching issuer prefix.
const CARD_SHAPES = [
  { length: 16, prefix: /^[2-9]/ },
  { length: 15, prefix: /^3[47]/ },              // American Express
  { length: 14, prefix: /^3(?:0[0-5]|[689])/ },  // Diners Club
  { length: 19, prefix: /^(?:4|6)/ },            // Visa, UnionPay, Maestro
  { length: 13, prefix: /^4/ },                  // older Visa
];

function detectCards(text) {
  const hits = [];
  let i = 0;
  while (i < text.length) {
    if (!IS_DIGIT.test(text[i]) || (i > 0 && IS_ALNUM.test(text[i - 1]))) { i++; continue; }
    let found = null;
    for (const { length, prefix } of CARD_SHAPES) {
      const run = readGrouped(text, i, length, IS_DIGIT);
      if (!run || !prefix.test(run.chars)) continue;
      if (run.end < text.length && IS_DIGIT.test(text[run.end])) continue;
      if (/^(\d)\1+$/.test(run.chars) || !luhn(run.chars)) continue;
      found = run;
      break;
    }
    if (found) hits.push(hit('card', text, i, found.end, 'high'));
    i = found ? found.end : i + 1;
  }
  return hits;
}

// ── Email ─────────────────────────────────────────────────────────────────────

function detectEmails(text) {
  const re = /[\p{L}\p{N}_][\p{L}\p{N}._%+'\-]{0,63}@(?:[\p{L}\p{N}\-]{1,63}\.){1,8}\p{L}{2,}/gu;
  return [...text.matchAll(re)]
    .map(m => hit('email', text, m.index, m.index + m[0].length, 'high'));
}

// ── Phone ─────────────────────────────────────────────────────────────────────

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0?[1-9]|1[0-2])';
const DATE_RES = [
  new RegExp(`(?<!\\d)(?<!\\d[.\\/\\-])${DAY}([.\\/\\-])${MONTH}\\1(?:19|20)\\d{2}(?!\\d)`, 'g'),
  // A two-digit year only counts as a date if no further number group follows.
  new RegExp(`(?<!\\d)(?<!\\d[.\\/\\-])${DAY}([.\\/\\-])${MONTH}\\1\\d{2}(?=\\s+\\d{1,2}:\\d{2}|(?![.\\/\\-]?\\d|[ \\t]\\d))`, 'g'),
];

const JOINT = `[${SPACE}]?[${DASH}./()]{0,2}[${SPACE}]?`;
const PHONE_RES = [
  // +49 170 …, 0049 170 …, +49 (0)40 …
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?:\\+|00)(?:${JOINT}\\d){7,}`, 'gu'), international: true },
  // 040 7621 0034, (040) 76210034, 040/76210034
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\d[.,])\\(?0\\d(?:${JOINT}\\d){5,}`, 'gu') },
  // (212) 555-0123, 212-555-0123
  { re: new RegExp(`(?<![\\p{L}\\p{N}])(?:\\(\\d{3}\\)[${SPACE}]?|\\d{3}[${DASH}.])\\d{3}[${DASH}.]\\d{4}(?!\\d)`, 'gu') },
];

// Numbers introduced as an order or invoice number are listed, but not pre-selected.
const REFERENCE_LABEL = /(?:order|invoice|reference|ref|customer|bestellung|bestell|auftrags?|rechnungs?|kunden|artikel|bestelling|factuur|klant)[ \-]?(?:number|nummer|no|nr)?[.:#]*\s*$/i;

function detectPhones(text) {
  // Dates share the 01.12.2026 shape with phone numbers.
  let work = text;
  for (const re of DATE_RES) work = work.replace(re, m => BLANK.repeat(m.length));

  const hits = [];
  for (const { re, international } of PHONE_RES) {
    for (const m of work.matchAll(re)) {
      const digits = m[0].replace(/\D/g, '').length;
      // An unbroken long run is a tracking or reference number. A spaced one may be
      // two phone numbers next to each other, so that one stays in.
      if (digits > 15 && /^\+?\d+$/.test(m[0])) continue;
      const labelled = !m[0].startsWith('+')
        && REFERENCE_LABEL.test(text.slice(Math.max(0, m.index - 30), m.index));
      const confidence = international && digits >= 9 && !labelled ? 'high' : 'medium';
      const end = m.index + m[0].length;
      hits.push(hit('phone', text, m.index, end, confidence, !labelled));
      work = blankOut(work, m.index, end);
    }
  }
  return hits;
}

// ── Public API ────────────────────────────────────────────────────────────────

// Order matters: each detector only sees what earlier ones left over.
const DETECTORS = [
  ['iban', detectIbans],
  ['card', detectCards],
  ['email', detectEmails],
  ['phone', detectPhones],
];

/**
 * Run all detectors against `text` and return hits for the enabled categories.
 * Hits never overlap and are sorted by position.
 * @param {string} text
 * @param {string[]} categories - subset of ['iban','email','phone','card']
 * @returns {Hit[]}
 */
export function scan(text, categories) {
  const hits = [];
  let rest = text;
  for (const [category, detect] of DETECTORS) {
    const enabled = categories.includes(category);
    for (const h of detect(rest)) {
      // A certain hit in a disabled category still blocks the others, so that
      // part of an IBAN is not reported as a phone number.
      if (!enabled && h.confidence !== 'high') continue;
      rest = blankOut(rest, h.start, h.end);
      if (enabled) hits.push(h);
    }
  }
  return hits
    .sort((a, b) => a.start - b.start)
    .map((h, n) => ({ id: `${h.category}-${n}`, ...h }));
}
