/**
 * Turns an order into fixed-width receipt pages for the Epson LQ-310
 * (9.5" continuous paper, 3-ply). The same pages feed the ESC/P encoder,
 * the on-screen preview and the browser-print fallback, so what the cashier
 * sees is exactly what prints.
 */
import { BUSINESS_NAME } from '../../constants';
import { getOrderStatusLabel } from '../../services/orderService';
import { getClothingCategoryLabel } from '../../services/serviceService';
import { getPageGeometry, loadPrinterSettings } from '../../services/printerSettings';
import {
  seg, line, center, spread, padLeft, padRight, wrap, sideBySide, toAscii, fit, lineText,
  money, qty, fmtDate, fmtDay, fmtDateTime,
} from './text';
import { getLogo, isBlock, SPANNED, DOTS_PER_IN, BAND_DOTS } from './logo';

const BUSINESS = {
  name: BUSINESS_NAME,
  address: import.meta.env.VITE_BUSINESS_ADDRESS || '',
  phone: import.meta.env.VITE_BUSINESS_PHONE || '',
  email: import.meta.env.VITE_BUSINESS_EMAIL || '',
};

const PAYMENT_METHOD_LABELS = {
  cash: 'Cash',
  card: 'Card',
  bank_transfer: 'Bank transfer',
  digital_wallet: 'Wallet',
  upi: 'UPI',
  cheque: 'Cheque',
};

/** Per-category price type (falls back to the service's legacy priceType). */
export const getCategoryPriceType = (service, category) => {
  if (!service || !category) return service?.priceType || 'per_piece';
  const types = service.clothingPriceTypes instanceof Map
    ? Object.fromEntries(service.clothingPriceTypes)
    : service.clothingPriceTypes;
  return types?.[category] || service.priceType || 'per_piece';
};

const rule = (char, width) => line(char.repeat(width));

/** "==== ORDER RECEIPT ====" */
const titleRule = (title, width) => {
  const label = ` ${title} `;
  const left = Math.floor((width - label.length) / 2);
  return [
    seg('='.repeat(left)),
    seg(label, { b: true }),
    seg('='.repeat(width - left - label.length)),
  ];
};

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const businessContact = () => [BUSINESS.phone && `Tel: ${BUSINESS.phone}`, BUSINESS.email && `Email: ${BUSINESS.email}`]
  .filter(Boolean)
  .join('   |   ');

/**
 * Letterhead: the Fold Fox mark on the left, name/address/contact beside it.
 * Printed in whole 24-dot graphics passes, then padded to `span` text lines.
 */
function logoHeader(logo, size, geometry) {
  const width = geometry.columns;
  const bands = logo.height / BAND_DOTS;
  const textCol = Math.ceil((logo.width / DOTS_PER_IN) * geometry.cpi) + 2;
  const textWidth = width - textCol;

  const name = fit(toAscii(BUSINESS.name).toUpperCase(), Math.floor(textWidth / 2));
  const text = [[seg(name, { b: true, w: true })]];
  wrap(BUSINESS.address, textWidth, Math.max(1, bands - 2)).forEach((l) => text.push(line(l)));
  const contact = businessContact();
  if (contact && text.length < bands) text.push(line(fit(contact, textWidth)));

  const top = Math.floor((bands - text.length) / 2);
  const rows = Array.from({ length: bands }, (_, r) => text[r - top] || []);
  const span = Math.ceil((bands * BAND_DOTS) / geometry.lineSpacing);

  const block = {
    kind: 'logo',
    logo: size,
    bands,
    textCol,
    rows,
    span,
    heightIn: span * geometry.lineHeightIn,
    padDots: span * geometry.lineSpacing - bands * BAND_DOTS, // feed after the last pass
  };
  return [block, ...Array.from({ length: span - 1 }, () => SPANNED)];
}

function header(width, { title, settings, geometry }) {
  const logo = settings?.logo && settings.logo !== 'off' ? getLogo(settings.logo) : null;
  if (logo && geometry) return [...logoHeader(logo, settings.logo, geometry), titleRule(title, width)];

  const name = toAscii(BUSINESS.name).toUpperCase();
  const maxWideChars = Math.floor(width / 2);
  const wideName = name.length <= maxWideChars ? name : name.slice(0, maxWideChars);
  const pad = Math.floor((width - wideName.length * 2) / 2);

  const lines = [[seg(' '.repeat(pad)), seg(wideName, { b: true, w: true })]];
  if (BUSINESS.address) lines.push(line(center(BUSINESS.address, width)));
  const contact = businessContact();
  if (contact) lines.push(line(center(contact, width)));
  lines.push(titleRule(title, width));
  return lines;
}

function orderInfo(order, width) {
  const half = Math.floor((width - 2) / 2);
  const kv = (label, value, style) => [seg(`${label.padEnd(11)}: `), seg(value, style)];

  const left = [
    kv('Receipt No', order.orderNumber || '-', { b: true }),
    kv('Date', fmtDateTime(order.createdAt)),
    kv('Status', getOrderStatusLabel(order.status) || order.status || '-'),
  ];
  if (order.isExpressService) left.push(kv('Service', 'EXPRESS (1 DAY)', { b: true }));

  const customer = order.customerInfo || {};
  const right = [
    kv('Customer', toAscii(customer.name || order.customer?.fullName || 'Walk-in').slice(0, half - 13), { b: true }),
    kv('Phone', customer.phone || order.customer?.phoneNumber || '-'),
  ];
  if (order.deliveryRequired && order.expectedDeliveryDate) {
    right.push(kv('Delivery on', fmtDay(order.expectedDeliveryDate), { b: true }));
  } else if (order.shopHandoverRequired && order.expectedHandoverDate) {
    right.push(kv('Collect on', fmtDay(order.expectedHandoverDate), { b: true }));
  }
  if (order.pickupRequired && order.expectedPickupDate) {
    right.push(kv('Pickup on', fmtDay(order.expectedPickupDate)));
  }

  return sideBySide(left, right, half, width - half * 2);
}

function itemColumns(width) {
  const no = 4; // "999." + space
  const q = 9;
  const rate = 14;
  const amount = 12;
  const desc = width - no - q - rate - amount - 3;
  return { no, q, rate, amount, desc };
}

function itemRow(cols, no, desc, quantity, rate, amount, notes) {
  const descLines = wrap(desc, cols.desc, 2);
  const rows = [
    line(
      `${padLeft(no, cols.no - 1)} ${padRight(descLines[0], cols.desc)} ${padLeft(quantity, cols.q)} ${padLeft(rate, cols.rate)} ${padLeft(amount, cols.amount)}`,
    ),
  ];
  descLines.slice(1).forEach((d) => rows.push(line(`${' '.repeat(cols.no)}${d}`)));
  if (notes) rows.push(line(`${' '.repeat(cols.no)}* ${wrap(notes, cols.desc - 2, 1)[0]}`));
  return rows;
}

function itemTable(order, width) {
  const cols = itemColumns(width);
  const head = [
    line(
      `${padLeft('#', cols.no - 1)} ${padRight('Description', cols.desc)} ${padLeft('Qty/Wt', cols.q)} ${padLeft('Rate', cols.rate)} ${padLeft('Amount', cols.amount)}`,
      { b: true },
    ),
    rule('-', width),
  ];

  const rows = [];
  let n = 0;
  (order.items || []).forEach((item) => {
    n += 1;
    const perKg = getCategoryPriceType(item.service, item.clothingCategory) === 'per_kg';
    const desc = item.clothingCategory
      ? `${item.serviceName} - ${getClothingCategoryLabel(item.clothingCategory)}`
      : item.serviceName;
    rows.push(itemRow(
      cols,
      `${n}.`,
      desc,
      perKg ? `${qty(item.weight)} kg` : `${qty(item.quantity)} pcs`,
      `${money(item.unitPrice)}/${perKg ? 'kg' : 'pc'}`,
      money(item.totalPrice),
      item.notes,
    ));
  });

  (order.extraCharges?.items || []).forEach((extra) => {
    n += 1;
    rows.push(itemRow(
      cols,
      `${n}.`,
      `${extra.name} (extra)`,
      `${qty(extra.quantity)} pcs`,
      `${money(extra.price)}/pc`,
      money((Number(extra.quantity) || 0) * (Number(extra.price) || 0)),
    ));
  });

  if (rows.length === 0) rows.push([line(`${' '.repeat(cols.no)}(no items yet - to be confirmed)`)]);
  return { head, rows };
}

function totalsBlock(order, width) {
  const t = (label, amount, style) => line(spread(label, amount, width), style);
  const lines = [];

  lines.push(t('Services', money(order.subtotal)));
  if (order.isExpressService && order.expressServiceFee > 0) {
    lines.push(t('Express service', `+${money(order.expressServiceFee)}`));
  }
  if (order.extraCharges?.total > 0) lines.push(t('Extra items', `+${money(order.extraCharges.total)}`));
  if (order.pickupRequired) {
    lines.push(t('Pickup', order.pickupCharges > 0 ? `+${money(order.pickupCharges)}` : 'FREE'));
  }
  if (order.deliveryRequired) {
    const km = order.deliveryDistance > 0 ? ` (${qty(order.deliveryDistance)} km)` : '';
    lines.push(t(`Delivery${km}`, order.deliveryCharges > 0 ? `+${money(order.deliveryCharges)}` : 'FREE'));
  }
  if (order.taxAmount > 0) lines.push(t('Tax', `+${money(order.taxAmount)}`));
  if (order.discountAmount > 0) {
    const d = order.discount || {};
    const label = d.description
      || (d.percentage ? `Discount (${d.percentage}%)` : 'Discount');
    lines.push(t(label, `-${money(order.discountAmount)}`));
  }
  if (order.minimumOrderAdjustment > 0) {
    lines.push(t('Minimum order top-up', `+${money(order.minimumOrderAdjustment)}`));
  }

  lines.push(rule('-', width));
  lines.push(t('TOTAL (LKR)', money(order.totalAmount), { b: true }));
  lines.push(t('Paid', money(order.paidAmount)));

  const balance = Number(order.balanceAmount) || 0;
  if (balance > 0) {
    lines.push(t('BALANCE DUE', money(balance), { b: true }));
  } else if (Number(order.totalAmount) > 0) {
    lines.push(line(spread('', '*** PAID IN FULL ***', width), { b: true }));
  }
  return lines;
}

function notesBlock(order, width) {
  const lines = [];

  const payments = (order.payments || []).filter((p) => p.status !== 'failed' && p.status !== 'refunded');
  if (payments.length) {
    lines.push(line('Payments:', { b: true }));
    if (payments.length > 3) lines.push(line(`  (${payments.length - 3} earlier payment(s) not shown)`));
    payments.slice(-3).forEach((p) => {
      const label = `${PAYMENT_METHOD_LABELS[p.method] || p.method} ${fmtDate(p.processedAt || p.createdAt)}`;
      lines.push(line(spread(`  ${label}`, money(p.amount), width)));
    });
  }

  if (order.discount?.code) {
    lines.push(line(`Discount code: ${order.discount.code}${order.discount.isFirstOrderDiscount ? ' (first order)' : ''}`));
  }

  if (order.specialInstructions) {
    lines.push(line('Instructions:', { b: true }));
    wrap(order.specialInstructions, width - 2, 3).forEach((l) => lines.push(line(`  ${l}`)));
  }
  return lines;
}

function footer(width, settings) {
  const lines = [rule('-', width)];
  lines.push(line(center(`Thank you for choosing ${BUSINESS.name}!`, width), { b: true }));
  if (settings.footerMessage) lines.push(line(center(settings.footerMessage, width)));
  lines.push(line(''));
  lines.push(line(spread(settings.copyNote || '', 'Received by: ________________', width)));
  return lines;
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

const TABLE_TOP_MARGIN = 1; // blank line(s) between the order info and the item table

/**
 * Every sheet: full header, item rows, and a footer block pinned to the bottom.
 * The last sheet's footer carries the totals; earlier sheets say "continued".
 */
function paginate({ rows, capacity, headerFor, tableHead, lastFooter, contFooterFor }) {
  const fixed = headerFor(1, 1).length + TABLE_TOP_MARGIN + tableHead.length;
  const availLast = capacity - fixed - lastFooter.length;
  const availCont = capacity - fixed - contFooterFor(1, 2).length;
  const size = (rs) => rs.reduce((n, r) => n + r.length, 0);

  const sheets = [];
  let i = 0;
  for (;;) {
    const remaining = rows.slice(i);
    if (size(remaining) <= availLast) {
      sheets.push(remaining);
      break;
    }
    const take = [];
    let used = 0;
    while (i < rows.length && (take.length === 0 || used + rows[i].length <= availCont)) {
      used += rows[i].length;
      take.push(rows[i]);
      i += 1;
    }
    // Never leave the last sheet with an empty table: carry the final item over
    if (i >= rows.length && take.length > 1) {
      take.pop();
      i -= 1;
    }
    sheets.push(take);
    if (i >= rows.length) { // a single oversized item: the totals get their own sheet
      sheets.push([]);
      break;
    }
  }

  const total = sheets.length;
  return sheets.map((sheetRows, idx) => {
    const pageNo = idx + 1;
    const body = [
      ...headerFor(pageNo, total),
      ...Array.from({ length: TABLE_TOP_MARGIN }, () => line('')),
      ...tableHead,
      ...sheetRows.flat(),
    ];
    const foot = pageNo === total ? lastFooter : contFooterFor(pageNo, total);
    const padding = Math.max(0, capacity - body.length - foot.length);
    return [...body, ...Array.from({ length: padding }, () => line('')), ...foot];
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * @param {object} order
 * @param {object} [options]
 * @param {boolean} [options.isReprint]
 * @param {object} [options.settings] printer settings (defaults to saved settings)
 * @returns {{ pages: Array<Array<Array<{t,b,w}>>>, geometry: object }}
 */
export function buildReceipt(order, { isReprint = false, settings = loadPrinterSettings(), title = 'ORDER RECEIPT' } = {}) {
  const geometry = getPageGeometry(settings);
  const width = geometry.columns;

  const headerFor = (pageNo, total) => {
    const label = [title, isReprint && 'REPRINT', total > 1 && `PAGE ${pageNo} OF ${total}`].filter(Boolean).join(' - ');
    return [...header(width, { title: label, settings, geometry }), ...orderInfo(order, width)];
  };
  const { head: tableHead, rows } = itemTable(order, width);

  // Footer block: totals + payments, then the thank-you lines
  const totalsWidth = width >= 90 ? 42 : 36;
  const notesWidth = width - totalsWidth - 3;
  const summary = sideBySide(notesBlock(order, notesWidth), totalsBlock(order, totalsWidth), notesWidth, 3);
  const closing = footer(width, settings);
  const lastFooter = [rule('-', width), ...summary, ...closing];
  const contFooterFor = (pageNo, total) => [
    rule('-', width),
    line(center(`*** CONTINUED ON PAGE ${pageNo + 1} OF ${total} - TOTALS ON THE LAST PAGE ***`, width), { b: true }),
    ...closing,
  ];

  const pages = paginate({ rows, capacity: geometry.bodyLines, headerFor, tableHead, lastFooter, contFooterFor });
  return { pages, geometry };
}

/** Plain-text version (clipboard / debugging). */
const entryText = (ln) => {
  if (!isBlock(ln)) return [lineText(ln).trimEnd()];
  if (ln.kind !== 'logo') return [];
  return ln.rows.filter((r) => r.length).map((r) => lineText(r).trimEnd());
};

export const receiptToText = ({ pages }) =>
  pages.map((p) => p.flatMap(entryText).join('\n')).join('\n\n');

