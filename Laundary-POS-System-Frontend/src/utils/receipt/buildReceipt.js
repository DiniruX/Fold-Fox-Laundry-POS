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
  seg, line, center, spread, padLeft, padRight, wrap, sideBySide, toAscii,
  money, qty, fmtDate, fmtDay, fmtDateTime,
} from './text';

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

function header(width, { isReprint, title }) {
  const name = toAscii(BUSINESS.name).toUpperCase();
  const maxWideChars = Math.floor(width / 2);
  const wideName = name.length <= maxWideChars ? name : name.slice(0, maxWideChars);
  const pad = Math.floor((width - wideName.length * 2) / 2);

  const lines = [[seg(' '.repeat(pad)), seg(wideName, { b: true, w: true })]];
  if (BUSINESS.address) lines.push(line(center(BUSINESS.address, width)));
  const contact = [BUSINESS.phone && `Tel: ${BUSINESS.phone}`, BUSINESS.email && `Email: ${BUSINESS.email}`]
    .filter(Boolean)
    .join('   |   ');
  if (contact) lines.push(line(center(contact, width)));
  lines.push(titleRule(isReprint ? `${title} - REPRINT` : title, width));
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

// Fixed 12-char placeholder so "Page 10 of 12"-style labels never widen the line.
const PAGE_TOKEN = '{{PAGE_NO}}_';

function continuationHeader(order, width) {
  return [
    [seg(spread(`${toAscii(BUSINESS.name)} - Receipt ${order.orderNumber || ''} (continued)`, PAGE_TOKEN, width), { b: true })],
    rule('-', width),
  ];
}

function paginate({ order, width, capacity, head, tableHead, rows, tail, footerLines }) {
  const contHead = continuationHeader(order, width);
  const contLine = line(padLeft('... continued on next page', width));
  const pages = [];
  let page = [...head, ...tableHead];

  rows.forEach((row) => {
    if (page.length + row.length > capacity - 1) {
      pages.push([...page, contLine]);
      page = [...contHead, ...tableHead];
    }
    page.push(...row);
  });

  if (page.length + tail.length + footerLines.length > capacity) {
    pages.push([...page, contLine]);
    page = [...contHead];
  }
  page.push(...tail);
  // Pin the footer (dashed line + thank-you + copy note) to the bottom of the sheet
  const gap = Math.max(0, capacity - page.length - footerLines.length);
  for (let i = 0; i < gap; i += 1) page.push(line(''));
  page.push(...footerLines);
  pages.push(page);

  // Fill in "Page x of y"
  const total = pages.length;
  return pages.map((p, i) => p.map((ln) => ln.map((s) => (
    s.t.includes(PAGE_TOKEN)
      ? { ...s, t: s.t.replace(PAGE_TOKEN, `Page ${i + 1} of ${total}`.padStart(PAGE_TOKEN.length).slice(-PAGE_TOKEN.length)) }
      : s
  ))));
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

  const head = [...header(width, { isReprint, title }), ...orderInfo(order, width)];
  const { head: tableHead, rows } = itemTable(order, width);

  const totalsWidth = width >= 90 ? 42 : 36;
  const notesWidth = width - totalsWidth - 3;
  const summary = sideBySide(notesBlock(order, notesWidth), totalsBlock(order, totalsWidth), notesWidth, 3);
  const tail = [rule('-', width), ...summary];
  const footerLines = footer(width, settings);

  const pages = paginate({ order, width, capacity: geometry.bodyLines, head, tableHead, rows, tail, footerLines });
  return { pages, geometry };
}

/** Plain-text version (clipboard / debugging). */
export const receiptToText = ({ pages }) =>
  pages.map((p) => p.map((ln) => ln.map((s) => s.t).join('').trimEnd()).join('\n')).join('\n\n');

