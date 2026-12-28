/**
 * Renders receipt pages as HTML that matches the dot-matrix output
 * character-for-character. Used by the on-screen preview and by the
 * browser-print fallback.
 */
import { getPageGeometry } from '../../services/printerSettings';

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const renderSegment = (s) => {
  const text = escapeHtml(s.t);
  if (s.w) {
    // Double width: each character occupies two columns.
    const chars = [...s.t].map((c) => `<span class="rc-w">${escapeHtml(c)}</span>`).join('');
    return s.b ? `<b>${chars}</b>` : chars;
  }
  return s.b ? `<b>${text}</b>` : text;
};

export const renderPagesHtml = (pages) => pages
  .map((page) => `<div class="rc-page">${page.map((ln) => `<div class="rc-line">${ln.map(renderSegment).join('') || '&nbsp;'}</div>`).join('')}</div>`)
  .join('');

/** CSS that reproduces the printer's pitch, line spacing and page size in real inches. */
export const receiptCss = (settings, { forPaper = false } = {}) => {
  const g = getPageGeometry(settings);
  // Courier's advance width is 0.6em -> font size that gives exactly `cpi` chars per inch
  const fontSizeIn = 1 / (g.cpi * 0.6);
  const lineHeightIn = 1 / g.lpi;
  const tractorMarginIn = 0.75; // 9.5" paper - 8" print width, centred

  return `
    .rc-page {
      font-family: 'Courier New', Courier, monospace;
      font-size: ${fontSizeIn}in;
      line-height: ${lineHeightIn}in;
      white-space: pre;
      color: #111;
      box-sizing: border-box;
      width: 9.5in;
      height: ${g.heightIn}in;
      padding: ${(g.offsetLines + g.topMarginLines) * lineHeightIn}in 0 0 ${tractorMarginIn + g.leftMarginCols / g.cpi}in;
      overflow: hidden;
      position: relative;
      ${forPaper ? 'page-break-after: always; break-after: page;' : ''}
    }
    .rc-line { height: ${lineHeightIn}in; }
    .rc-w { display: inline-block; width: 2ch; transform: scaleX(2); transform-origin: 0 0; }
    .rc-page b { font-weight: 700; }
  `;
};

/** Full printable document for the browser print dialog. */
export const buildPrintDocument = (pages, settings, title = 'Receipt') => {
  const g = getPageGeometry(settings);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  @page { size: 9.5in ${g.heightIn}in; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  ${receiptCss(settings, { forPaper: true })}
  .rc-page:last-child { page-break-after: auto; break-after: auto; }
</style>
</head>
<body>${renderPagesHtml(pages)}</body>
</html>`;
};
