// Statement PDF passwords (pure, no DOM, no storage, no network).
//
// Banks lock e-mailed statements with a password built from your details, and the e-mail
// says how ("first 4 letters of your name in capitals + DDMM of your date of birth"). Here:
//   parseHint(text)          -> formats the e-mail describes, likeliest first
//   candidates(fmts, details, ctx) -> [{ format, password }] to try
//   formatOf(password, details, ctx) -> a format that gives this password, or ''
// A format is tokens joined by "+", e.g. "NAME4+DDMM". Unknown parts are kept as literal text.
// The details (name, birth date, card digits, PAN, customer ID, mobile) are the user's own,
// typed on the phone and kept in its local storage only; nothing here stores or sends them.

export const TOKENS = {
  NAME4: 'First 4 letters of your name, CAPITALS',
  name4: 'First 4 letters of your name, small letters',
  Name4: 'First 4 letters of your name, first one capital',
  NAME: 'Your first name, CAPITALS',
  name: 'Your first name, small letters',
  DDMM: 'Birth day and month, e.g. 1504',
  DDMMYY: 'Birth date, e.g. 150490',
  DDMMYYYY: 'Birth date, e.g. 15041990',
  YYYY: 'Birth year',
  CARD4: 'Last 4 digits of the card',
  ACCT4: 'Last 4 digits of the account',
  PAN: 'PAN, CAPITALS',
  pan: 'PAN, small letters',
  CUSTID: 'Customer ID / CRN',
  MOB4: 'Last 4 digits of your mobile',
  MOB5: 'Last 5 digits of your mobile',
};

/** Common Indian bank / card formats, tried when the e-mail gives no hint (or it fails). */
export const COMMON_FORMATS = [
  'NAME4+DDMM', 'name4+DDMM', 'DDMMYYYY', 'CUSTID', 'NAME4+CARD4', 'DDMMYYYY+CARD4', 'CARD4+DDMM',
  'MOB5+DDMMYY', 'PAN', 'NAME4+DDMMYYYY', 'name4+DDMMYYYY', 'DDMMYY', 'NAME4+DDMMYY', 'name4+CARD4',
  'Name4+DDMM', 'pan', 'DDMM+CARD4', 'CARD4+DDMMYYYY', 'NAME4+MOB4', 'CUSTID+DDMM', 'ACCT4+DDMM', 'NAME4+ACCT4',
];

const lettersOf = (name) => String(name || '').trim().split(/\s+/)[0].replace(/[^a-z]/gi, '');
const digits = (s) => String(s || '').replace(/\D/g, '');

/** Values of each token for these details. Card / account tokens can have several values. */
function values(details = {}, ctx = {}) {
  const first = lettersOf(details.name);
  const [y, m, d] = String(details.dob || '').split('-');
  const dob = y && m && d ? { DD: d.padStart(2, '0'), MM: m.padStart(2, '0'), YYYY: y, YY: y.slice(-2) } : null;
  const cards = [...new Set([ctx.last4, ...(details.cards || [])].map((c) => digits(c).slice(-4)).filter((c) => c.length === 4))];
  const accts = [...new Set([ctx.last4, ...(ctx.accounts || [])].map((c) => digits(c).slice(-4)).filter((c) => c.length === 4))];
  const mob = digits(details.mobile);
  const n4 = first.slice(0, 4);
  return {
    NAME4: n4.length === 4 ? [n4.toUpperCase()] : [], name4: n4.length === 4 ? [n4.toLowerCase()] : [],
    Name4: n4.length === 4 ? [n4[0].toUpperCase() + n4.slice(1).toLowerCase()] : [],
    NAME: first ? [first.toUpperCase()] : [], name: first ? [first.toLowerCase()] : [],
    DDMM: dob ? [dob.DD + dob.MM] : [], DDMMYY: dob ? [dob.DD + dob.MM + dob.YY] : [],
    DDMMYYYY: dob ? [dob.DD + dob.MM + dob.YYYY] : [], YYYY: dob ? [dob.YYYY] : [],
    CARD4: cards, ACCT4: accts,
    PAN: details.pan ? [String(details.pan).trim().toUpperCase()] : [], pan: details.pan ? [String(details.pan).trim().toLowerCase()] : [],
    CUSTID: details.custId ? [String(details.custId).trim()] : [],
    MOB4: mob.length >= 4 ? [mob.slice(-4)] : [], MOB5: mob.length >= 5 ? [mob.slice(-5)] : [],
  };
}

export const splitFormat = (f) => String(f || '').split('+').map((p) => p.trim()).filter(Boolean);

/** Passwords a format gives (several when there are several cards). [] if a detail is missing. */
export function expand(format, details, ctx = {}) {
  const v = values(details, ctx);
  let outs = [''];
  for (const part of splitFormat(format)) {
    const opts = Object.prototype.hasOwnProperty.call(TOKENS, part) ? v[part] : [part];
    if (!opts.length) return [];
    outs = outs.flatMap((o) => opts.map((x) => o + x));
  }
  return outs.filter(Boolean);
}

/** [{ format, password }] for these formats, without repeats. */
export function candidates(formats, details, ctx = {}) {
  const seen = new Set(); const out = [];
  for (const f of formats) {
    for (const pw of expand(f, details, ctx)) {
      if (seen.has(pw)) continue;
      seen.add(pw); out.push({ format: f, password: pw });
    }
  }
  return out;
}

// ---------- reading the hint ----------

const NUMW = '(?:4|four)';
const PIECES = [
  // name
  { re: new RegExp(String.raw`(?:first|1st)\s+${NUMW}\s+(?:letters|characters|alphabets|chars)\s+of\s+(?:your|the|card\s*holder'?s?|customer'?s?)?\s*(?:first\s+)?name`, 'i'), kind: 'name' },
  { re: /\bfirst\s+name\b/i, kind: 'fullname' },
  // date of birth
  { re: /\b(?:dd\s*[-/.]?\s*mm\s*[-/.]?\s*yyyy)\b/i, kind: 'DDMMYYYY' },
  { re: /\b(?:dd\s*[-/.]?\s*mm\s*[-/.]?\s*yy)\b/i, kind: 'DDMMYY' },
  { re: /\b(?:dd\s*[-/.]?\s*mm)\b|\bdate\s+and\s+month\b|\bday\s+and\s+month\b/i, kind: 'DDMM' },
  { re: /\b(?:date\s+of\s+birth|birth\s*date|dob)\b/i, kind: 'dob' },
  { re: /\byear\s+of\s+birth\b|\byyyy\b/i, kind: 'YYYY' },
  // numbers
  { re: new RegExp(String.raw`last\s+${NUMW}\s+digits\s+of\s+(?:your\s+)?(?:\w+\s+){0,2}card`, 'i'), kind: 'CARD4' },
  { re: new RegExp(String.raw`last\s+${NUMW}\s+digits\s+of\s+(?:your\s+)?(?:\w+\s+){0,2}(?:account|a\/c)`, 'i'), kind: 'ACCT4' },
  { re: /last\s+(?:5|five)\s+digits\s+of\s+(?:your\s+)?(?:registered\s+)?mobile/i, kind: 'MOB5' },
  { re: new RegExp(String.raw`last\s+${NUMW}\s+digits\s+of\s+(?:your\s+)?(?:registered\s+)?mobile`, 'i'), kind: 'MOB4' },
  { re: /\bpan\b(?!\s*india)/i, kind: 'PAN' },
  { re: /\b(?:customer\s*(?:id|identification|relationship\s*number)|cust\.?\s*id|crn|client\s*id|user\s*id)\b/i, kind: 'CUSTID' },
];

/** The bit of the e-mail that talks about the password (or '' if none). */
export function hintText(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const i = t.search(/password|protected|to open|to view the (?:attached|statement)/i);
  return i < 0 ? '' : t.slice(Math.max(0, i - 200), i + 500);
}

/**
 * Formats described by an e-mail, likeliest first ([] when it doesn't say).
 * The order of the pieces follows the text ("name ... followed by date of birth").
 */
export function parseHint(text) {
  const t = hintText(text);
  if (!t) return [];
  const found = [];
  const taken = [];
  for (const p of PIECES) {
    const m = t.match(p.re);
    if (!m) continue;
    const at = m.index; const end = at + m[0].length;
    if (taken.some(([a, b]) => at < b && end > a)) continue; // e.g. "dd mm" inside "ddmmyyyy"
    const group = /^(DDMMYYYY|DDMMYY|DDMM|dob|YYYY)$/.test(p.kind) ? 'dob' : p.kind === 'fullname' ? 'name' : p.kind;
    if (found.some((f) => f.group === group)) continue;
    taken.push([at, end]);
    found.push({ kind: p.kind, group, at, window: t.slice(Math.max(0, at - 30), end + 60) });
  }
  if (!found.length) return [];
  found.sort((a, b) => a.at - b.at);
  // a lone date-of-birth mention without a format: try the usual ones
  const opts = found.map((f) => {
    if (f.kind === 'name') {
      if (/small|lower\s*case|lowercase/i.test(f.window)) return ['name4'];
      if (/capital|upper\s*case|uppercase|caps\b|block letters/i.test(f.window)) return ['NAME4'];
      return ['NAME4', 'name4'];
    }
    if (f.kind === 'fullname') return /small|lower/i.test(f.window) ? ['name'] : ['NAME', 'name'];
    if (f.kind === 'dob') return ['DDMM', 'DDMMYYYY', 'DDMMYY'];
    if (f.kind === 'PAN') return /small|lower/i.test(f.window) ? ['pan'] : ['PAN', 'pan'];
    return [f.kind];
  });
  let outs = [''];
  for (const o of opts) outs = outs.flatMap((x) => o.map((y) => (x ? `${x}+${y}` : y)));
  return outs.slice(0, 12);
}

/** Which format gives this password (to remember the format, never the password). */
export function formatOf(password, details, ctx = {}, extra = []) {
  if (!password) return '';
  const tried = new Set();
  const forms = [...extra, ...COMMON_FORMATS];
  // every 1- and 2-token combination too
  const keys = Object.keys(TOKENS);
  for (const a of keys) { forms.push(a); for (const b of keys) forms.push(`${a}+${b}`); }
  for (const f of forms) {
    if (tried.has(f)) continue;
    tried.add(f);
    if (expand(f, details, ctx).includes(password)) return f;
  }
  return '';
}

/** Plain words for a format, e.g. "First 4 letters of your name, CAPITALS + Birth day and month". */
export const describeFormat = (f) => splitFormat(f).map((p) => TOKENS[p] || `“${p}”`).join(' + ');
