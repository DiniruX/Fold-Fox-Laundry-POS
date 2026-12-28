/**
 * Receipt printer settings. Stored per computer (localStorage) because the
 * printer is physically attached to the counter PC, not to the user account.
 */

const STORAGE_KEY = 'foldfox_printer_settings_v1';

// Epson LQ-310: max print width is 8" (80 cols @10cpi, 96 @12cpi, 120 @15cpi).
export const MAX_PRINT_WIDTH_IN = 8;

export const PAPER_PRESETS = {
  half: { label: '9.5" x 5.5" continuous (half sheet)', heightIn: 5.5 },
  full: { label: '9.5" x 11" continuous (full sheet)', heightIn: 11 },
  custom: { label: 'Custom page height', heightIn: null },
};

export const CPI_OPTIONS = [
  { value: 10, label: '10 cpi - large (80 columns)' },
  { value: 12, label: '12 cpi - standard (96 columns)' },
];

export const LPI_OPTIONS = [
  { value: 6, label: '6 lines per inch - roomy' },
  { value: 8, label: '8 lines per inch - compact' },
];

export const DEFAULT_PRINTER_SETTINGS = {
  // 'agent' = silent RAW printing via the Fold Fox Print Agent
  // 'browser' = the browser's print dialog (fallback, no install needed)
  method: 'agent',
  agentUrl: 'http://127.0.0.1:9311',
  printerName: '', // empty = the PC's default printer
  paper: 'half',
  customHeightIn: 5.5,
  cpi: 12,
  lpi: 8,
  quality: 'draft', // 'draft' (fast, good for carbon copies) or 'nlq' (letter quality)
  copies: 1, // passes; a 3-ply set already gives 3 copies per pass
  leftMarginCols: 0,
  // 0 = the printer's Auto tear off moves each receipt to the tear bar and pulls
  // the paper back before the next one, so printing starts at the top of the sheet.
  // Only needed with Auto tear off OFF: the print-head-to-tear-bar distance,
  // left blank at the top of each sheet so receipts end at the tear bar.
  tearGapIn: 0,
  topMarginLines: 0,
  bottomMarginLines: 1,
  copyNote: 'Top copy: CUSTOMER   |   2nd & 3rd copies: SHOP',
  footerMessage: 'Please bring this receipt when collecting your clothes.',
  fallbackToBrowser: true,
};

export const loadPrinterSettings = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return { ...DEFAULT_PRINTER_SETTINGS, ...stored };
  } catch {
    return { ...DEFAULT_PRINTER_SETTINGS };
  }
};

export const savePrinterSettings = (settings) => {
  const merged = { ...DEFAULT_PRINTER_SETTINGS, ...settings };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  return merged;
};

export const resetPrinterSettings = () => {
  localStorage.removeItem(STORAGE_KEY);
  return { ...DEFAULT_PRINTER_SETTINGS };
};

/** Physical page geometry derived from the settings. */
export const getPageGeometry = (settings = loadPrinterSettings()) => {
  const cpi = Number(settings.cpi) || 12;
  const lpi = Number(settings.lpi) || 8;
  const heightIn = settings.paper === 'custom'
    ? Math.min(Math.max(Number(settings.customHeightIn) || 5.5, 2), 22)
    : PAPER_PRESETS[settings.paper]?.heightIn || 5.5;
  const leftMarginCols = Math.max(0, Number(settings.leftMarginCols) || 0);
  const topMarginLines = Math.max(0, Number(settings.topMarginLines) || 0);
  const bottomMarginLines = Math.max(0, Number(settings.bottomMarginLines) || 0);
  const tearGapIn = Math.min(Math.max(Number(settings.tearGapIn) || 0, 0), heightIn / 2);

  const pageLines = Math.round(heightIn * lpi); // ESC C n uses this
  const gapLines = Math.round(tearGapIn * lpi); // unprinted: head is below the tear bar
  const columns = Math.floor(MAX_PRINT_WIDTH_IN * cpi) - leftMarginCols;
  const bodyLines = Math.max(10, pageLines - gapLines - topMarginLines - bottomMarginLines);

  return {
    cpi, lpi, heightIn, pageLines, gapLines, tearGapIn, columns, bodyLines,
    leftMarginCols, topMarginLines, bottomMarginLines,
  };
};
