// Parser for Indian bank / card / UPI / wallet SMS and alert e-mails.
// Pure functions, no DOM and no network: runs in the browser and in Node tests.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CUR = String.raw`(?:rs\.?|inr|₹)`;
const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

const BANKS = [
  ['HDFC Bank', /hdfc/i],
  ['ICICI Bank', /icici/i],
  ['SBI', /\bsbi\b|state bank|sbiinb|sbipsg|\bsbicrd|sbi card/i],
  ['Axis Bank', /\baxis/i],
  ['Kotak', /kotak|kmbl/i],
  ['Yes Bank', /yes ?bank|yesbnk/i],
  ['IDFC First', /idfc/i],
  ['IndusInd', /indusind|indus\b/i],
  ['PNB', /\bpnb\b|punjab national/i],
  ['Bank of Baroda', /bank of baroda|\bbob\b/i],
  ['Canara Bank', /canara/i],
  ['Union Bank', /union bank|unionb/i],
  ['Federal Bank', /federal/i],
  ['AU Bank', /\bau (?:small finance )?bank/i],
  ['RBL Bank', /\brbl/i],
  ['American Express', /american express|\bamex\b/i],
  ['OneCard', /onecard/i],
  ['Paytm', /paytm/i],
  ['Amazon Pay', /amazon pay(?! india)/i],
  ['PhonePe', /phonepe/i],
];

// Phrases that mean "this is not a completed transaction".
const NOT_TXN = [
  /\b(otp|one[- ]time password|verification code|passcode)\b/i,
  /\bwill be (debited|charged|deducted|auto[- ]?debited)\b/i,
  /\b(has|have) requested (money|payment|rs|inr|₹)/i,
  /\bcollect request\b/i,
  /\b(declined|failed|unsuccessful|could not be processed)\b/i,
  /\b(minimum amount due|total amount due|min\.? amt due|payment due date|is due (on|by)|due by)\b/i,
  /\bmandate\b.*\b(created|registered|set up)\b/i,
];
const SAFETY_FOOTER = /\b(?:never|do not|don'?t|pls do not|please do not|not to)\s+(?:share|disclose|tell)\b[^.]{0,40}?\b(?:otp|one[- ]time password|verification code|passcode|pin|cvv)\b[^.]*/gi;
const PROMO = /\b(offer|apply now|pre-?approved|win |cashback up to|limited period|click here to|loan of up to|upgrade your)\b/i;

const DEBIT_WORDS = /\b(debited|debit(?!\s*card)|spent|paid|sent|withdrawn|withdrawal|purchase[d]?|charged|deducted|txn of|transaction of|used for|dr\b\.?|transferred)/ig;
const CREDIT_WORDS = /\b(credited|credit(?!\s*card)|received|deposited|refund(?:ed)?|reversed|reversal|cashback of|cr\b\.?|added to)/ig;

function firstIndex(re, s) {
  re.lastIndex = 0;
  const m = re.exec(s);
  re.lastIndex = 0;
  return m ? m.index : -1;
}

export function toNumber(s) {
  if (s == null) return null;
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

const pad = (n) => String(n).padStart(2, '0');
function ymd(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Returns YYYY-MM-DD or null. Indian order (day first) for numeric dates.
export function parseDate(text) {
  let m = text.match(/\b(20\d{2})-(\d{2})-(\d{2})/);
  if (m) { const r = ymd(+m[1], +m[2], +m[3]); if (r) return r; }
  const mon = MONTHS.join('|');
  m = text.match(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?[-\s/]?(${mon})[a-z]*[-\s,/']*\s*(\d{4}|\d{2})\b`, 'i'));
  if (m) { const r = ymd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]); if (r) return r; }
  m = text.match(new RegExp(String.raw`\b(${mon})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b`, 'i'));
  if (m) { const r = ymd(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]); if (r) return r; }
  m = text.match(/(?<![\d,.])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/);
  if (m) { const r = ymd(+m[3], +m[2], +m[1]); if (r) return r; }
  return null;
}

export function detectBank(text, sender = '') {
  const hay = `${sender} ${text}`;
  for (const [name, re] of BANKS) if (re.test(hay)) return name;
  return null;
}

const BAL_RE = new RegExp(
  String.raw`\b(avl\.?\s*bal(?:ance)?|avail(?:able)?\.?\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|updated balance|clear bal(?:ance)?|net bal(?:ance)?|bal(?:ance)?|avl\.?\s*l(?:i)?m(?:i)?t|available (?:credit )?limit|avl\.?\s*cr\.?\s*lmt)\b[^\d₹]{0,25}?${CUR}?\s*(-?)${NUM}`,
  'ig');

function extractBalance(text) {
  BAL_RE.lastIndex = 0;
  const found = [];
  let m;
  while ((m = BAL_RE.exec(text))) {
    const label = m[1].toLowerCase();
    found.push({
      start: m.index, end: m.index + m[0].length,
      value: toNumber(m[3]) * (m[2] === '-' ? -1 : 1),
      kind: /l(i)?m(i)?t/.test(label) ? 'limit' : 'balance',
    });
  }
  return found;
}

function extractLast4(text) {
  const pats = [
    /\b(?:a\/c|ac|acct|account|card|a\/c no|card no|acc)\.?\s*(?:no\.?\s*)?(?:number\s*)?(?:ending\s*(?:with|in)?\s*)?[:\-\s]*[x*•.]+\s*(\d{3,6})\b/i,
    /\b(?:ending|ending with|ending in)\s*[:\-\s]*[x*]*(\d{4})\b/i,
    /\b[x*]{1,}(\d{4})\b/i,
    /\b(?:a\/c|acct|account|card)\s*(?:no\.?\s*)?[:\-\s]*\d{0,2}[x*]+(\d{3,6})\b/i,
  ];
  for (const p of pats) {
    const m = text.match(p);
    if (m) return m[1].slice(-4);
  }
  return null;
}

function extractRef(text) {
  const m = text.match(/\b(?:upi\s*ref(?:erence)?(?:\s*no)?|ref(?:erence)?\s*(?:no|number|id|#)?|rrn|utr(?:\s*no)?|txn\s*(?:id|no|ref)|transaction\s*(?:id|ref(?:erence)?(?:\s*no)?)|imps\s*ref(?:\s*no)?)\s*[:.#-]?\s*(?:is\s*)?([a-z0-9]*\d[a-z0-9]{5,})/i);
  if (m) return m[1].toUpperCase();
  const c = text.match(/\bupi[:\s-]+(\d{9,})/i);
  if (c) return c[1];
  const u = text.match(/\bupi\/(?:p2[ma]\/|dr\/|cr\/)?(\d{9,})\//i);
  if (u) return u[1];
  return null;
}

const STOP = String.raw`(?=\s+on\b|\s+via\b|\s+ref\b|\s+refno|\s+upi\b|\s+using\b|\s+thru\b|\s+through\b|\s+for\s+(?:rs|inr|upi)|\s+dated\b|\s+at\s+\d|\s+avl|\s+avail|\s+bal|\s+info|\s+not you|\s+if not|\s+-\s|\s*\(|\.\s|\.$|,|;|\s+\d{1,2}[-/]\d|\s+\d{1,2}[a-z]{3}\d{2}|\s+txn|\s+from\s|\s+has\b|\s+is\b|\s+was\b|\s+have\b|$)`;
const NAME = String.raw`([a-z0-9][\w .&'@*/+-]{1,48}?)`;

const MERCHANT_DEBIT = [
  new RegExp(String.raw`\b(?:neft|imps|rtgs)\s*(?:cr|dr)?[-/][a-z0-9]+[-/]([a-z][^/\-.]{2,40}?)(?=\s*[-/]|\.|,|\s+avl|$)`, 'i'),
  new RegExp(String.raw`\bupi\/(?:(?:p2[ma]|dr)\/)?\d{6,}\/([^/]{2,40}?)(?=\s*\/|\.\s|\.$|,|;|\s+-\s|\s+(?:avl|available|not you|on|ref|if)\b|$)`, 'i'),
  new RegExp(String.raw`;\s*([a-z0-9][\w .&'@-]{1,40}?)\s+credited`, 'i'),
  new RegExp(String.raw`\b(?:at|@)\s+${NAME}${STOP}`, 'i'),
  new RegExp(String.raw`\b(?:trf to|transfer to|transferred to|paid to|sent to|to vpa|towards|to)\s+(?:vpa\s+|a\/c\s+|beneficiary\s+)?${NAME}${STOP}`, 'i'),
  new RegExp(String.raw`\binfo[:\s-]+${NAME}${STOP}`, 'i'),
  new RegExp(String.raw`\bon\s+([a-z][\w .&'*-]{2,40}?)${STOP}`, 'i'),
];
const MERCHANT_CREDIT = [
  new RegExp(String.raw`\b(?:neft|imps|rtgs)\s*(?:cr|dr)?[-/][a-z0-9]+[-/]([a-z][^/\-.]{2,40}?)(?=\s*[-/]|\.|,|\s+avl|$)`, 'i'),
  new RegExp(String.raw`\bupi\/(?:(?:p2a|cr)\/)?\d{6,}\/([^/]{2,40}?)(?=\s*\/|\.\s|\.$|,|;|\s+-\s|\s+(?:avl|available|not you|on|ref|if)\b|$)`, 'i'),
  new RegExp(String.raw`\b(?:from|by)\s+(?:vpa\s+|a\/c\s+)?${NAME}${STOP}`, 'i'),
  new RegExp(String.raw`\binfo[:\s-]+${NAME}${STOP}`, 'i'),
];

const NOT_MERCHANT = /^(your|the|a\/c|ac|acct|account|card|bank|you|ur|self|xx|rs|inr|upi|neft|imps|vpa|beneficiary|date|hdfc bank|icici bank|axis bank|kotak|sbi|on|a)\b|\b(a\/c|acct|account|card no|bank a\/c)\b|^[x*\d\s-]+$/i;

export function cleanMerchant(raw) {
  if (!raw) return null;
  let s = String(raw).trim().replace(/^[\s:.\-]+|[\s:.\-,;]+$/g, '');
  s = s.replace(/^(ind\*|pos\s+|ecom\s+|upi-)/i, '');
  if (s.includes('@')) s = s.split('@')[0];
  s = s.replace(/[._]+/g, ' ').replace(/\b(pvt|private)\s*(ltd|limited)?\b\.?/ig, '').replace(/\b(ltd|limited)\b\.?/ig, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length < 2 || NOT_MERCHANT.test(s)) return null;
  if (/^\d+$/.test(s.replace(/\s/g, ''))) return null;
  if (s === s.toUpperCase() || s === s.toLowerCase()) {
    s = s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
  }
  return s.slice(0, 40);
}

function extractMerchant(text, type) {
  const pats = type === 'credit' ? MERCHANT_CREDIT : MERCHANT_DEBIT;
  for (const p of pats) {
    const re = new RegExp(p.source, 'ig');
    let m;
    while ((m = re.exec(text))) {
      const c = cleanMerchant(m[1]);
      if (c) return c;
    }
  }
  return null;
}

function detectChannel(text) {
  const t = text.toLowerCase();
  if (/\batm\b|cash withdrawal|withdrawn/.test(t)) return 'atm';
  if (/\bupi\b|vpa|@ok|@ybl|@paytm|@ibl|@axl/.test(t)) return 'upi';
  if (/\bneft\b/.test(t)) return 'neft';
  if (/\bimps\b/.test(t)) return 'imps';
  if (/\brtgs\b/.test(t)) return 'rtgs';
  if (/wallet|paytm balance|amazon pay balance/.test(t)) return 'wallet';
  if (/credit card|debit card|\bcard\b/.test(t)) return 'card';
  return null;
}

export function normalize(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\bRs\s*\.\s*/gi, 'Rs.')
    .replace(/\bINR(?=\d)/gi, 'INR ')
    .trim();
}

/**
 * Parse one SMS (or a short alert) into a transaction, or null if it isn't one.
 * opts.date: fallback ISO date (when the text has none), opts.sender: SMS sender id.
 */
export function parseMessage(input, opts = {}) {
  const text = normalize(input);
  if (!text || text.length < 12) return null;
  // Safety footers ("Never share your OTP") appear on real transaction alerts; drop them first.
  const forCheck = text.replace(SAFETY_FOOTER, ' ');
  if (NOT_TXN.some((re) => re.test(forCheck))) return null;

  const balances = extractBalance(text);
  // Mask balance phrases so their amounts aren't taken as the transaction amount.
  let masked = text;
  for (const b of balances.slice().reverse()) {
    masked = masked.slice(0, b.start) + ' '.repeat(b.end - b.start) + masked.slice(b.end);
  }

  let amount = null;
  const am = masked.match(new RegExp(`${CUR}\\s*${NUM}`, 'i'));
  if (am) amount = toNumber(am[1]);
  if (amount == null) {
    const fb = masked.match(new RegExp(String.raw`\b(?:debited|credited|withdrawn|spent|paid)\s*(?:by|for|with|of)?\s*${NUM}\b`, 'i'));
    if (fb) amount = toNumber(fb[1]);
  }
  if (amount == null || amount <= 0) return null;

  const di = firstIndex(DEBIT_WORDS, masked);
  const ci = firstIndex(CREDIT_WORDS, masked);
  let type = null;
  if (di >= 0 && (ci < 0 || di < ci)) type = 'debit';
  else if (ci >= 0) type = 'credit';
  if (!type) return null;
  if (PROMO.test(text) && !/\b(debited|credited|spent|sent|received)\b/i.test(text)) return null;

  const last4 = extractLast4(text);
  const isCard = /credit card|debit card|\bcard\b/i.test(text) && !/\bupi\b/i.test(text);
  const isWallet = /wallet|paytm balance|amazon pay balance/i.test(text);
  const bal = balances[0] || null;

  return {
    amount,
    type,
    merchant: detectChannel(text) === 'atm' ? 'ATM withdrawal' : extractMerchant(masked, type),
    last4,
    accountType: isWallet ? 'wallet' : isCard ? 'card' : 'bank',
    bank: detectBank(text, opts.sender),
    date: parseDate(text) || opts.date || null,
    balance: bal ? bal.value : null,
    balanceKind: bal ? bal.kind : null,
    ref: extractRef(text),
    channel: detectChannel(text),
    raw: text,
  };
}

/** Card statement e-mail -> {amountDue, minDue, dueDate, last4, bank} or null. */
export function parseStatement(input, opts = {}) {
  const text = normalize(input);
  const due = text.match(new RegExp(String.raw`total (?:amount )?(?:due|payable)\s*(?:is|:|-|of)?\s*${CUR}?\s*${NUM}`, 'i'));
  if (!due) return null;
  const min = text.match(new RegExp(String.raw`min(?:imum)?\.? (?:amount |amt\.? )?due\s*(?:is|:|-|of)?\s*${CUR}?\s*${NUM}`, 'i'));
  const dd = text.match(/(?:payment )?due (?:date|by|on)\s*(?:is|:|-)?\s*([^.;]{6,24})/i);
  return {
    kind: 'statement',
    amountDue: toNumber(due[1]),
    minDue: min ? toNumber(min[1]) : null,
    dueDate: (dd && parseDate(dd[1])) || null,
    last4: extractLast4(text),
    bank: detectBank(text, opts.sender),
  };
}

/** Remove <script>/<style>/<head> blocks in one linear pass (no backtracking regex). */
function dropBlocks(html) {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    const m = /<(script|style|head)\b/g;
    m.lastIndex = i;
    const hit = m.exec(lower);
    if (!hit) return out + html.slice(i);
    out += `${html.slice(i, hit.index)} `;
    const end = lower.indexOf(`</${hit[1]}`, hit.index);
    if (end < 0) return out; // unclosed block: drop the rest
    const close = lower.indexOf('>', end);
    i = close < 0 ? html.length : close + 1;
  }
}

/**
 * Strip an HTML e-mail body down to text. Every pattern here runs in linear time: a tag
 * can't contain '<', so a stray '<' in text never makes a match scan to the end.
 */
export function htmlToText(html) {
  return dropBlocks(String(html || ''))
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#8377;|&#x20b9;/gi, '₹')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/&#\d+;/g, ' ');
}

/**
 * Parse an alert e-mail. Long bodies carry greetings, footers and offers, so we try
 * each sentence-ish window that contains both an amount and a debit/credit word.
 */
export function parseEmail({ subject = '', body = '', from = '', date = null } = {}) {
  // Cap the work: alerts put the transaction near the top, and huge bodies are newsletters.
  const raw = String(body || '').slice(0, 400000);
  const text = normalize(/<[a-z][^<>]*>/i.test(raw) ? htmlToText(raw) : raw).slice(0, 20000);
  const statement = /statement/i.test(subject) ? parseStatement(`${subject}. ${text}`, { sender: from }) : null;
  if (statement) return { statement };
  const whole = parseMessage(`${text}`, { date, sender: from });
  const short = text.length < 400 ? whole : null;
  if (short) return { txn: short };
  const parts = text.split(/(?<=[.!])\s+(?=[A-Z])|\s{2,}/);
  for (let i = 0; i < Math.min(parts.length, 300); i++) {
    const win = parts.slice(i, i + 3).join(' ');
    if (!new RegExp(CUR, 'i').test(parts[i]) && !/debited|credited/i.test(parts[i])) continue;
    const t = parseMessage(win, { date, sender: from });
    if (t) {
      if (!t.bank) t.bank = detectBank(`${subject} ${text}`, from);
      if (!t.last4) t.last4 = extractLast4(text);
      return { txn: t };
    }
  }
  return whole ? { txn: whole } : {};
}

/** Split pasted text into separate messages. */
export function splitMessages(text) {
  const chunks = String(text || '').split(/\n\s*\n+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const c of chunks) {
    const lines = c.split('\n').map((s) => s.trim()).filter(Boolean);
    const withAmt = lines.filter((l) => new RegExp(`${CUR}\\s*\\d`, 'i').test(l));
    if (lines.length > 1 && withAmt.length === lines.length) out.push(...lines);
    else out.push(c);
  }
  return out;
}

/** Key used to spot the same transaction arriving twice (SMS + e-mail, re-paste). */
export function dedupeKey(t) {
  return [t.date || '', t.type, Number(t.amount).toFixed(2), t.last4 || ''].join('|');
}

/** True if a and b describe the same transaction. */
export function isDuplicate(a, b) {
  if (a.raw && b.raw && a.raw === b.raw) return true;
  if (a.ref && b.ref) return a.ref === b.ref && Math.abs(a.amount - b.amount) < 0.005;
  if (dedupeKey(a) !== dedupeKey(b)) return false;
  // Same day/amount/account. Different known merchants -> two real purchases.
  if (a.merchant && b.merchant && a.merchant.toLowerCase() !== b.merchant.toLowerCase()) return false;
  return true;
}
