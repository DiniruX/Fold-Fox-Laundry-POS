const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Service = require('../models/Service');
const Expense = require('../models/Expense');
const ExcelJS = require('exceljs');
const { buildReportPdf, fmtMoney, describePeriod } = require('../utils/reportPdf');
const {
  resolveOffset,
  startOfDay: shopStartOfDay,
  endOfDay: shopEndOfDay,
  startOfMonth: shopStartOfMonth
} = require('../utils/shopTime');
const { ORDER_STAGE_GROUPS, sumPaymentsReceived } = require('../utils/orderMetrics');

const wantsPdf = (req) => String(req.query.format || '').toLowerCase() === 'pdf';
const periodLabel = (groupBy) => ({ day: 'Daily', week: 'Weekly', month: 'Monthly' }[groupBy] || 'Daily');

/**
 * Timezone handling: the browser sends ?tz=<getTimezoneOffset()> (minutes, e.g. -330
 * for Sri Lanka). Dates picked in the UI are interpreted in that zone so a "day"
 * in a report matches the user's calendar day even when the server runs in UTC.
 */
const parseTzOffset = (tz) => {
  const n = parseInt(tz, 10);
  if (Number.isNaN(n) || n < -840 || n > 840) return null;
  return n;
};

// "+05:30" style string for MongoDB date operators
const tzString = (tz) => {
  const offset = parseTzOffset(tz);
  if (offset === null) return undefined;
  const total = -offset; // getTimezoneOffset is minutes *behind* UTC
  const sign = total >= 0 ? '+' : '-';
  const abs = Math.abs(total);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Local midnight / end-of-day for a bare YYYY-MM-DD in the user's zone
const dayBoundary = (dateStr, tz, endOfDay) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const offset = parseTzOffset(tz);
  if (offset === null) {
    return endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d);
  }
  const utc = endOfDay ? Date.UTC(y, m - 1, d, 23, 59, 59, 999) : Date.UTC(y, m - 1, d);
  return new Date(utc + offset * 60000);
};

/**
 * Build a createdAt/date filter from ?startDate&endDate(&tz).
 * Either bound may be given alone; the end bound covers the whole end day.
 */
const buildDateRange = (startDate, endDate, tz) => {
  const range = {};
  if (startDate) {
    const start = BARE_DATE.test(String(startDate)) ? dayBoundary(startDate, tz, false) : new Date(startDate);
    if (!Number.isNaN(start.getTime())) range.$gte = start;
  }
  if (endDate) {
    const end = BARE_DATE.test(String(endDate)) ? dayBoundary(endDate, tz, true) : new Date(endDate);
    if (!Number.isNaN(end.getTime())) range.$lte = end;
  }
  return Object.keys(range).length ? range : null;
};

const periodGroupFormat = (groupBy, field = '$createdAt', tz) => {
  const timezone = tzString(tz);
  const dateExpr = timezone ? { date: field, timezone } : field;
  switch (groupBy) {
    case 'week':
      return { year: { $isoWeekYear: dateExpr }, week: { $isoWeek: dateExpr } };
    case 'month':
      return { year: { $year: dateExpr }, month: { $month: dateExpr } };
    case 'day':
    default:
      return { year: { $year: dateExpr }, month: { $month: dateExpr }, day: { $dayOfMonth: dateExpr } };
  }
};

const formatPeriodKey = (id, groupBy) => {
  if (groupBy === 'week') return `${id.year}-W${String(id.week).padStart(2, '0')}`;
  if (groupBy === 'month') return `${id.year}-${String(id.month).padStart(2, '0')}`;
  return `${id.year}-${String(id.month).padStart(2, '0')}-${String(id.day).padStart(2, '0')}`;
};

const styleHeaderRow = (worksheet) => {
  worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
  worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
};

/**
 * Dashboard figures. Days and months follow the shop's calendar (?tz from the
 * browser, else the shop default), and revenue means money actually received
 * (completed payments, by payment date), the same rule as the Income report.
 */
const getDashboardStats = async (req, res) => {
  try {
    const offset = resolveOffset(req.query.tz);
    const now = new Date();
    const todayStart = shopStartOfDay(now, offset);
    const todayEnd = shopEndOfDay(now, offset);
    const monthStart = shopStartOfMonth(now, offset);
    const lastMonthStart = shopStartOfMonth(now, offset, -1);
    // Same point in last month (for "vs last month" on month-to-date figures)
    const lastMonthSamePoint = new Date(Math.min(
      lastMonthStart.getTime() + (now.getTime() - monthStart.getTime()),
      monthStart.getTime() - 1
    ));

    const [
      todayOrders,
      monthOrders,
      lastMonthOrders,
      todayIncome,
      monthIncome,
      lastMonthIncome,
      totalCustomers,
      newCustomersThisMonth,
      pendingOrders,
      readyOrders
    ] = await Promise.all([
      Order.countDocuments(Order.liveMatch({ createdAt: { $gte: todayStart, $lte: todayEnd } })),
      Order.countDocuments(Order.liveMatch({ createdAt: { $gte: monthStart } })),
      Order.countDocuments(Order.liveMatch({ createdAt: { $gte: lastMonthStart, $lte: lastMonthSamePoint } })),
      sumPaymentsReceived(todayStart, todayEnd),
      sumPaymentsReceived(monthStart, null),
      sumPaymentsReceived(lastMonthStart, lastMonthSamePoint),
      Customer.countDocuments({}),
      Customer.countDocuments({ createdAt: { $gte: monthStart } }),
      // Every live order that isn't finished yet
      Order.countDocuments(Order.liveMatch({ status: { $nin: ['complete', 'cancelled'] } })),
      Order.countDocuments(Order.liveMatch({ status: { $in: ORDER_STAGE_GROUPS.ready } }))
    ]);

    // Scheduled for today and not yet done
    const [todayDeliveries, todayPickups, todayHandovers] = await Promise.all([
      Order.countDocuments(Order.liveMatch({ deliveryRequired: true, expectedDeliveryDate: { $gte: todayStart, $lte: todayEnd }, status: { $nin: ['complete', 'cancelled'] } })),
      Order.countDocuments(Order.liveMatch({ pickupRequired: true, expectedPickupDate: { $gte: todayStart, $lte: todayEnd }, status: 'pickup' })),
      Order.countDocuments(Order.liveMatch({ shopHandoverRequired: true, expectedHandoverDate: { $gte: todayStart, $lte: todayEnd }, status: { $nin: ['complete', 'cancelled'] } }))
    ]);

    // Expenses (admin-only figure; cashiers simply don't render it)
    let todayExpenses = 0;
    let monthExpenses = 0;
    if (req.user?.role === 'admin') {
      const [todayExp, monthExp] = await Promise.all([
        Expense.summarize(todayStart, todayEnd),
        Expense.summarize(monthStart, null)
      ]);
      todayExpenses = todayExp.totalAmount;
      monthExpenses = monthExp.totalAmount;
    }

    // % change vs the same stretch of last month; null when there's nothing to compare
    const pctChange = (current, previous) =>
      previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;

    res.json({
      success: true,
      stats: {
        todayOrders,
        todayRevenue: todayIncome.amount,
        todayPayments: todayIncome.count,
        monthOrders,
        monthRevenue: monthIncome.amount,
        monthOrdersChange: pctChange(monthOrders, lastMonthOrders),
        monthRevenueChange: pctChange(monthIncome.amount, lastMonthIncome.amount),
        totalCustomers,
        newCustomersThisMonth,
        pendingOrders,
        readyOrders,
        todayExpenses,
        monthExpenses,
        todayDeliveries,
        todayPickups,
        todayHandovers
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch dashboard stats',
      error: error.message
    });
  }
};

const getRevenueReport = async (req, res) => {
  try {
    const { startDate, endDate, groupBy = 'day' } = req.query;
    
    
    // Fully paid, live (not deleted / cancelled) orders
    let matchStage = Order.liveMatch({ balanceAmount: { $lte: Order.BALANCE_EPSILON } });
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const groupFormat = periodGroupFormat(groupBy, '$createdAt', req.query.tz);
    
    const revenueData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: groupFormat,
          totalRevenue: { $sum: '$totalAmount' },
          orderCount: { $sum: 1 },
          averageOrderValue: { $avg: '$totalAmount' }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1, '_id.week': 1, '_id.day': 1 } }
    ]);
    
    
    res.json({
      success: true,
      revenueData
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch revenue report',
      error: error.message
    });
  }
};

const getOrderStatusReport = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let matchStage = { isDeleted: { $ne: true } };
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const statusData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);
    
    res.json({
      success: true,
      statusData
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch order status report',
      error: error.message
    });
  }
};

const getCustomerReport = async (req, res) => {
  try {
    const { startDate, endDate, limit = 10 } = req.query;
    
    let matchStage = Order.liveMatch(); // cancelled orders excluded
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const customerData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          // String key: older imported orders store the customer as a string
          _id: Order.refKey('customer'),
          totalOrders: { $sum: 1 },
          totalSpent: { $sum: '$totalAmount' },
          averageOrderValue: { $avg: '$totalAmount' },
          lastName: { $last: '$customerInfo.name' },
          lastPhone: { $last: '$customerInfo.phone' }
        }
      },
      {
        $lookup: {
          from: 'customers',
          let: { cid: Order.refObjectId('$_id') },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$cid'] } } }],
          as: 'customer'
        }
      },
      // Keep orders of customers removed since; show the name on the order
      { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          customerName: { $ifNull: ['$customer.fullName', '$lastName'] },
          phoneNumber: { $ifNull: ['$customer.phoneNumber', '$lastPhone'] },
          totalOrders: 1,
          totalSpent: 1,
          averageOrderValue: 1
        }
      },
      { $sort: { totalSpent: -1 } },
      { $limit: Math.min(parseInt(limit) || 10, 100) }
    ]);
    
    // Totals across every customer in the period (the table shows only the top N)
    const [summary] = await Order.aggregate([
      { $match: matchStage },
      { $group: { _id: null, customers: { $addToSet: Order.refKey('customer') }, totalOrders: { $sum: 1 }, totalSpent: { $sum: '$totalAmount' } } },
      { $project: { _id: 0, totalCustomers: { $size: '$customers' }, totalOrders: 1, totalSpent: { $round: ['$totalSpent', 2] } } }
    ]);

    res.json({
      success: true,
      customerData,
      summary: summary || { totalCustomers: 0, totalOrders: 0, totalSpent: 0 }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch customer report',
      error: error.message
    });
  }
};

const getServiceReport = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let matchStage = Order.liveMatch(); // cancelled orders excluded
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const serviceData = await Order.aggregate([
      { $match: matchStage },
      { $unwind: '$items' },
      {
        $lookup: {
          from: 'services',
          // Older imported orders store the service as a string
          let: { sid: Order.refObjectId('$items.service') },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$sid'] } } }],
          as: 'service'
        }
      },
      // Keep lines of services removed since; use the name on the order line
      { $unwind: { path: '$service', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: Order.refKey('items.service'),
          serviceName: { $first: { $ifNull: ['$service.name', '$items.serviceName'] } },
          serviceCategory: { $first: { $reduce: { input: '$service.statuses', initialValue: '', in: { $concat: ['$$value', { $cond: [{ $eq: ['$$value', ''] }, '', ' + '] }, '$$this'] } } } },
          // Pieces only from per-piece lines (weighed lines carry quantity 1)
          totalQuantity: { $sum: { $cond: [{ $gt: ['$items.weight', 0] }, 0, { $ifNull: ['$items.quantity', 0] }] } },
          totalWeight: { $sum: '$items.weight' },
          totalRevenue: { $sum: '$items.totalPrice' },
          // An order with two lines of the same service counts once
          orderIds: { $addToSet: '$_id' }
        }
      },
      { $addFields: { orderCount: { $size: '$orderIds' } } },
      { $project: { orderIds: 0 } },
      { $sort: { totalRevenue: -1 } }
    ]);

    // Revenue split by clothing category (what the customer actually brought in)
    const categoryData = await Order.aggregate([
      { $match: matchStage },
      { $unwind: '$items' },
      {
        $group: {
          _id: { $ifNull: ['$items.clothingCategory', 'normal_clothes'] },
          totalRevenue: { $sum: '$items.totalPrice' },
          totalQuantity: { $sum: { $cond: [{ $gt: ['$items.weight', 0] }, 0, { $ifNull: ['$items.quantity', 0] }] } },
          totalWeight: { $sum: '$items.weight' }
        }
      },
      { $sort: { totalRevenue: -1 } }
    ]);
    
    // Orders in the period (each counted once, however many services it used)
    const totalOrders = await Order.countDocuments({ ...matchStage, 'items.0': { $exists: true } });

    res.json({
      success: true,
      serviceData,
      categoryData,
      summary: { totalOrders }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch service report',
      error: error.message
    });
  }
};

// Excel Export Functions
const exportRevenueToExcel = async (req, res) => {
  try {
    const { startDate, endDate, groupBy = 'day' } = req.query;
    
    // Fully paid, live (not deleted / cancelled) orders
    let matchStage = Order.liveMatch({ balanceAmount: { $lte: Order.BALANCE_EPSILON } });
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const groupFormat = periodGroupFormat(groupBy, '$createdAt', req.query.tz);
    
    const revenueData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: groupFormat,
          totalRevenue: { $sum: '$totalAmount' },
          orderCount: { $sum: 1 },
          averageOrderValue: { $avg: '$totalAmount' }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1, '_id.week': 1, '_id.day': 1 } }
    ]);
    
    if (wantsPdf(req)) {
      const totalRevenue = revenueData.reduce((sum, r) => sum + r.totalRevenue, 0);
      const totalOrders = revenueData.reduce((sum, r) => sum + r.orderCount, 0);
      return buildReportPdf(res, {
        title: 'Revenue Report',
        subtitle: `${periodLabel(groupBy)} · ${describePeriod(startDate, endDate)} · Fully paid orders only`,
        filename: 'revenue-report.pdf',
        summary: [
          { label: 'Total Revenue', value: fmtMoney(totalRevenue), color: '#10b981' },
          { label: 'Orders', value: totalOrders, color: '#3b82f6' },
          { label: 'Avg Order Value', value: fmtMoney(totalOrders ? totalRevenue / totalOrders : 0), color: '#8b5cf6' }
        ],
        sections: [{
          heading: 'Breakdown by period',
          columns: [
            { header: 'Period', key: 'period', width: 120 },
            { header: 'Revenue', key: 'revenue', width: 120, align: 'right' },
            { header: 'Orders', key: 'orders', width: 80, align: 'right' },
            { header: 'Avg Order Value', key: 'avg', width: 120, align: 'right' }
          ],
          rows: revenueData.map(item => ({
            period: formatPeriodKey(item._id, groupBy),
            revenue: fmtMoney(item.totalRevenue),
            orders: item.orderCount,
            avg: fmtMoney(item.averageOrderValue)
          })),
          totalRow: { period: 'TOTAL', revenue: fmtMoney(totalRevenue), orders: totalOrders, avg: fmtMoney(totalOrders ? totalRevenue / totalOrders : 0) }
        }]
      });
    }

    // Create workbook and worksheet
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Revenue Report');
    
    // Add headers
    worksheet.columns = [
      { header: 'Period', key: 'period', width: 20 },
      { header: 'Total Revenue', key: 'totalRevenue', width: 15 },
      { header: 'Order Count', key: 'orderCount', width: 15 },
      { header: 'Average Order Value', key: 'averageOrderValue', width: 20 }
    ];
    
    // Style headers
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };
    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    
    // Add data
    revenueData.forEach(item => {
      worksheet.addRow({
        period: formatPeriodKey(item._id, groupBy),
        totalRevenue: item.totalRevenue.toFixed(2),
        orderCount: item.orderCount,
        averageOrderValue: item.averageOrderValue.toFixed(2)
      });
    });
    
    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=revenue-report.xlsx');
    
    // Write to response
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export revenue report',
      error: error.message
    });
  }
};

const exportOrderStatusToExcel = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let matchStage = { isDeleted: { $ne: true } };
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const statusData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 }
        }
      }
    ]);
    
    if (wantsPdf(req)) {
      const STATUS_LABELS = { pickup: 'Ready for Pickup', received: 'Items Received', washing: 'Washing', drying: 'Drying', ironing: 'Ironing', dry_cleaning: 'Dry Cleaning', folding: 'Folding', packing: 'Packing', deliver: 'Ready for Delivery', complete: 'Order Complete' };
      const STATUS_ORDER = Object.keys(STATUS_LABELS);
      const total = statusData.reduce((sum, r) => sum + r.count, 0);
      const sorted = [...statusData].sort((a, b) => (STATUS_ORDER.indexOf(a._id) + 1 || 99) - (STATUS_ORDER.indexOf(b._id) + 1 || 99));
      const completed = statusData.find(r => r._id === 'complete')?.count || 0;
      return buildReportPdf(res, {
        title: 'Order Status Report',
        subtitle: describePeriod(startDate, endDate),
        filename: 'order-status-report.pdf',
        summary: [
          { label: 'Total Orders', value: total, color: '#3b82f6' },
          { label: 'Completed', value: completed, color: '#10b981' },
          { label: 'In Progress', value: total - completed, color: '#f59e0b' }
        ],
        sections: [{
          heading: 'Orders by status',
          columns: [
            { header: 'Status', key: 'status', width: 200 },
            { header: 'Orders', key: 'count', width: 100, align: 'right' },
            { header: 'Share', key: 'share', width: 100, align: 'right' }
          ],
          rows: sorted.map(item => ({
            status: STATUS_LABELS[item._id] || item._id || 'Unknown',
            count: item.count,
            share: total ? `${((item.count / total) * 100).toFixed(1)}%` : '0%'
          })),
          totalRow: { status: 'TOTAL', count: total, share: '100%' }
        }]
      });
    }

    // Create workbook and worksheet
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Order Status Report');
    
    // Add headers
    worksheet.columns = [
      { header: 'Order Status', key: 'status', width: 20 },
      { header: 'Count', key: 'count', width: 15 }
    ];
    
    // Style headers
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };
    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    
    // Add data
    statusData.forEach(item => {
      worksheet.addRow({
        status: item._id || 'Unknown',
        count: item.count
      });
    });
    
    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=order-status-report.xlsx');
    
    // Write to response
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export order status report',
      error: error.message
    });
  }
};

const exportCustomerToExcel = async (req, res) => {
  try {
    const { startDate, endDate, limit = 100 } = req.query;
    
    let matchStage = Order.liveMatch(); // cancelled orders excluded
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const customerData = await Order.aggregate([
      { $match: matchStage },
      {
        $group: {
          // String key: older imported orders store the customer as a string
          _id: Order.refKey('customer'),
          totalOrders: { $sum: 1 },
          totalSpent: { $sum: '$totalAmount' },
          averageOrderValue: { $avg: '$totalAmount' },
          lastName: { $last: '$customerInfo.name' },
          lastPhone: { $last: '$customerInfo.phone' }
        }
      },
      {
        $lookup: {
          from: 'customers',
          let: { cid: Order.refObjectId('$_id') },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$cid'] } } }],
          as: 'customer'
        }
      },
      // Keep orders of customers removed since; show the name on the order
      { $unwind: { path: '$customer', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          customerName: { $ifNull: ['$customer.fullName', '$lastName'] },
          phoneNumber: { $ifNull: ['$customer.phoneNumber', '$lastPhone'] },
          email: '$customer.email',
          totalOrders: 1,
          totalSpent: 1,
          averageOrderValue: 1
        }
      },
      { $sort: { totalSpent: -1 } },
      { $limit: Math.min(parseInt(limit) || 100, 1000) }
    ]);
    
    if (wantsPdf(req)) {
      const totalSpent = customerData.reduce((sum, c) => sum + (c.totalSpent || 0), 0);
      const totalOrders = customerData.reduce((sum, c) => sum + (c.totalOrders || 0), 0);
      return buildReportPdf(res, {
        title: 'Customer Report',
        subtitle: `Top ${customerData.length} customers by spend · ${describePeriod(startDate, endDate)}`,
        filename: 'customer-report.pdf',
        summary: [
          // Figures for the customers listed (the top N by spend)
          { label: 'Customers Listed', value: customerData.length, color: '#3b82f6' },
          { label: 'Their Revenue', value: fmtMoney(totalSpent), color: '#10b981' },
          { label: 'Their Orders', value: totalOrders, color: '#8b5cf6' }
        ],
        sections: [{
          heading: 'Top customers',
          columns: [
            { header: '#', key: 'rank', width: 30, align: 'right' },
            { header: 'Customer', key: 'name', width: 160 },
            { header: 'Phone', key: 'phone', width: 100 },
            { header: 'Orders', key: 'orders', width: 60, align: 'right' },
            { header: 'Total Spent', key: 'spent', width: 110, align: 'right' },
            { header: 'Avg Order', key: 'avg', width: 100, align: 'right' }
          ],
          rows: customerData.map((c, i) => ({
            rank: i + 1,
            name: c.customerName || 'Unknown',
            phone: c.phoneNumber || '',
            orders: c.totalOrders,
            spent: fmtMoney(c.totalSpent),
            avg: fmtMoney(c.averageOrderValue)
          })),
          totalRow: { rank: '', name: 'TOTAL', phone: '', orders: totalOrders, spent: fmtMoney(totalSpent), avg: fmtMoney(totalOrders ? totalSpent / totalOrders : 0) }
        }]
      });
    }

    // Create workbook and worksheet
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Customer Report');
    
    // Add headers
    worksheet.columns = [
      { header: 'Customer Name', key: 'customerName', width: 25 },
      { header: 'Phone Number', key: 'phoneNumber', width: 15 },
      { header: 'Email', key: 'email', width: 30 },
      { header: 'Total Orders', key: 'totalOrders', width: 15 },
      { header: 'Total Spent', key: 'totalSpent', width: 15 },
      { header: 'Average Order Value', key: 'averageOrderValue', width: 20 }
    ];
    
    // Style headers
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };
    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    
    // Add data
    customerData.forEach(item => {
      worksheet.addRow({
        customerName: item.customerName,
        phoneNumber: item.phoneNumber,
        email: item.email || 'N/A',
        totalOrders: item.totalOrders,
        totalSpent: item.totalSpent.toFixed(2),
        averageOrderValue: item.averageOrderValue.toFixed(2)
      });
    });
    
    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=customer-report.xlsx');
    
    // Write to response
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export customer report',
      error: error.message
    });
  }
};

const exportServiceToExcel = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    let matchStage = Order.liveMatch(); // cancelled orders excluded
    
    const dateRange = buildDateRange(startDate, endDate, req.query.tz);
    if (dateRange) matchStage.createdAt = dateRange;
    
    const serviceData = await Order.aggregate([
      { $match: matchStage },
      { $unwind: '$items' },
      {
        $lookup: {
          from: 'services',
          // Older imported orders store the service as a string
          let: { sid: Order.refObjectId('$items.service') },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$sid'] } } }],
          as: 'service'
        }
      },
      // Keep lines of services removed since; use the name on the order line
      { $unwind: { path: '$service', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: Order.refKey('items.service'),
          serviceName: { $first: { $ifNull: ['$service.name', '$items.serviceName'] } },
          serviceCategory: { $first: { $reduce: { input: '$service.statuses', initialValue: '', in: { $concat: ['$$value', { $cond: [{ $eq: ['$$value', ''] }, '', ' + '] }, '$$this'] } } } },
          // Pieces only from per-piece lines (weighed lines carry quantity 1)
          totalQuantity: { $sum: { $cond: [{ $gt: ['$items.weight', 0] }, 0, { $ifNull: ['$items.quantity', 0] }] } },
          totalWeight: { $sum: '$items.weight' },
          totalRevenue: { $sum: '$items.totalPrice' },
          // An order with two lines of the same service counts once
          orderIds: { $addToSet: '$_id' }
        }
      },
      { $addFields: { orderCount: { $size: '$orderIds' } } },
      { $project: { orderIds: 0 } },
      { $sort: { totalRevenue: -1 } }
    ]);
    
    if (wantsPdf(req)) {
      const totalRevenue = serviceData.reduce((sum, r) => sum + (r.totalRevenue || 0), 0);
      const totalQty = serviceData.reduce((sum, r) => sum + (r.totalQuantity || 0), 0);
      const totalWeight = serviceData.reduce((sum, r) => sum + (r.totalWeight || 0), 0);
      const stepLabel = (steps) => (steps || '').split(' + ').filter(Boolean).map(x => ({ wash: 'Wash', dry: 'Dry', iron: 'Iron', dry_clean: 'Dry Clean', fold: 'Fold' }[x] || x)).join(' + ');
      return buildReportPdf(res, {
        title: 'Service Performance Report',
        subtitle: describePeriod(startDate, endDate),
        filename: 'service-report.pdf',
        summary: [
          { label: 'Total Revenue', value: fmtMoney(totalRevenue), color: '#10b981' },
          { label: 'Items', value: totalQty, color: '#3b82f6' },
          { label: 'Weight', value: `${totalWeight.toFixed(1)} kg`, color: '#8b5cf6' },
          { label: 'Services Used', value: serviceData.length, color: '#f59e0b' }
        ],
        sections: [{
          heading: 'Services by revenue',
          columns: [
            { header: '#', key: 'rank', width: 30, align: 'right' },
            { header: 'Service', key: 'name', width: 150 },
            { header: 'Process Steps', key: 'steps', width: 120 },
            { header: 'Qty', key: 'qty', width: 55, align: 'right' },
            { header: 'Weight (kg)', key: 'weight', width: 70, align: 'right' },
            { header: 'Orders', key: 'orders', width: 55, align: 'right' },
            { header: 'Revenue', key: 'revenue', width: 100, align: 'right' }
          ],
          rows: serviceData.map((item, i) => ({
            rank: i + 1,
            name: item.serviceName,
            steps: stepLabel(item.serviceCategory),
            qty: item.totalQuantity,
            weight: Number(item.totalWeight || 0).toFixed(1),
            orders: item.orderCount,
            revenue: fmtMoney(item.totalRevenue)
          })),
          totalRow: { rank: '', name: 'TOTAL', steps: '', qty: totalQty, weight: totalWeight.toFixed(1), orders: '', revenue: fmtMoney(totalRevenue) }
        }]
      });
    }

    // Create workbook and worksheet
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Service Report');
    
    // Add headers
    worksheet.columns = [
      { header: 'Service Name', key: 'serviceName', width: 30 },
      { header: 'Process Steps', key: 'serviceCategory', width: 20 },
      { header: 'Total Quantity', key: 'totalQuantity', width: 15 },
      { header: 'Total Weight (kg)', key: 'totalWeight', width: 18 },
      { header: 'Total Revenue', key: 'totalRevenue', width: 15 },
      { header: 'Order Count', key: 'orderCount', width: 15 }
    ];
    
    // Style headers
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };
    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    
    // Add data
    serviceData.forEach(item => {
      worksheet.addRow({
        serviceName: item.serviceName,
        serviceCategory: item.serviceCategory,
        totalQuantity: item.totalQuantity,
        totalWeight: Number(item.totalWeight || 0).toFixed(2),
        totalRevenue: item.totalRevenue.toFixed(2),
        orderCount: item.orderCount
      });
    });
    
    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=service-report.xlsx');
    
    // Write to response
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export service report',
      error: error.message
    });
  }
};

/**
 * Income vs expenses for a period.
 * Income = payments actually received (completed payments, by payment date).
 * Expenses = Expense records (by expense date).
 */
const computeIncomeExpense = async ({ startDate, endDate, groupBy = 'day', tz }) => {
  const dateRange = buildDateRange(startDate, endDate, tz);

  // --- Income: completed payments on non-deleted orders ---
  const paymentMatch = { 'payments.status': 'completed' };
  if (dateRange) paymentMatch['payments.processedAt'] = dateRange;

  const paymentPipelineBase = [
    { $match: { isDeleted: { $ne: true }, 'payments.0': { $exists: true } } },
    { $unwind: '$payments' },
    // Older payments may lack processedAt; fall back to the payment's createdAt
    { $addFields: { 'payments.processedAt': { $ifNull: ['$payments.processedAt', '$payments.createdAt'] } } },
    { $match: paymentMatch }
  ];

  const [incomeByPeriod, incomeByMethod, incomeLedger] = await Promise.all([
    Order.aggregate([
      ...paymentPipelineBase,
      { $group: { _id: periodGroupFormat(groupBy, '$payments.processedAt', tz), income: { $sum: '$payments.amount' }, count: { $sum: 1 } } }
    ]),
    Order.aggregate([
      ...paymentPipelineBase,
      { $group: { _id: '$payments.method', amount: { $sum: '$payments.amount' }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } }
    ]),
    Order.aggregate([
      ...paymentPipelineBase,
      {
        $project: {
          _id: 0,
          type: { $literal: 'income' },
          date: '$payments.processedAt',
          reference: '$orderNumber',
          description: { $concat: ['Payment - ', { $ifNull: ['$customerInfo.name', 'Customer'] }] },
          category: '$payments.method',
          amount: '$payments.amount',
          orderId: '$_id'
        }
      },
      { $sort: { date: -1 } },
      { $limit: 500 }
    ])
  ]);

  // --- Expenses ---
  const expenseMatch = {};
  if (dateRange) expenseMatch.date = dateRange;

  const [expenseByPeriod, expenseByCategory, expenseLedger] = await Promise.all([
    Expense.aggregate([
      { $match: expenseMatch },
      { $group: { _id: periodGroupFormat(groupBy, '$date', tz), expenses: { $sum: '$amount' }, count: { $sum: 1 } } }
    ]),
    Expense.aggregate([
      { $match: expenseMatch },
      { $group: { _id: '$category', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } }
    ]),
    Expense.find(expenseMatch).sort({ date: -1 }).limit(500).lean()
  ]);

  // --- Merge periods ---
  const periods = new Map();
  const ensure = (id) => {
    const key = formatPeriodKey(id, groupBy);
    if (!periods.has(key)) periods.set(key, { period: key, income: 0, expenses: 0, payments: 0, expenseEntries: 0 });
    return periods.get(key);
  };
  incomeByPeriod.forEach(p => { const row = ensure(p._id); row.income += p.income; row.payments += p.count; });
  expenseByPeriod.forEach(p => { const row = ensure(p._id); row.expenses += p.expenses; row.expenseEntries += p.count; });
  const periodRows = [...periods.values()]
    .map(r => ({ ...r, income: Math.round(r.income * 100) / 100, expenses: Math.round(r.expenses * 100) / 100, net: Math.round((r.income - r.expenses) * 100) / 100 }))
    .sort((a, b) => a.period.localeCompare(b.period));

  const totalIncome = Math.round(periodRows.reduce((s, r) => s + r.income, 0) * 100) / 100;
  const totalExpenses = Math.round(periodRows.reduce((s, r) => s + r.expenses, 0) * 100) / 100;

  const ledger = [
    ...incomeLedger,
    ...expenseLedger.map(e => ({
      type: 'expense',
      date: e.date,
      reference: e.expenseNumber,
      description: e.description,
      category: e.category,
      amount: e.amount,
      expenseId: e._id,
      staffName: e.staffName,
      paymentMethod: e.paymentMethod
    }))
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  return {
    summary: {
      totalIncome,
      totalExpenses,
      net: Math.round((totalIncome - totalExpenses) * 100) / 100,
      margin: totalIncome > 0 ? Math.round(((totalIncome - totalExpenses) / totalIncome) * 10000) / 100 : 0,
      paymentCount: incomeByMethod.reduce((s, m) => s + m.count, 0),
      expenseCount: expenseByCategory.reduce((s, c) => s + c.count, 0)
    },
    periods: periodRows,
    incomeByMethod: incomeByMethod.map(m => ({ method: m._id, amount: m.amount, count: m.count })),
    expensesByCategory: expenseByCategory.map(c => ({ category: c._id, amount: c.amount, count: c.count })),
    ledger
  };
};

const getIncomeExpenseReport = async (req, res) => {
  try {
    const { startDate, endDate, groupBy = 'day', tz } = req.query;
    const data = await computeIncomeExpense({ startDate, endDate, groupBy, tz });
    res.json({ success: true, ...data });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch income & expense report',
      error: error.message
    });
  }
};

const exportIncomeExpenseToExcel = async (req, res) => {
  try {
    const { startDate, endDate, groupBy = 'day', tz } = req.query;
    const data = await computeIncomeExpense({ startDate, endDate, groupBy, tz });

    if (wantsPdf(req)) {
      const CATEGORY_LABELS = { salary: 'Salary', utilities: 'Utilities', rent: 'Rent', supplies: 'Supplies', maintenance: 'Maintenance', transport: 'Transport', marketing: 'Marketing', other: 'Other' };
      const METHOD_LABELS = { cash: 'Cash', bank_transfer: 'Bank Transfer', card: 'Card', other: 'Other' };
      const net = data.summary.net;
      return buildReportPdf(res, {
        title: 'Income & Expense Report',
        subtitle: `${periodLabel(groupBy)} · ${describePeriod(startDate, endDate)}`,
        filename: 'income-expense-report.pdf',
        landscape: true,
        summary: [
          { label: 'Income', value: fmtMoney(data.summary.totalIncome), color: '#10b981' },
          { label: 'Expenses', value: fmtMoney(data.summary.totalExpenses), color: '#ef4444' },
          { label: net >= 0 ? 'Net Profit' : 'Net Loss', value: `${net < 0 ? '-' : ''}${fmtMoney(Math.abs(net))}`, color: net >= 0 ? '#059669' : '#dc2626', valueColor: net >= 0 ? '#047857' : '#b91c1c' },
          { label: 'Margin', value: `${data.summary.margin}%`, color: '#6366f1' },
          { label: 'Payments / Entries', value: `${data.summary.paymentCount} / ${data.summary.expenseCount}`, color: '#f59e0b' }
        ],
        sections: [
          {
            heading: 'Breakdown by period',
            columns: [
              { header: 'Period', key: 'period', width: 110 },
              { header: 'Income', key: 'income', width: 110, align: 'right' },
              { header: 'Expenses', key: 'expenses', width: 110, align: 'right' },
              { header: 'Net', key: 'net', width: 110, align: 'right' },
              { header: 'Payments', key: 'payments', width: 70, align: 'right' },
              { header: 'Expense Entries', key: 'entries', width: 90, align: 'right' }
            ],
            rows: data.periods.map(p => ({
              period: p.period, income: fmtMoney(p.income), expenses: fmtMoney(p.expenses),
              net: `${p.net < 0 ? '-' : ''}${fmtMoney(Math.abs(p.net))}`, payments: p.payments, entries: p.expenseEntries
            })),
            totalRow: {
              period: 'TOTAL', income: fmtMoney(data.summary.totalIncome), expenses: fmtMoney(data.summary.totalExpenses),
              net: `${net < 0 ? '-' : ''}${fmtMoney(Math.abs(net))}`, payments: data.summary.paymentCount, entries: data.summary.expenseCount
            }
          },
          {
            heading: 'Expenses by category',
            columns: [
              { header: 'Category', key: 'category', width: 200 },
              { header: 'Amount', key: 'amount', width: 120, align: 'right' },
              { header: 'Entries', key: 'count', width: 80, align: 'right' },
              { header: 'Share of expenses', key: 'share', width: 120, align: 'right' }
            ],
            rows: data.expensesByCategory.map(c => ({
              category: CATEGORY_LABELS[c.category] || c.category, amount: fmtMoney(c.amount), count: c.count,
              share: data.summary.totalExpenses ? `${((c.amount / data.summary.totalExpenses) * 100).toFixed(1)}%` : '0%'
            }))
          },
          {
            heading: 'Income by payment method',
            columns: [
              { header: 'Method', key: 'method', width: 200 },
              { header: 'Amount', key: 'amount', width: 120, align: 'right' },
              { header: 'Payments', key: 'count', width: 80, align: 'right' }
            ],
            rows: data.incomeByMethod.map(m => ({ method: METHOD_LABELS[m.method] || m.method, amount: fmtMoney(m.amount), count: m.count }))
          },
          {
            heading: `Transactions (${data.ledger.length})`,
            columns: [
              { header: 'Date', key: 'date', width: 95 },
              { header: 'Type', key: 'type', width: 60 },
              { header: 'Reference', key: 'reference', width: 100 },
              { header: 'Description', key: 'description', width: 220 },
              { header: 'Category / Method', key: 'category', width: 110 },
              { header: 'Income', key: 'income', width: 90, align: 'right', color: '#047857' },
              { header: 'Expense', key: 'expense', width: 90, align: 'right', color: '#b91c1c' }
            ],
            rows: data.ledger.map(e => ({
              date: new Date(e.date).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
              type: e.type === 'income' ? 'Income' : 'Expense',
              reference: e.reference,
              description: e.description,
              category: e.type === 'income' ? (METHOD_LABELS[e.category] || e.category) : (CATEGORY_LABELS[e.category] || e.category),
              income: e.type === 'income' ? fmtMoney(e.amount) : '',
              expense: e.type === 'expense' ? fmtMoney(e.amount) : ''
            }))
          }
        ]
      });
    }

    const workbook = new ExcelJS.Workbook();

    // Sheet 1: summary + periods
    const summarySheet = workbook.addWorksheet('Summary');
    summarySheet.columns = [
      { header: 'Period', key: 'period', width: 16 },
      { header: 'Income', key: 'income', width: 16 },
      { header: 'Expenses', key: 'expenses', width: 16 },
      { header: 'Net', key: 'net', width: 16 },
      { header: 'Payments', key: 'payments', width: 12 },
      { header: 'Expense Entries', key: 'expenseEntries', width: 16 }
    ];
    styleHeaderRow(summarySheet);
    data.periods.forEach(p => summarySheet.addRow({
      period: p.period,
      income: p.income.toFixed(2),
      expenses: p.expenses.toFixed(2),
      net: p.net.toFixed(2),
      payments: p.payments,
      expenseEntries: p.expenseEntries
    }));
    const totalRow = summarySheet.addRow({
      period: 'TOTAL',
      income: data.summary.totalIncome.toFixed(2),
      expenses: data.summary.totalExpenses.toFixed(2),
      net: data.summary.net.toFixed(2),
      payments: data.summary.paymentCount,
      expenseEntries: data.summary.expenseCount
    });
    totalRow.font = { bold: true };

    // Sheet 2: expenses by category
    const categorySheet = workbook.addWorksheet('Expenses by Category');
    categorySheet.columns = [
      { header: 'Category', key: 'category', width: 20 },
      { header: 'Amount', key: 'amount', width: 16 },
      { header: 'Entries', key: 'count', width: 12 }
    ];
    styleHeaderRow(categorySheet);
    data.expensesByCategory.forEach(c => categorySheet.addRow({ category: c.category, amount: c.amount.toFixed(2), count: c.count }));

    // Sheet 3: ledger
    const ledgerSheet = workbook.addWorksheet('Ledger');
    ledgerSheet.columns = [
      { header: 'Date', key: 'date', width: 20 },
      { header: 'Type', key: 'type', width: 10 },
      { header: 'Reference', key: 'reference', width: 18 },
      { header: 'Description', key: 'description', width: 40 },
      { header: 'Category / Method', key: 'category', width: 18 },
      { header: 'Income', key: 'income', width: 14 },
      { header: 'Expense', key: 'expense', width: 14 }
    ];
    styleHeaderRow(ledgerSheet);
    data.ledger.forEach(entry => ledgerSheet.addRow({
      date: new Date(entry.date).toISOString().slice(0, 16).replace('T', ' '),
      type: entry.type,
      reference: entry.reference,
      description: entry.description,
      category: entry.category,
      income: entry.type === 'income' ? entry.amount.toFixed(2) : '',
      expense: entry.type === 'expense' ? entry.amount.toFixed(2) : ''
    }));

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=income-expense-report.xlsx');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export income & expense report',
      error: error.message
    });
  }
};

module.exports = {
  getDashboardStats,
  getRevenueReport,
  getIncomeExpenseReport,
  exportIncomeExpenseToExcel,
  getOrderStatusReport,
  getCustomerReport,
  getServiceReport,
  exportRevenueToExcel,
  exportOrderStatusToExcel,
  exportCustomerToExcel,
  exportServiceToExcel
};
