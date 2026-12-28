/**
 * Pages for setting up the printer: an alignment grid and a sample receipt.
 */
import { getPageGeometry } from '../../services/printerSettings';
import { buildReceipt } from './buildReceipt';
import { line, seg, center, padRight } from './text';

/**
 * One page that shows the printable area: column ruler across the top,
 * numbered lines down the side, and a marker on the last line so you can see
 * whether the page ends exactly above the perforation.
 */
export function buildAlignmentPage(settings) {
  const g = getPageGeometry(settings);
  const w = g.columns;
  const tens = Array.from({ length: w }, (_, i) => ((i + 1) % 10 === 0 ? String(((i + 1) / 10) % 10) : ' ')).join('');
  const ones = Array.from({ length: w }, (_, i) => String((i + 1) % 10)).join('');

  const page = [line(tens), line(ones)];
  const info = [
    'ALIGNMENT TEST - load the paper with the perforation at the tear bar',
    `${g.cpi} cpi, ${g.lpi} lpi, ${g.columns} columns, page ${g.heightIn}" = ${g.pageLines} lines`,
    `Tear-bar gap ${g.tearGapIn}" (${g.gapLines} lines), top ${g.topMarginLines}, bottom ${g.bottomMarginLines}, left ${g.leftMarginCols} col`,
    'LAST LINE crosses the perforation -> increase the tear-bar gap.',
    'Blank space between LAST LINE and perforation -> decrease it.',
    'When done, the perforation should be back at the tear bar.',
  ];

  for (let n = 3; n < g.bodyLines; n += 1) {
    const label = `${String(n).padStart(2, '0')}`;
    const message = info[n - 5] || '';
    const middle = message ? center(message, w - 6) : '';
    page.push([seg(label, { b: n === 3 }), seg(` |${padRight(middle, w - 6)}|`)]);
  }
  page.push(line(center(`LAST LINE (${g.bodyLines}) - perforation should be just below`, w), { b: true }));
  return [page];
}

const SAMPLE_ORDER = {
  orderNumber: 'FL0000000000',
  createdAt: new Date().toISOString(),
  status: 'received',
  isExpressService: true,
  expressServiceFee: 100,
  customerInfo: { name: 'Sample Customer', phone: '0771234567' },
  shopHandoverRequired: true,
  expectedHandoverDate: new Date(Date.now() + 86400000).toISOString(),
  items: [
    { serviceName: 'Wash & Fold', clothingCategory: 'normal_clothes', weight: 3.5, quantity: 1, unitPrice: 350, totalPrice: 1225, service: { priceType: 'per_kg' } },
    { serviceName: 'Dry Cleaning', clothingCategory: 'suits', quantity: 2, unitPrice: 900, totalPrice: 1800, notes: 'Stain on left sleeve', service: { priceType: 'per_piece' } },
    { serviceName: 'Ironing', clothingCategory: 'shirts', quantity: 5, unitPrice: 80, totalPrice: 400, service: { priceType: 'per_piece' } },
  ],
  extraCharges: { items: [{ name: 'Hanger', quantity: 5, price: 20 }], total: 100 },
  subtotal: 3425,
  discountAmount: 342.5,
  discount: { percentage: 10, description: 'Student discount (10%)' },
  totalAmount: 3282.5,
  paidAmount: 2000,
  balanceAmount: 1282.5,
  payments: [{ method: 'cash', amount: 2000, status: 'completed', createdAt: new Date().toISOString() }],
  specialInstructions: 'Fold shirts, no starch.',
};

export const buildSampleReceipt = (settings) =>
  buildReceipt(SAMPLE_ORDER, { settings, title: 'TEST RECEIPT' }).pages;
