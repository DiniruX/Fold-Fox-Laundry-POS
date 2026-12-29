const mongoose = require('mongoose');
const { minimumOrderAdjustment, exemptItemsSubtotal } = require('../config/pricing');

const orderItemSchema = new mongoose.Schema({
  service: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Service',
    required: true
  },
  serviceName: {
    type: String,
    required: true
  },
  quantity: {
    type: Number,
    required: true,
    min: [1, 'Quantity must be at least 1']
  },
  weight: {
    type: Number,
    default: 0,
    min: [0, 'Weight cannot be negative']
  },
  // Built-in or custom category key (see constants/clothingCategories.js and ClothingCategory model)
  clothingCategory: {
    type: String,
    trim: true,
    match: [/^[a-z0-9_]+$/, 'Invalid clothing category'],
    default: 'normal_clothes'
  },
  unitPrice: {
    type: Number,
    required: true,
    min: [0, 'Unit price cannot be negative']
  },
  totalPrice: {
    type: Number,
    required: true,
    min: [0, 'Total price cannot be negative']
  },
  estimatedTime: {
    type: Number,
    required: true,
    min: [1, 'Estimated time must be at least 1 minute']
  },
  notes: {
    type: String,
    maxLength: [200, 'Notes cannot exceed 200 characters']
  },
  // Snapshot of the service's excludeFromMinimumOrder flag (e.g. Pressing Only)
  excludeFromMinimum: {
    type: Boolean,
    default: false
  }
});

const paymentSchema = new mongoose.Schema({
  method: {
    type: String,
    enum: ['cash', 'card', 'digital_wallet', 'bank_transfer', 'upi', 'cheque'],
    required: true
  },
  amount: {
    type: Number,
    required: true,
    min: [0, 'Payment amount cannot be negative']
  },
  status: {
    type: String,
    enum: ['pending', 'completed', 'failed', 'refunded'],
    default: 'pending'
  },
  transactionId: {
    type: String,
    trim: true
  },
  notes: {
    type: String,
    maxLength: [100, 'Payment notes cannot exceed 100 characters']
  },
  processedAt: {
    type: Date
  }
}, { timestamps: true });

const orderSchema = new mongoose.Schema({
  orderNumber: {
    type: String,
    unique: true,
    index: true
  },
  customer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Customer',
    required: true
  },
  customerInfo: {
    name: {
      type: String,
      required: true,
      trim: true
    },
    phone: {
      type: String,
      required: true,
      trim: true
    },
    email: {
      type: String,
      trim: true
    },
    address: {
      street: String,
      city: String,
      country: {
        type: String,
        default: 'Sri Lanka'
      }
    }
  },
  items: [orderItemSchema],
  status: {
    type: String,
    enum: [
      'pickup',            // If pickup required - ready for pickup
      'received',          // After pickup or for self-service - items received
      'washing',          // Based on service statuses
      'drying',           // Based on service statuses
      'ironing',          // Based on service statuses
      'dry_cleaning',     // Based on service statuses
      'folding',          // Based on service statuses
      'packing',          // Items packed and ready
      'deliver',          // If delivery required - ready for delivery
      'complete'          // Order completed
    ],
    default: 'pickup'
  },
  serviceStatuses: {
    type: [String],
    enum: ['wash', 'dry', 'iron', 'dry_clean', 'fold'],
    default: []
  },
  pickupRequired: {
    type: Boolean,
    default: false
  },
  pickupAddress: {
    street: String,
    city: String,
    notes: String
  },
  // When we collect the items from the customer
  expectedPickupDate: {
    type: Date,
    index: true
  },
  // Customer collects the finished order at the shop (alternative to delivery)
  shopHandoverRequired: {
    type: Boolean,
    default: false
  },
  expectedHandoverDate: {
    type: Date,
    index: true
  },
  handedOverAt: {
    type: Date
  },
  deliveryRequired: {
    type: Boolean,
    default: false
  },
  deliveryAddress: {
    street: String,
    city: String,
    notes: String
  },
  // Date the customer expects the delivery (set when deliveryRequired)
  expectedDeliveryDate: {
    type: Date,
    index: true
  },
  actualDeliveryDate: {
    type: Date
  },
  subtotal: {
    type: Number,
    required: true,
    min: [0, 'Subtotal cannot be negative']
  },
  taxAmount: {
    type: Number,
    default: 0,
    min: [0, 'Tax amount cannot be negative']
  },
  // Express Service (1 Day Service)
  isExpressService: {
    type: Boolean,
    default: false
  },
  expressServiceFee: {
    type: Number,
    default: 0,
    min: [0, 'Express service fee cannot be negative']
  },
  // Extra Charges (e.g., hangers, bags, etc.)
  // `id` holds the ExtraItem _id when the line came from the "Other Items"
  // catalog, or a client-generated id for ad-hoc items added at payment time.
  extraCharges: {
    items: [{
      id: String,
      name: String,
      quantity: Number,
      price: Number
    }],
    total: {
      type: Number,
      default: 0,
      min: [0, 'Extra charges cannot be negative']
    }
  },
  // Pickup and Delivery Charges
  pickupCharges: {
    type: Number,
    default: 0,
    min: [0, 'Pickup charges cannot be negative']
  },
  deliveryCharges: {
    type: Number,
    default: 0,
    min: [0, 'Delivery charges cannot be negative']
  },
  deliveryDistance: {
    type: Number,
    default: 0,
    min: [0, 'Delivery distance cannot be negative']
  },
  // Discount Information (Enhanced)
  discount: {
    type: {
      type: String,
      enum: ['campaign', 'student', 'manual', 'promotion', 'none'],
      default: 'none'
    },
    // Admin-managed promotion applied to this order (type = 'promotion')
    promotion: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Discount'
    },
    // auto: derived from the customer | promotion: cashier picked an offer |
    // manual_none: cashier explicitly removed the discount
    source: {
      type: String,
      enum: ['auto', 'promotion', 'manual_none'],
      default: 'auto'
    },
    percentage: {
      type: Number,
      default: 0,
      min: 0,
      max: 100
    },
    amount: {
      type: Number,
      default: 0,
      min: 0
    },
    description: {
      type: String,
      default: ''
    },
    code: {
      type: String,
      trim: true,
      uppercase: true
    },
    isFirstOrderDiscount: {
      type: Boolean,
      default: false
    }
  },
  discountAmount: {
    type: Number,
    default: 0,
    min: [0, 'Discount amount cannot be negative']
  },
  // Added when the order would otherwise fall below MINIMUM_ORDER_AMOUNT
  minimumOrderAdjustment: {
    type: Number,
    default: 0,
    min: [0, 'Minimum order adjustment cannot be negative']
  },
  totalAmount: {
    type: Number,
    required: true,
    min: [0, 'Total amount cannot be negative']
  },
  paidAmount: {
    type: Number,
    default: 0,
    min: [0, 'Paid amount cannot be negative']
  },
  balanceAmount: {
    type: Number,
    default: 0
  },
  payments: [paymentSchema],
  specialInstructions: {
    type: String,
    maxLength: [500, 'Special instructions cannot exceed 500 characters']
  },
  staffNotes: {
    type: String,
    maxLength: [500, 'Staff notes cannot exceed 500 characters']
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  assignedStaff: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  tags: [{
    type: String,
    trim: true
  }],
  // Item confirmation tracking (for pickup orders)
  itemsConfirmed: {
    type: Boolean,
    default: false
  },
  confirmedAt: {
    type: Date
  },
  confirmedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  // Order lifecycle phase management
  orderPhase: {
    type: String,
    enum: ['draft', 'confirmed', 'processing', 'completed', 'cancelled'],
    default: 'draft',
    index: true
  },
  // Confirmation history for audit trail
  confirmationHistory: {
    estimatedTotal: Number,
    actualTotal: Number,
    difference: Number,
    confirmedAt: Date,
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    notes: String
  },
  // Receipt printing audit: copies after the first are marked "REPRINT"
  printCount: {
    type: Number,
    default: 0,
    min: 0
  },
  lastPrintedAt: {
    type: Date
  },
  lastPrintedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  // Edit permission flag
  isEditable: {
    type: Boolean,
    default: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  isDeleted: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes for better query performance
orderSchema.index({ orderNumber: 1 });
orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ pickupRequired: 1 });
orderSchema.index({ deliveryRequired: 1 });
orderSchema.index({ createdBy: 1, createdAt: -1 });
orderSchema.index({ 'customerInfo.phone': 1 });
orderSchema.index({ orderType: 1, status: 1 });
orderSchema.index({ orderPhase: 1, createdAt: -1 });

// Virtual for payment status
orderSchema.virtual('paymentStatus').get(function() {
  if (this.balanceAmount <= 0) return 'paid';
  if (this.paidAmount > 0) return 'partial';
  return 'unpaid';
});

// Virtual for order age in days
orderSchema.virtual('ageInDays').get(function() {
  const now = new Date();
  const diffTime = Math.abs(now - this.createdAt);
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
});

// Virtual for estimated completion
orderSchema.virtual('estimatedCompletion').get(function() {
  const maxTime = Math.max(...this.items.map(item => item.estimatedTime));
  return new Date(this.createdAt.getTime() + (maxTime * 60 * 1000));
});

// Pre-save middleware to generate order number
orderSchema.pre('save', async function(next) {
  try {
    if (this.isNew && !this.orderNumber) {
      const date = new Date();
      const year = date.getFullYear().toString().slice(-2);
      const month = (date.getMonth() + 1).toString().padStart(2, '0');
      const day = date.getDate().toString().padStart(2, '0');
      
      // Generate order number with timestamp to ensure uniqueness
      const timestamp = Date.now().toString().slice(-6);
      this.orderNumber = `FL${year}${month}${day}${timestamp}`;
    }
    
    // Calculate balance amount
    this.balanceAmount = this.totalAmount - this.paidAmount;
    
    next();
  } catch (error) {
    next(error);
  }
});

// Pre-save middleware to calculate totals
orderSchema.pre('save', function(next) {
  // Only recalculate if items have changed or this is a new document
  if (this.items && this.items.length > 0 && (this.isModified('items') || this.isNew)) {
    this.subtotal = this.items.reduce((sum, item) => sum + item.totalPrice, 0);
    
  // Get values, ensuring they're numbers
  const taxAmount = Number(this.taxAmount) || 0;
  const expressServiceFee = Number(this.expressServiceFee) || 0;
  const extraChargesAmount = Number(this.extraCharges?.total) || 0;
  const pickupCharges = Number(this.pickupCharges) || 0;
  const deliveryCharges = Number(this.deliveryCharges) || 0;
  const discountAmount = Number(this.discountAmount) || 0;
  
  // Calculate total with proper order of operations and rounding to avoid floating point errors
  const baseTotal = Math.round((this.subtotal + taxAmount + expressServiceFee + extraChargesAmount + pickupCharges + deliveryCharges - discountAmount) * 100) / 100;
  this.minimumOrderAdjustment = minimumOrderAdjustment(baseTotal, {
    subtotal: this.subtotal,
    exemptSubtotal: exemptItemsSubtotal(this.items)
  });
  this.totalAmount = Math.round((baseTotal + this.minimumOrderAdjustment) * 100) / 100;
  }
  next();
});

/**
 * Orders that count toward money and volume figures: not deleted and not
 * cancelled. Use this everywhere a widget sums or averages orders.
 */
const LIVE_ORDER_MATCH = Object.freeze({
  isDeleted: { $ne: true },
  status: { $ne: 'cancelled' },
  orderPhase: { $ne: 'cancelled' }
});
orderSchema.statics.liveMatch = (extra = {}) => ({ ...LIVE_ORDER_MATCH, ...extra });

/**
 * Orders imported before 2026-10-27 store references (customer, items.service,
 * ...) as strings instead of ObjectIds. These helpers match either form.
 *   refValues(id)       → [ObjectId, string] for $in inside aggregate() (not cast)
 *   refExpr(field, id)  → $expr for find()/countDocuments() (which would cast a plain $in)
 *   refKey(field)       → expression giving the reference as a string, for $group
 *   refObjectId(expr)   → expression converting a string/ObjectId reference to ObjectId, for $lookup
 */
orderSchema.statics.refValues = (id) => {
  const str = String(id);
  return mongoose.isValidObjectId(str) ? [new mongoose.Types.ObjectId(str), str] : [str];
};
orderSchema.statics.refExpr = (field, id) => ({ $expr: { $eq: [{ $toString: `$${field}` }, String(id)] } });
orderSchema.statics.refKey = (field) => ({ $toString: `$${field}` });
orderSchema.statics.refObjectId = (expr) => ({ $convert: { input: expr, to: 'objectId', onError: null, onNull: null } });

// A balance under one cent is rounding noise, not money owed
orderSchema.statics.BALANCE_EPSILON = 0.009;

/**
 * Figures for a set of orders (the same filter the list uses, so the widgets
 * always describe the orders on screen).
 *   totalOrders        every matching order, cancelled included (= list count)
 *   cancelledOrders    matching orders that were cancelled
 *   totalRevenue       sum of order totals, cancelled excluded
 *   averageOrderValue  totalRevenue / non-cancelled orders
 *   paidOrders         non-cancelled orders with nothing left to pay
 *   pendingOrders      non-cancelled orders with a balance due (unpaid/partial)
 *   outstandingBalance sum of those balances
 *   completedOrders    non-cancelled orders with status complete
 */
orderSchema.statics.getOrderStats = async function(filter = {}) {
  const eps = 0.009;
  const isCancelled = {
    $or: [{ $eq: ['$status', 'cancelled'] }, { $eq: ['$orderPhase', 'cancelled'] }]
  };
  const live = { $not: [isCancelled] };
  const due = { $and: [live, { $gt: ['$balanceAmount', eps] }] };

  const [result] = await this.aggregate([
    { $match: { ...filter, isDeleted: { $ne: true } } },
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        cancelledOrders: { $sum: { $cond: [isCancelled, 1, 0] } },
        liveOrders: { $sum: { $cond: [live, 1, 0] } },
        totalRevenue: { $sum: { $cond: [live, '$totalAmount', 0] } },
        paidOrders: { $sum: { $cond: [{ $and: [live, { $lte: ['$balanceAmount', eps] }] }, 1, 0] } },
        pendingOrders: { $sum: { $cond: [due, 1, 0] } },
        outstandingBalance: { $sum: { $cond: [due, '$balanceAmount', 0] } },
        completedOrders: { $sum: { $cond: [{ $and: [live, { $eq: ['$status', 'complete'] }] }, 1, 0] } }
      }
    }
  ]);

  const r = result || {};
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const liveOrders = r.liveOrders || 0;
  return {
    totalOrders: r.totalOrders || 0,
    cancelledOrders: r.cancelledOrders || 0,
    liveOrders,
    totalRevenue: round2(r.totalRevenue),
    averageOrderValue: liveOrders > 0 ? round2(r.totalRevenue / liveOrders) : 0,
    paidOrders: r.paidOrders || 0,
    pendingOrders: r.pendingOrders || 0,
    outstandingBalance: round2(r.outstandingBalance),
    completedOrders: r.completedOrders || 0
  };
};

// Static method to get orders by status
orderSchema.statics.getOrdersByStatus = async function() {
  return this.aggregate([
    { $match: { isDeleted: false } },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
        totalAmount: { $sum: '$totalAmount' }
      }
    },
    { $sort: { count: -1 } }
  ]);
};

// Instance method to update order status
orderSchema.methods.updateStatus = function(newStatus, staffId = null, notes = '') {
  this.status = newStatus;
  
  if (staffId && !this.assignedStaff.includes(staffId)) {
    this.assignedStaff.push(staffId);
  }
  
  if (notes) {
    this.staffNotes = this.staffNotes ? `${this.staffNotes}\n${notes}` : notes;
  }
  
  return this.save();
};

// Instance method to add payment
orderSchema.methods.addPayment = function(paymentData) {
  this.payments.push(paymentData);
  this.paidAmount += paymentData.amount;
  this.balanceAmount = this.totalAmount - this.paidAmount;
  return this.save();
};

/**
 * Apply discount to order
 * @param {Object} discountInfo - Discount information from customer.getApplicableDiscount()
 */
orderSchema.methods.applyDiscount = function(discountInfo) {
  if (!discountInfo || discountInfo.percentage === 0) {
    // No discount
    this.discount = {
      type: 'none',
      percentage: 0,
      amount: 0,
      description: 'No Discount',
      code: null,
      isFirstOrderDiscount: false
    };
    this.discountAmount = 0;
    return;
  }

  // Calculate discount amount
  const discountAmount = (this.subtotal * discountInfo.percentage) / 100;

  // Set discount information
  this.discount = {
    type: discountInfo.type,
    percentage: discountInfo.percentage,
    amount: discountAmount,
    description: discountInfo.description,
    code: discountInfo.code,
    isFirstOrderDiscount: discountInfo.type === 'campaign'
  };
  
  this.discountAmount = discountAmount;
};

/**
 * Recalculate order totals with discount, express service fee, and extra charges
 */
orderSchema.methods.recalculateTotal = function() {
  // Calculate subtotal from items
  if (this.items && this.items.length > 0) {
    this.subtotal = this.items.reduce((sum, item) => sum + item.totalPrice, 0);
  }
  
  // Get values, ensuring they're numbers and in correct order
  const subtotal = Number(this.subtotal) || 0;
  const taxAmount = Number(this.taxAmount) || 0;
  const expressServiceFee = Number(this.expressServiceFee) || 0;
  const extraChargesAmount = Number(this.extraCharges?.total) || 0;
  const pickupCharges = Number(this.pickupCharges) || 0;
  const deliveryCharges = Number(this.deliveryCharges) || 0;
  const discountAmount = Number(this.discountAmount) || 0;
  const paidAmount = Number(this.paidAmount) || 0;
  
  // Calculate total: subtotal + fees + charges - discount, then top up to the minimum
  // Use rounding to avoid floating point precision errors
  const baseTotal = Math.round((subtotal + taxAmount + expressServiceFee + extraChargesAmount + pickupCharges + deliveryCharges - discountAmount) * 100) / 100;
  this.minimumOrderAdjustment = minimumOrderAdjustment(baseTotal, {
    subtotal,
    exemptSubtotal: exemptItemsSubtotal(this.items)
  });
  this.totalAmount = Math.round((baseTotal + this.minimumOrderAdjustment) * 100) / 100;
  this.balanceAmount = Math.round((this.totalAmount - paidAmount) * 100) / 100;

  return this.totalAmount;
};

// Instance method to check if order can be edited
orderSchema.methods.canEdit = function() {
  // Cannot edit if processing started
  if (this.orderPhase === 'processing' || this.orderPhase === 'completed') {
    return { allowed: false, reason: 'Order is already being processed or completed' };
  }
  
  // Cannot edit if cancelled
  if (this.orderPhase === 'cancelled') {
    return { allowed: false, reason: 'Order is cancelled' };
  }
  
  // Cannot edit if payment made
  if (this.paidAmount > 0) {
    return { allowed: false, reason: 'Payment already received. Refund payment to edit.' };
  }
  
  // Can edit draft phase freely
  if (this.orderPhase === 'draft') {
    return { allowed: true };
  }
  
  // Can edit confirmed phase only if no payment
  if (this.orderPhase === 'confirmed' && this.paidAmount === 0) {
    return { allowed: true, warning: 'Order is confirmed. Edit will require re-confirmation.' };
  }
  
  return { allowed: false, reason: 'Order cannot be edited in current state' };
};

// Instance method to check if order can be confirmed
orderSchema.methods.canConfirm = function() {
  if (this.orderPhase !== 'draft') {
    return { allowed: false, reason: 'Order is not in draft phase' };
  }
  if (!this.pickupRequired) {
    return { allowed: false, reason: 'Walk-in orders are auto-confirmed' };
  }
  if (this.itemsConfirmed) {
    return { allowed: false, reason: 'Order already confirmed' };
  }
  return { allowed: true };
};

// Instance method to transition order phase
orderSchema.methods.transitionPhase = function(newPhase, reason = '') {
  const validTransitions = {
    draft: ['confirmed', 'cancelled'],
    confirmed: ['processing', 'cancelled'],
    processing: ['completed', 'cancelled'],
    completed: [],
    cancelled: []
  };

  const allowedPhases = validTransitions[this.orderPhase] || [];
  
  if (!allowedPhases.includes(newPhase)) {
    throw new Error(`Cannot transition from ${this.orderPhase} to ${newPhase}`);
  }

  const oldPhase = this.orderPhase;
  this.orderPhase = newPhase;
  
  // Update isEditable flag
  this.isEditable = (newPhase === 'draft' || (newPhase === 'confirmed' && this.paidAmount === 0));
  
  // Log transition if needed
  console.log(`Order ${this.orderNumber}: ${oldPhase} → ${newPhase}${reason ? ` (${reason})` : ''}`);
  
  return this;
};

// Keep the customer's cached order count / spend in step with their orders
const CUSTOMER_STAT_FIELDS = ['totalAmount', 'status', 'orderPhase', 'isDeleted', 'customer'];
orderSchema.pre('save', function(next) {
  this.$locals.refreshCustomer = this.isNew || CUSTOMER_STAT_FIELDS.some((f) => this.isModified(f));
  next();
});
orderSchema.post('save', async function(doc) {
  if (!doc.$locals?.refreshCustomer || !doc.customer) return;
  try {
    await mongoose.model('Customer').refreshOrderStats(doc.customer._id || doc.customer);
  } catch (err) {
    console.error('Failed to refresh customer stats:', err.message);
  }
});
orderSchema.post('findOneAndDelete', async function(doc) {
  if (!doc?.customer) return;
  try {
    await mongoose.model('Customer').refreshOrderStats(doc.customer._id || doc.customer);
  } catch (err) {
    console.error('Failed to refresh customer stats:', err.message);
  }
});

module.exports = mongoose.model('Order', orderSchema);