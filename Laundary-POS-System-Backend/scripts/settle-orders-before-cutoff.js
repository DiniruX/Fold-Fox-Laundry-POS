/**
 * One-off data job:
 *   1. Flags the "Pressing Only" services (any service whose name contains
 *      "pressing only") as excluded from the minimum order amount.
 *   2. Marks every non-cancelled, non-deleted order created before the cutoff
 *      (default 2026-10-01 00:00 Sri Lanka time) as fully paid and complete.
 *      The outstanding balance is recorded as a completed cash payment whose
 *      date is the order's own date, so it lands in that month's income
 *      rather than today's.
 *
 * Usage (from Laundary-POS-System-Backend):
 *   node scripts/settle-orders-before-cutoff.js              # dry run, changes nothing
 *   node scripts/settle-orders-before-cutoff.js --apply      # write changes (saves a backup first)
 *   node scripts/settle-orders-before-cutoff.js --undo <backup.json>
 *
 * Options: --cutoff 2026-10-01T00:00:00+05:30
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const argValue = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const APPLY = args.includes('--apply');
const UNDO_FILE = argValue('--undo');
const CUTOFF = new Date(argValue('--cutoff') || '2026-10-01T00:00:00+05:30');
const NOTE = `Bulk settlement: order placed before ${argValue('--cutoff') ? CUTOFF.toISOString().slice(0, 10) : '2026-10-01'}`;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const run = async () => {
  if (Number.isNaN(CUTOFF.getTime())) throw new Error('Invalid --cutoff date');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const orders = db.collection('orders');
  const services = db.collection('services');

  if (UNDO_FILE) return undo(JSON.parse(fs.readFileSync(UNDO_FILE, 'utf8')), orders, services);

  // --- 1. Pressing Only services ---
  const pressing = await services.find({ name: { $regex: 'pressing only', $options: 'i' } }).toArray();
  console.log('Services to exclude from minimum order:');
  pressing.forEach(s => console.log(`  - ${s.name}${s.excludeFromMinimumOrder ? ' (already excluded)' : ''}`));

  // --- 2. Orders before the cutoff ---
  const filter = {
    createdAt: { $lt: CUTOFF },
    isDeleted: { $ne: true },
    status: { $ne: 'cancelled' },
    orderPhase: { $ne: 'cancelled' },
    $or: [{ balanceAmount: { $gt: 0.009 } }, { status: { $ne: 'complete' } }, { orderPhase: { $ne: 'completed' } }]
  };
  const targets = await orders.find(filter, {
    projection: { orderNumber: 1, createdAt: 1, status: 1, orderPhase: 1, isEditable: 1, totalAmount: 1, paidAmount: 1, balanceAmount: 1 }
  }).toArray();

  const unpaid = targets.filter(o => round2(o.balanceAmount) > 0);
  const owed = round2(unpaid.reduce((sum, o) => sum + round2(o.balanceAmount), 0));
  console.log(`\nCutoff: ${CUTOFF.toISOString()} (orders created before this)`);
  console.log(`Orders to mark complete: ${targets.length}`);
  console.log(`  of which unpaid/partly paid: ${unpaid.length}, total balance LKR ${owed.toLocaleString('en-LK')}`);
  console.log(`Cancelled orders are left untouched.`);

  if (!APPLY) {
    console.log('\nDry run only. Re-run with --apply to write these changes.');
    return;
  }

  // Backup first so the run can be undone
  const now = new Date();
  const backupDir = path.join(__dirname, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `settle-orders-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  const backup = {
    cutoff: CUTOFF,
    ranAt: now,
    services: pressing.map(s => ({ _id: s._id, name: s.name, excludeFromMinimumOrder: s.excludeFromMinimumOrder })),
    orders: []
  };

  const ops = targets.map(o => {
    const balance = round2(o.balanceAmount);
    const set = { status: 'complete', orderPhase: 'completed', isEditable: false, updatedAt: now };
    const update = { $set: set };
    const entry = {
      _id: o._id,
      orderNumber: o.orderNumber,
      status: o.status,
      orderPhase: o.orderPhase,
      isEditable: o.isEditable,
      paidAmount: o.paidAmount,
      balanceAmount: o.balanceAmount,
      addedPaymentId: null
    };
    if (balance > 0) {
      const paymentId = new mongoose.Types.ObjectId();
      entry.addedPaymentId = paymentId;
      set.paidAmount = round2((Number(o.paidAmount) || 0) + balance);
      set.balanceAmount = 0;
      update.$push = {
        payments: {
          _id: paymentId,
          method: 'cash',
          amount: balance,
          status: 'completed',
          notes: NOTE,
          processedAt: o.createdAt,
          createdAt: now,
          updatedAt: now
        }
      };
    }
    backup.orders.push(entry);
    return { updateOne: { filter: { _id: o._id }, update } };
  });

  fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  console.log(`\nBackup written: ${backupFile}`);

  if (pressing.length) {
    const r = await services.updateMany({ _id: { $in: pressing.map(s => s._id) } }, { $set: { excludeFromMinimumOrder: true, updatedAt: now } });
    console.log(`Services updated: ${r.modifiedCount}`);
  }
  let modified = 0;
  for (let i = 0; i < ops.length; i += 500) {
    const r = await orders.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    modified += r.modifiedCount;
  }
  console.log(`Orders updated: ${modified}`);
  console.log(`To undo: node scripts/settle-orders-before-cutoff.js --undo "${backupFile}"`);
};

const undo = async (backup, orders, services) => {
  for (const s of backup.services || []) {
    await services.updateOne(
      { _id: new mongoose.Types.ObjectId(s._id) },
      s.excludeFromMinimumOrder === undefined ? { $unset: { excludeFromMinimumOrder: '' } } : { $set: { excludeFromMinimumOrder: s.excludeFromMinimumOrder } }
    );
  }
  const ops = backup.orders.map(o => {
    const update = {
      $set: { status: o.status, orderPhase: o.orderPhase, isEditable: o.isEditable, paidAmount: o.paidAmount, balanceAmount: o.balanceAmount }
    };
    if (o.addedPaymentId) update.$pull = { payments: { _id: new mongoose.Types.ObjectId(o.addedPaymentId) } };
    return { updateOne: { filter: { _id: new mongoose.Types.ObjectId(o._id) }, update } };
  });
  let modified = 0;
  for (let i = 0; i < ops.length; i += 500) {
    const r = await orders.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    modified += r.modifiedCount;
  }
  console.log(`Restored ${backup.services?.length || 0} services and ${modified} orders.`);
};

run()
  .catch(err => { console.error(err.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
