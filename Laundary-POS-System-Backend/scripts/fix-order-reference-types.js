/**
 * One-off data repair: orders imported before 2026-10-27 store their
 * references (customer, createdBy, confirmedBy, assignedStaff, items.service,
 * and the _id of items / payments) as 24-character strings instead of
 * ObjectIds. Lookups and ObjectId matches skip them, so those orders were
 * missing from customer history, customer / service analytics and reports.
 *
 * This converts every such string to the ObjectId with the same value
 * (lossless), then recalculates each affected customer's cached order count
 * and spend.
 *
 * Usage (from Laundary-POS-System-Backend):
 *   node scripts/fix-order-reference-types.js              # dry run, changes nothing
 *   node scripts/fix-order-reference-types.js --apply      # write (saves a backup first)
 *   node scripts/fix-order-reference-types.js --undo <backup.json>
 *
 * Each order is updated only if it hasn't changed since it was read
 * (updatedAt guard), and updatedAt is left as it was.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const undoIndex = args.indexOf('--undo');
const UNDO_FILE = undoIndex >= 0 ? args[undoIndex + 1] : null;

const HEX24 = /^[0-9a-fA-F]{24}$/;
const { ObjectId } = mongoose.Types;
const toId = (v) => (typeof v === 'string' && HEX24.test(v) ? new ObjectId(v) : v);
const isStrId = (v) => typeof v === 'string' && HEX24.test(v);

// The fields this repair may touch (whole value saved in the backup)
const FIELDS = ['customer', 'createdBy', 'confirmedBy', 'assignedStaff', 'items', 'payments'];

const convert = (order) => {
  const set = {};
  for (const f of ['customer', 'createdBy', 'confirmedBy']) {
    if (isStrId(order[f])) set[f] = toId(order[f]);
  }
  if (Array.isArray(order.assignedStaff) && order.assignedStaff.some(isStrId)) {
    set.assignedStaff = order.assignedStaff.map(toId);
  }
  if (Array.isArray(order.items) && order.items.some((i) => isStrId(i?.service) || isStrId(i?._id))) {
    set.items = order.items.map((i) => ({ ...i, _id: toId(i._id), service: toId(i.service) }));
  }
  if (Array.isArray(order.payments) && order.payments.some((p) => isStrId(p?._id))) {
    set.payments = order.payments.map((p) => ({ ...p, _id: toId(p._id) }));
  }
  return set;
};

const STRING_REF_QUERY = {
  $or: [
    { customer: { $type: 'string' } },
    { createdBy: { $type: 'string' } },
    { confirmedBy: { $type: 'string' } },
    { assignedStaff: { $type: 'string' } },
    { 'items.service': { $type: 'string' } },
    { 'items._id': { $type: 'string' } },
    { 'payments._id': { $type: 'string' } }
  ]
};

const refreshCustomers = async (db, customerIds) => {
  const orders = db.collection('orders');
  const customers = db.collection('customers');
  let refreshed = 0;
  for (const id of customerIds) {
    const [agg] = await orders.aggregate([
      { $match: { customer: id, isDeleted: { $ne: true }, status: { $ne: 'cancelled' }, orderPhase: { $ne: 'cancelled' } } },
      { $group: { _id: null, n: { $sum: 1 }, s: { $sum: '$totalAmount' } } }
    ]).toArray();
    const r = await customers.updateOne(
      { _id: id },
      { $set: { totalOrders: agg?.n || 0, totalSpent: Math.round((agg?.s || 0) * 100) / 100 } }
    );
    refreshed += r.modifiedCount;
  }
  return refreshed;
};

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const orders = db.collection('orders');

  if (UNDO_FILE) {
    const backup = JSON.parse(fs.readFileSync(UNDO_FILE, 'utf8'), (key, value) => {
      if (value && typeof value === 'object' && typeof value.$oid === 'string') return new ObjectId(value.$oid);
      if (value && typeof value === 'object' && typeof value.$date === 'string') return new Date(value.$date);
      return value;
    });
    let restored = 0;
    for (const o of backup.orders) {
      const r = await orders.updateOne({ _id: new ObjectId(o._id) }, { $set: o.original });
      restored += r.modifiedCount;
    }
    console.log(`Restored ${restored} orders. Customer counters were left as they are (they are recalculated from orders).`);
    return;
  }

  const targets = await orders.find(STRING_REF_QUERY, { projection: { ...Object.fromEntries(FIELDS.map((f) => [f, 1])), updatedAt: 1, orderNumber: 1 } }).toArray();
  const plans = targets.map((o) => ({ o, set: convert(o) })).filter((p) => Object.keys(p.set).length);

  const fieldCounts = {};
  plans.forEach(({ set }) => Object.keys(set).forEach((f) => { fieldCounts[f] = (fieldCounts[f] || 0) + 1; }));
  console.log(`Orders with string references: ${targets.length}; to convert: ${plans.length}`);
  console.log('Fields to convert (orders):', fieldCounts);

  const customerIds = [...new Set(plans.map(({ o, set }) => String(set.customer || o.customer)).filter((id) => HEX24.test(id)))].map((id) => new ObjectId(id));
  console.log(`Customers whose order count / spend will be recalculated: ${customerIds.length}`);

  if (!APPLY) {
    console.log('\nDry run only. Re-run with --apply to write these changes.');
    return;
  }

  // Backup (Extended JSON keeps ObjectId vs string distinct)
  const backupDir = path.join(__dirname, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `order-ref-types-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  // ObjectIds and Dates are tagged so --undo restores the exact original types
  const wrap = (v) => {
    if (v instanceof ObjectId) return { $oid: v.toHexString() };
    if (v instanceof Date) return { $date: v.toISOString() };
    if (Array.isArray(v)) return v.map(wrap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, wrap(x)]));
    return v;
  };
  const backup = {
    ranAt: new Date(),
    orders: plans.map(({ o, set }) => ({
      _id: o._id.toHexString(),
      orderNumber: o.orderNumber,
      original: wrap(Object.fromEntries(Object.keys(set).map((f) => [f, o[f]])))
    }))
  };
  fs.writeFileSync(backupFile, JSON.stringify(backup));
  console.log(`Backup written: ${backupFile}`);

  let converted = 0;
  let skipped = 0;
  for (let i = 0; i < plans.length; i += 200) {
    const ops = plans.slice(i, i + 200).map(({ o, set }) => ({
      updateOne: { filter: { _id: o._id, updatedAt: o.updatedAt }, update: { $set: set } }
    }));
    const r = await orders.bulkWrite(ops, { ordered: false });
    converted += r.modifiedCount;
    skipped += ops.length - r.matchedCount;
  }
  console.log(`Orders converted: ${converted}${skipped ? `, skipped (changed meanwhile, re-run to retry): ${skipped}` : ''}`);

  const refreshed = await refreshCustomers(db, customerIds);
  console.log(`Customer counters updated: ${refreshed}`);
  console.log(`To undo: node scripts/fix-order-reference-types.js --undo "${backupFile}"`);
};

run()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
