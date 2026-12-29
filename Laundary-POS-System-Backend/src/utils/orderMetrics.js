/**
 * Shared definitions for order widgets, so every page counts the same way.
 */
const Order = require('../models/Order');
const { mongoTimezone, DEFAULT_OFFSET } = require('./shopTime');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Workflow stages, by order status
const ORDER_STAGE_GROUPS = Object.freeze({
  pending: ['pickup', 'received'],
  processing: ['washing', 'drying', 'ironing', 'dry_cleaning', 'folding'],
  ready: ['packing', 'deliver']
});

/**
 * Money actually received between two instants: completed payments, dated by
 * when they were taken (older payments without processedAt fall back to their
 * createdAt). Same rule as the Income & Expenses report.
 */
const sumPaymentsReceived = async (from, to) => {
  const range = {};
  if (from) range.$gte = from;
  if (to) range.$lte = to;
  const [result] = await Order.aggregate([
    { $match: { isDeleted: { $ne: true }, 'payments.0': { $exists: true } } },
    { $unwind: '$payments' },
    { $match: { 'payments.status': 'completed' } },
    { $addFields: { paidAt: { $ifNull: ['$payments.processedAt', '$payments.createdAt'] } } },
    ...(Object.keys(range).length ? [{ $match: { paidAt: range } }] : []),
    { $group: { _id: null, amount: { $sum: '$payments.amount' }, count: { $sum: 1 } } }
  ]);
  return { amount: round2(result?.amount), count: result?.count || 0 };
};

/** $group _id for one shop-calendar day of a date field. */
const dayGroupId = (field, offset = DEFAULT_OFFSET) => {
  const date = { date: field, timezone: mongoTimezone(offset) };
  return { year: { $year: date }, month: { $month: date }, day: { $dayOfMonth: date } };
};

module.exports = { ORDER_STAGE_GROUPS, sumPaymentsReceived, dayGroupId, round2 };
