/**
 * Plain-text primitives for fixed-width (dot-matrix) receipts.
 *
 * A "line" is an array of segments: { t: string, b?: boolean, w?: boolean }
 *   b = bold (ESC E), w = double width (ESC W 1, each char takes 2 columns).
 * Everything is ASCII-only: the LQ-310's built-in fonts have no emoji/Unicode.
 */

const UNICODE_TO_ASCII = {
  '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201B': "'",
  '\u201C': '"', '\u201D': '"', '\u201E': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u2022': '*', '\u00B7': '.', '\u2026': '...',
  '\u00A0': ' ', '\u2009': ' ', '\u202F': ' ',
  '\u00D7': 'x', '\u20A8': 'Rs', '\u00A9': '(c)',
};

const UNICODE_PATTERN = new RegExp(`[${Object.keys(UNICODE_TO_ASCII).join('')}]`, 'g');

// Printable ASCII, keeping deliberate runs of spaces used for alignment.
const toAsciiKeepSpaces = (value) => {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(UNICODE_PATTERN, (c) => UNICODE_TO_ASCII[c])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // combining accents
    .replace(/[^\x20-\x7E]/g, ''); // anything else (emoji, symbols)
};

/** Convert free text (names, notes) to single-spaced printable ASCII. */
export const toAscii = (value) => toAsciiKeepSpaces(value).replace(/ {2,}/g, ' ').trim();

export const seg = (t, style = {}) => ({ t: toAsciiKeepSpaces(t), b: !!style.b, w: !!style.w });

/** A whole line in one style. */
export const line = (text = '', style = {}) => [seg(text, style)];

/** Columns a line occupies on paper. */
export const lineWidth = (ln) => ln.reduce((n, s) => n + s.t.length * (s.w ? 2 : 1), 0);

export const lineText = (ln) => ln.map((s) => s.t).join('');

export const fit = (text, width) => {
  const s = toAsciiKeepSpaces(text);
  return s.length > width ? `${s.slice(0, Math.max(0, width - 1))}.` : s;
};

export const padRight = (text, width) => fit(text, width).padEnd(width, ' ');
export const padLeft = (text, width) => fit(text, width).padStart(width, ' ');

export const center = (text, width) => {
  const s = fit(text, width);
  const left = Math.floor((width - s.length) / 2);
  return ' '.repeat(left) + s;
};

/** "Label ......... value" style row of exact width. */
export const spread = (left, right, width) => {
  const r = fit(right, width);
  const l = fit(left, Math.max(0, width - r.length - 1));
  return l + ' '.repeat(Math.max(1, width - l.length - r.length)) + r;
};

/** Word-wrap to a width; long words are hard-split. */
export const wrap = (text, width, maxLines = Infinity) => {
  const words = toAscii(text).split(' ').filter(Boolean);
  const lines = [];
  let current = '';
  for (let word of words) {
    while (word.length > width) {
      if (current) { lines.push(current); current = ''; }
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!current) current = word;
    else if (current.length + 1 + word.length <= width) current += ` ${word}`;
    else { lines.push(current); current = word; }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = fit(`${kept[maxLines - 1]}...`, width);
    return kept;
  }
  return lines.length ? lines : [''];
};

/** Pad a styled line out to an exact column width (used for side-by-side blocks). */
export const padLine = (ln, width) => {
  const w = lineWidth(ln);
  return w >= width ? ln : [...ln, seg(' '.repeat(width - w))];
};

/** Place two blocks of lines side by side. */
export const sideBySide = (leftLines, rightLines, leftWidth, gap = 2) => {
  const rows = Math.max(leftLines.length, rightLines.length);
  const out = [];
  for (let i = 0; i < rows; i += 1) {
    const left = padLine(leftLines[i] || [], leftWidth + gap);
    out.push([...left, ...(rightLines[i] || [])]);
  }
  return out;
};

// ---------------------------------------------------------------------------
// Number & date formats (fixed, so output never depends on the PC's locale)
// ---------------------------------------------------------------------------

export const money = (amount) => {
  const n = Number(amount) || 0;
  const sign = n < 0 ? '-' : '';
  const [int, dec] = Math.abs(n).toFixed(2).split('.');
  return `${sign}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`;
};

export const qty = (n) => {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const toDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** 27 Dec 2026 */
export const fmtDate = (value) => {
  const d = toDate(value);
  return d ? `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : '';
};

/** Sat 27 Dec */
export const fmtDay = (value) => {
  const d = toDate(value);
  return d ? `${DAYS[d.getDay()]} ${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]}` : '';
};

/** 27 Dec 2026 10:30 AM */
export const fmtDateTime = (value) => {
  const d = toDate(value);
  if (!d) return '';
  const h = d.getHours();
  const hh = String(((h + 11) % 12) + 1).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${fmtDate(d)} ${hh}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};
