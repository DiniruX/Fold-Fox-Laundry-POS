/**
 * ESC/P (ESC/P2-compatible) encoder for the Epson LQ-310 24-pin printer.
 * Text mode only: fast, crisp, and hard enough to mark all 3 plies.
 */
import { getPageGeometry } from '../../services/printerSettings';
import { getLogo, logoBandColumns, isBlock } from './logo';

const ESC = 0x1b;
const CR = 0x0d;
const LF = 0x0a;
const FF = 0x0c;

const CMD = {
  init: [ESC, 0x40], // ESC @  reset to power-on defaults
  draft: [ESC, 0x78, 0], // ESC x 0
  nlq: [ESC, 0x78, 1], // ESC x 1  letter quality
  roman: [ESC, 0x6b, 0], // ESC k 0  typeface (NLQ)
  usaCharset: [ESC, 0x52, 0], // ESC R 0
  noSkipPerforation: [ESC, 0x4f], // ESC O  - we control page breaks with FF
  lpi6: [ESC, 0x32], // ESC 2  1/6" line spacing
  lpi8: [ESC, 0x30], // ESC 0  1/8" line spacing
  spacing180: (n) => [ESC, 0x33, n], // ESC 3 n  n/180" line spacing
  cpi10: [ESC, 0x50], // ESC P
  cpi12: [ESC, 0x4d], // ESC M
  boldOn: [ESC, 0x45], // ESC E
  boldOff: [ESC, 0x46], // ESC F
  wideOn: [ESC, 0x57, 1], // ESC W 1  double width
  wideOff: [ESC, 0x57, 0], // ESC W 0
  pageLength: (lines) => [ESC, 0x43, lines], // ESC C n  (lines, at current spacing)
  leftMargin: (cols) => [ESC, 0x6c, cols], // ESC l n
  unidirectional: (on) => [ESC, 0x55, on ? 1 : 0], // ESC U n  (keeps graphics passes aligned)
  feed180: (n) => [ESC, 0x4a, n], // ESC J n  feed n/180" (no line spacing change)
  absPos60: (n) => [ESC, 0x24, n & 0xff, n >> 8], // ESC $  position in 1/60" from the left margin
  image24: (cols) => [ESC, 0x2a, 39, cols & 0xff, cols >> 8], // ESC * 39  24-dot, 180 dpi graphics
};

const ascii = (text) => {
  const out = new Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    out[i] = c >= 0x20 && c <= 0x7e ? c : 0x3f; // '?' for anything unexpected
  }
  return out;
};

// Drop trailing padding so the head doesn't travel across blank columns.
const trimEnd = (ln) => {
  const out = ln.slice();
  while (out.length) {
    const last = out[out.length - 1];
    const t = last.t.replace(/ +$/, '');
    if (t) { out[out.length - 1] = { ...last, t }; break; }
    out.pop();
  }
  return out;
};

/**
 * @param {Array} pages  output of buildReceipt().pages (or a test page)
 * @param {object} settings printer settings
 * @returns {Uint8Array}
 */
export function encodeEscP(pages, settings) {
  const g = getPageGeometry(settings);
  const bytes = [];
  const push = (arr) => { for (let i = 0; i < arr.length; i += 1) bytes.push(arr[i]); };

  const pushText = (ln) => {
    let bold = false;
    let wide = false;
    trimEnd(ln).forEach((s) => {
      if (s.b !== bold) { push(s.b ? CMD.boldOn : CMD.boldOff); bold = s.b; }
      if (s.w !== wide) { push(s.w ? CMD.wideOn : CMD.wideOff); wide = s.w; }
      push(ascii(s.t));
    });
    if (bold) push(CMD.boldOff);
    if (wide) push(CMD.wideOff);
  };

  // Logo letterhead: one 24-dot graphics pass per band, header text printed in
  // the same pass, then feed the rest of the block's reserved lines.
  const pushLogoBlock = (block) => {
    const logo = getLogo(block.logo);
    if (!logo) return;
    const textPos = Math.round((block.textCol * 60) / g.cpi);
    push(CMD.unidirectional(true));
    for (let band = 0; band < block.bands; band += 1) {
      push([CR]);
      push(CMD.image24(logo.width));
      push(logoBandColumns(logo, band));
      const row = trimEnd(block.rows[band] || []);
      if (row.length) {
        push(CMD.absPos60(textPos));
        pushText(row);
      }
      push([CR]);
      push(CMD.feed180(24));
    }
    push(CMD.unidirectional(false));
    let pad = Math.round(block.padDots);
    while (pad > 0) { const n = Math.min(pad, 255); push(CMD.feed180(n)); pad -= n; }
  };

  push(CMD.init);
  push(settings.quality === 'nlq' ? CMD.nlq : CMD.draft);
  push(CMD.roman);
  push(CMD.usaCharset);
  // Page length first, measured in 1/6" lines (later spacing changes don't alter it)
  push(CMD.lpi6);
  push(CMD.pageLength(g.pageLengthSixths));
  if (g.lineSpacing === 22.5) push(CMD.lpi8);
  else if (g.lineSpacing !== 30) push(CMD.spacing180(g.lineSpacing));
  push(CMD.noSkipPerforation);
  push(g.cpi === 10 ? CMD.cpi10 : CMD.cpi12);
  if (g.leftMarginCols > 0) push(CMD.leftMargin(g.leftMarginCols));

  pages.forEach((page) => {
    for (let i = 0; i < g.topMarginLines; i += 1) push([CR, LF]);

    page.forEach((ln) => {
      if (isBlock(ln)) {
        if (ln.kind === 'logo') pushLogoBlock(ln);
        return; // 'spanned' placeholders: already covered by the block's feed
      }
      pushText(ln);
      push([CR, LF]);
    });

    // Advance to the next top-of-form; the LQ-310's auto tear-off (if enabled)
    // then brings the perforation to the tear bar.
    push([FF]);
  });

  return Uint8Array.from(bytes);
}

export const bytesToBase64 = (bytes) => {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};
