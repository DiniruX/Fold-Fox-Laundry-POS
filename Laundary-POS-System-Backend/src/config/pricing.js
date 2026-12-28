/**
 * Business pricing rules. Values come from the environment so they can be
 * changed per deployment without a code change; the defaults match the shop.
 *
 *   MINIMUM_ORDER_AMOUNT  Every order is charged at least this much (LKR).
 *                         If the computed total is lower, the difference is
 *                         added as a "minimum order top-up" line.
 *                         An order made up only of items from services
 *                         flagged excludeFromMinimumOrder (e.g. "Pressing
 *                         Only") has no minimum. Mixed orders use the whole
 *                         total as usual.
 *   EXPRESS_SERVICE_FEE   Flat fee for 1-day express service (LKR).
 */
const readNumber = (name, fallback) => {
  const value = parseFloat(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const MINIMUM_ORDER_AMOUNT = readNumber('MINIMUM_ORDER_AMOUNT', 400);
const EXPRESS_SERVICE_FEE = readNumber('EXPRESS_SERVICE_FEE', 100);

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Amount to add so an order reaches the minimum. 0 when already at/above it.
 *
 * @param {number} baseTotal  Order total before the top-up (after fees/discount)
 * @param {object} [options]
 * @param {number} [options.subtotal]        Sum of all item prices
 * @param {number} [options.exemptSubtotal]  Sum of item prices excluded from the minimum
 */
const minimumOrderAdjustment = (baseTotal, { subtotal = 0, exemptSubtotal = 0 } = {}) => {
  const base = Number(baseTotal) || 0;
  if (base <= 0) return 0; // nothing ordered → nothing to top up

  // Every item is exempt (e.g. a pressing-only order) → no minimum applies
  const itemsTotal = Number(subtotal) || 0;
  if (itemsTotal > 0 && (Number(exemptSubtotal) || 0) >= itemsTotal) return 0;

  return base < MINIMUM_ORDER_AMOUNT ? round2(MINIMUM_ORDER_AMOUNT - base) : 0;
};

/**
 * Sum of item prices excluded from the minimum (items carry an
 * excludeFromMinimum snapshot of their service's flag).
 */
const exemptItemsSubtotal = (items = []) =>
  round2(items.reduce((sum, item) => sum + (item && item.excludeFromMinimum ? Number(item.totalPrice) || 0 : 0), 0));

module.exports = {
  MINIMUM_ORDER_AMOUNT,
  EXPRESS_SERVICE_FEE,
  minimumOrderAdjustment,
  exemptItemsSubtotal,
  round2
};
