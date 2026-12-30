// Read a statement file into table rows, in the browser, on the phone. The PDF and Excel
// libraries are vendored (vendor/) and only loaded when a statement is imported.
import { pdfItemsToRows, detectColumns } from './statement.js';

export class NeedPassword extends Error {
  constructor(wrong) { super(wrong ? 'Wrong password' : 'Password needed'); this.name = 'NeedPassword'; this.wrong = !!wrong; }
}

let xlsxReady = null;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxReady) {
    xlsxReady = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/xlsx.full.min.js', import.meta.url).href;
      s.onload = () => res(window.XLSX);
      s.onerror = () => { xlsxReady = null; rej(new Error('Couldn’t load the spreadsheet reader. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
  }
  return xlsxReady;
}

let pdfReady = null;
async function loadPdf() {
  if (!pdfReady) {
    pdfReady = import('../vendor/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    }).catch((e) => { pdfReady = null; throw e; });
  }
  return pdfReady;
}

const isPdf = (file, bytes) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
  || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46); // %PDF

async function pdfRows(bytes, password) {
  const lib = await loadPdf();
  let doc;
  try {
    // The password is used for this one read and never kept.
    // pdf.js hands the buffer to its worker, so give it a copy (the bytes may be tried again)
    doc = await lib.getDocument({ data: bytes.slice(), password: password || undefined, isEvalSupported: false, disableFontFace: true }).promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw new NeedPassword(e.code === lib.PasswordResponses.INCORRECT_PASSWORD);
    throw new Error('That PDF couldn’t be opened.');
  }
  const pages = [];
  try {
    for (let p = 1; p <= Math.min(doc.numPages, 60); p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      pages.push(tc.items.filter((it) => it.str != null).map((it) => ({
        str: it.str, x: it.transform[4], y: vp.height - it.transform[5], w: it.width || 0,
      })));
    }
  } finally { doc.destroy(); }
  if (!pages.some((p) => p.length)) throw new Error('This PDF is a scanned image, so there’s no text to read. Download the statement as Excel or CSV instead.');
  return pdfItemsToRows(pages);
}

async function sheetRows(bytes) {
  const XLSX = await loadXLSX();
  let wb;
  // Real Excel files (zip XLSX, or old OLE XLS) keep their typed cells. Anything else is text
  // (CSV, tab-separated, or an HTML table saved as .xls): read it raw, or SheetJS would turn
  // 01/12/24 into 12 January the US way.
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  const opts = zip || ole ? { type: 'array', cellDates: true } : { type: 'array', raw: true, cellDates: false };
  try { wb = XLSX.read(bytes, opts); } catch (e) {
    if (/password|encrypt/i.test(String(e && e.message))) throw new Error('This spreadsheet is password-protected. Open it, save a copy without a password, or download the PDF or CSV instead.');
    throw new Error('That file couldn’t be read as a spreadsheet.');
  }
  // Use the sheet whose header we recognise (else the longest one).
  let best = null;
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false });
    const det = detectColumns(rows);
    const score = (det ? 100000 : 0) + rows.length;
    if (!best || score > best.score) best = { rows, score };
  }
  return best ? best.rows : [];
}

/**
 * PDF bytes -> rows, trying each password in turn (no password first). passwords: [string].
 * Returns { rows, index } (index of the password that worked, -1 for none needed).
 * Throws NeedPassword when none of them opens it. Passwords are used and dropped, never kept.
 */
export async function pdfRowsTrying(bytes, passwords = []) {
  const tries = [null, ...passwords];
  for (let i = 0; i < tries.length; i++) {
    try {
      return { rows: await pdfRows(bytes, tries[i]), index: i - 1 };
    } catch (e) {
      if (!(e && e.name === 'NeedPassword')) throw e;
    }
  }
  throw new NeedPassword(passwords.length > 0);
}

/** File -> rows. Throws NeedPassword for a locked PDF. */
export async function fileToRows(file, password) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > 20 * 1024 * 1024) throw new Error('That file is over 20 MB. Download one month at a time.');
  return isPdf(file, bytes) ? pdfRows(bytes, password) : sheetRows(bytes);
}
