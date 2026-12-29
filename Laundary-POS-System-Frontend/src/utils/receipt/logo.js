/**
 * Receipt logo: a 1-bit bitmap printed in 24-pin graphics mode (180 dpi)
 * beside the header text. Built by scripts/receipt-logo/build.py.
 *
 * In a page, the logo header is one "block" entry followed by (span - 1)
 * "spanned" placeholders, so every page still has exactly bodyLines entries.
 */
import { LOGO_BITMAPS } from './logoBitmap';

export const DOTS_PER_IN = 180;
export const BAND_DOTS = 24; // one pass of the 24-pin head

export const LOGO_OPTIONS = [
  { value: 'small', label: 'Small (0.53")' },
  { value: 'large', label: 'Large (0.67")' },
  { value: 'off', label: 'Off (text only)' },
];

const decoded = {};

/** @returns {{width, height, bytesPerRow, bits: Uint8Array, png: string} | null} */
export const getLogo = (size) => {
  const src = LOGO_BITMAPS[size];
  if (!src) return null;
  if (!decoded[size]) {
    const binary = atob(src.data);
    const bits = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bits[i] = binary.charCodeAt(i);
    decoded[size] = { ...src, bits };
  }
  return decoded[size];
};

const isDot = (logo, x, y) =>
  y < logo.height && x < logo.width && ((logo.bits[y * logo.bytesPerRow + (x >> 3)] >> (7 - (x & 7))) & 1) === 1;

/** Column data for ESC * 39: 3 bytes per column, top pin = MSB of the first byte. */
export const logoBandColumns = (logo, band) => {
  const out = new Uint8Array(logo.width * 3);
  const y0 = band * BAND_DOTS;
  for (let x = 0; x < logo.width; x += 1) {
    for (let k = 0; k < 3; k += 1) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        if (isDot(logo, x, y0 + k * 8 + bit)) byte |= 0x80 >> bit;
      }
      out[x * 3 + k] = byte;
    }
  }
  return out;
};

export const isBlock = (ln) => !Array.isArray(ln);
export const SPANNED = Object.freeze({ kind: 'spanned' });
