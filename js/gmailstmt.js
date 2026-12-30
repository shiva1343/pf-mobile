// Statements from Gmail: download the PDF, unlock it with the user's details, read it.
//
// The user's details, the remembered password formats and any password they chose to
// remember live in this phone's localStorage only. They are never put in a URL, a request,
// a log line or the backup file.
import { parseHint, candidates, formatOf, COMMON_FORMATS } from './pwhints.js';

const K_DETAILS = 'pf-stmt-details';
const K_FORMATS = 'pf-stmt-formats';
const K_PASSWORDS = 'pf-stmt-passwords';

const readLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

/** Card last-4s from an array or a comma/space list (older saves); digits only, unique. */
export const normCards = (c) => [...new Set((Array.isArray(c) ? c : [c]).flatMap((x) => String(x ?? '').split(/[^\d]+/))
  .map((x) => x.slice(-4)).filter((x) => x.length === 4))];
export const getDetails = () => {
  const d = readLS(K_DETAILS, {}) || {};
  if (d.cards == null) return d;
  const cards = normCards(d.cards);
  if (JSON.stringify(cards) !== JSON.stringify(d.cards)) writeLS(K_DETAILS, { ...d, cards }); // migrate older saves
  return { ...d, cards };
};
export function setDetails(d) {
  const clean = {
    name: String(d.name || '').trim().slice(0, 80),
    dob: /^\d{4}-\d{2}-\d{2}$/.test(d.dob || '') ? d.dob : '',
    cards: normCards(d.cards),
    pan: String(d.pan || '').trim().toUpperCase().slice(0, 10),
    custId: String(d.custId || '').trim().slice(0, 30),
    mobile: String(d.mobile || '').replace(/\D/g, '').slice(-10),
  };
  writeLS(K_DETAILS, clean);
  return clean;
}
export const hasDetails = (d = getDetails()) => !!(d.name || d.dob || (d.cards && d.cards.length) || d.pan || d.custId || d.mobile);

/** Sender key: the e-mail address, lower case. */
export const senderOf = (from) => String((String(from || '').match(/<([^>]+)>/) || [, from])[1] || '').trim().toLowerCase();

export const getFormats = () => readLS(K_FORMATS, {});
export function setFormat(sender, format) {
  const f = getFormats();
  if (format) f[sender] = String(format).trim().slice(0, 80); else delete f[sender];
  writeLS(K_FORMATS, f);
}
export const savedPasswordFor = (sender) => readLS(K_PASSWORDS, {})[sender] || '';
export const hasSavedPassword = (sender) => !!savedPasswordFor(sender);
export function savePassword(sender, pw) {
  const p = readLS(K_PASSWORDS, {});
  if (pw) p[sender] = pw; else delete p[sender];
  writeLS(K_PASSWORDS, p);
}
export function forgetAll() { [K_DETAILS, K_FORMATS, K_PASSWORDS].forEach((k) => { try { localStorage.removeItem(k); } catch {} }); }

const isCardMail = (subject, body) => /credit\s*card|card\s*statement|\bcard\b.*\bstatement\b/i.test(subject) || /credit card statement/i.test(String(body).slice(0, 1500));
const last4In = (text) => ((String(text).match(/(?:ending(?:\s+with)?|xx+|\*{2,}|x{2,}|no\.?\s*[x*]+)\s*(\d{4})\b/i) || [])[1] || '');

/**
 * Try to open and read one statement PDF.
 * mail: { from, subject, body, statement }; bytes: Uint8Array.
 * opts: { password (typed now), accounts: [last4], readRows(bytes, passwords) }.
 * Returns { status: 'ok'|'password'|'error', rows?, format?, detail, hintFormats, isCard, last4 }.
 */
export async function unlock(mail, bytes, opts) {
  const sender = senderOf(mail.from);
  const hintFormats = parseHint(`${mail.subject}\n${mail.body}`);
  const isCard = isCardMail(mail.subject, mail.body);
  const last4 = (mail.statement && mail.statement.last4) || last4In(`${mail.subject} ${mail.body}`);
  const details = getDetails();
  const ctx = { last4, accounts: opts.accounts || [] };
  const list = [];
  if (opts.password) list.push({ format: '', password: opts.password, typed: true });
  const saved = savedPasswordFor(sender);
  if (saved && saved !== opts.password) list.push({ format: '', password: saved, saved: true });
  if (!opts.password) {
    const remembered = getFormats()[sender];
    const forms = [...(remembered ? [remembered] : []), ...hintFormats, ...COMMON_FORMATS];
    for (const c of candidates([...new Set(forms)], details, ctx)) if (!list.some((x) => x.password === c.password)) list.push(c);
  }
  const base = { hintFormats, isCard, last4, sender };
  try {
    const { rows, index } = await opts.readRows(bytes, list.map((c) => c.password));
    const used = index >= 0 ? list[index] : null;
    let format = used ? used.format : '';
    if (used && used.typed) format = formatOf(used.password, details, ctx, hintFormats);
    return { ...base, status: 'ok', rows, format, typed: !!(used && used.typed), locked: index >= 0 };
  } catch (e) {
    if (e && e.name === 'NeedPassword') {
      return { ...base, status: 'password', detail: opts.password ? 'That password didn’t open it.' : hasDetails(details) ? 'None of the usual formats worked.' : 'Add your details in Statement passwords.' };
    }
    return { ...base, status: 'error', detail: (e && e.message) || 'Couldn’t read it.' };
  }
}
