const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Service = require('../models/Service');
const Discount = require('../models/Discount');
const { generateOrderNumber } = require('../utils/helpers');
const { sendBankAccountDetails, sendOrderConfirmation, sendPickupScheduledEmail } = require('../services/notificationService');
const {
  buildExtraCharges,
  resolveDiscount,
  repriceExistingDiscount
} = require('../utils/orderPricing');
const { MINIMUM_ORDER_AMOUNT, EXPRESS_SERVICE_FEE, minimumOrderAdjustment, exemptItemsSubtotal, round2 } = require('../config/pricing');
const { resolveOffset, startOfDay, endOfDay, buildDateRange, mongoTimezone, DAY } = require('../utils/shopTime');
const { ORDER_STAGE_GROUPS, sumPaymentsReceived, dayGroupId } = require('../utils/orderMetrics');

// Fields a client may never set directly on an order
const PROTECTED_ORDER_FIELDS = [
  'orderNumber', 'customer', 'createdBy', '_id', 'orderPhase', 'itemsConfirmed',
  'confirmationHistory', 'paidAmount', 'balanceAmount', 'totalAmount', 'subtotal',
  'payments', 'isDeleted', 'discount', 'discountAmount', 'extraCharges',
  'expressServiceFee', 'confirmedAt', 'confirmedBy', 'actualDeliveryDate',
  'printCount', 'lastPrintedAt', 'lastPrintedBy'
];

// Helper function to get priceType for a category (with fallback to legacy priceType)
const getCategoryPriceType = (service, category) => {
  // Check if clothingPriceTypes exists and has the category
  let priceTypesObj = service.clothingPriceTypes;
  if (service.clothingPriceTypes instanceof Map) {
    priceTypesObj = Object.fromEntries(service.clothingPriceTypes);
  }
  
  if (priceTypesObj && priceTypesObj[category]) {
    return priceTypesObj[category];
  }
  
  // Fallback to legacy priceType
  return service.priceType || 'per_piece';
};

// Helper function to determine next status based on service statuses and order requirements
const determineNextStatus = (currentStatus, serviceStatuses, pickupRequired, deliveryRequired) => {
  // If pickup required and status is pickup, next is received
  if (currentStatus === 'pickup') {
    return 'received';
  }

  // If status is received, determine first service status
  if (currentStatus === 'received') {
    const serviceStatusOrder = ['washing', 'drying', 'ironing', 'dry_cleaning', 'folding'];
    for (const status of serviceStatusOrder) {
      if (serviceStatuses.includes(status)) {
        return status;
      }
    }
  }

  // For service statuses, determine next in sequence
  const serviceStatusOrder = ['washing', 'drying', 'ironing', 'dry_cleaning', 'folding'];
  const currentIndex = serviceStatusOrder.indexOf(currentStatus);
  
  if (currentIndex !== -1) {
    // Find next service status
    for (let i = currentIndex + 1; i < serviceStatusOrder.length; i++) {
      if (serviceStatuses.includes(serviceStatusOrder[i])) {
        return serviceStatusOrder[i];
      }
    }
    // If no more services, move to packing
    return 'packing';
  }

  // If status is packing, determine if delivery is needed or mark complete
  if (currentStatus === 'packing') {
    if (deliveryRequired) {
      return 'deliver';
    }
    return 'complete';
  }

  // If status is deliver, mark order complete
  if (currentStatus === 'deliver') {
    return 'complete';
  }

  if (currentStatus === 'complete') {
    return 'complete';
  }

  return currentStatus; // Return current status if no progression
};

// Create new order
const createOrder = async (req, res) => {
  try {
    const {
      customerId,
      items,
      pickupRequired,
      pickupAddress,
      deliveryRequired,
      deliveryAddress,
      specialInstructions,
      tags,
      isExpressService = false,
      expectedDeliveryDate,
      shopHandoverRequired = false,
      expectedHandoverDate,
      expectedPickupDate,
      extraItems = [],
      discountId,
      noDiscount = false
    } = req.body;

    // Validate required fields
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Order items are required'
      });
    }

    // Pickup and delivery are optional but addresses required if they are enabled
    if (pickupRequired && !pickupAddress) {
      return res.status(400).json({
        success: false,
        message: 'Pickup address is required when pickup is enabled'
      });
    }

    if (deliveryRequired && !deliveryAddress) {
      return res.status(400).json({
        success: false,
        message: 'Delivery address is required when delivery is enabled'
      });
    }

    // How the customer gets the order back: delivery OR shop handover (not both)
    const wantsDelivery = deliveryRequired === true || deliveryRequired === 'true';
    const wantsHandover = shopHandoverRequired === true || shopHandoverRequired === 'true';
    if (wantsDelivery && wantsHandover) {
      return res.status(400).json({ success: false, message: 'Choose either delivery or shop handover, not both' });
    }

    const parseRequiredDate = (value, label) => {
      const d = value ? new Date(value) : null;
      if (!d || Number.isNaN(d.getTime())) {
        const err = new Error(`A valid ${label} date is required`);
        err.statusCode = 400;
        throw err;
      }
      return d;
    };

    let parsedDeliveryDate = null;
    let parsedHandoverDate = null;
    let parsedPickupDate = null;
    try {
      if (wantsDelivery) parsedDeliveryDate = parseRequiredDate(expectedDeliveryDate, 'delivery');
      if (wantsHandover) parsedHandoverDate = parseRequiredDate(expectedHandoverDate, 'handover');
      if (pickupRequired) {
        // Pickup date defaults to today when not supplied
        parsedPickupDate = expectedPickupDate ? parseRequiredDate(expectedPickupDate, 'pickup') : new Date();
      }
    } catch (dateError) {
      if (dateError.statusCode === 400) {
        return res.status(400).json({ success: false, message: dateError.message });
      }
      throw dateError;
    }

    // Validate and enrich order items with service details
    const enrichedItems = [];
    let totalEstimatedTime = 0;
    const allServiceStatuses = new Set(); // Collect all unique service statuses

    for (const item of items) {
      const service = await Service.findById(item.serviceId);
      if (!service) {
        return res.status(400).json({
          success: false,
          message: `Service not found: ${item.serviceId}`
        });
      }

      // Add service statuses to the set
      if (service.statuses && Array.isArray(service.statuses)) {
        service.statuses.forEach(status => allServiceStatuses.add(status));
      }

      // Calculate pricing based on service type and clothing category
      let unitPrice = service.basePrice;
      const clothingCategory = item.clothingCategory || 'normal_clothes';
      
      // Get category-specific priceType
      const categoryPriceType = getCategoryPriceType(service, clothingCategory);
      
      // Both per_kg and per_piece now use clothing category pricing
      if (clothingCategory) {
        // Convert Map to Object if necessary
        let pricesObj = service.clothingPrices;
        if (service.clothingPrices instanceof Map) {
          pricesObj = Object.fromEntries(service.clothingPrices);
        }
        
        // Try to get the price for the category
        const clothingPrice = pricesObj?.[clothingCategory];
        
        if (clothingPrice !== undefined && clothingPrice !== null && clothingPrice > 0) {
          unitPrice = Number(clothingPrice);
        } else {
          return res.status(400).json({
            success: false,
            message: `No price found for clothing category: "${clothingCategory}" in service: "${service.name}". Available categories: ${Object.keys(pricesObj || {}).join(', ') || 'NONE'}`
          });
        }
      }

      // Validate weight/quantity based on category-specific price type
      if (categoryPriceType === 'per_kg') {
        if (!item.weight || item.weight <= 0) {
          return res.status(400).json({
            success: false,
            message: `Weight is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
          });
        }
      } else if (categoryPriceType === 'per_piece') {
        if (!item.quantity || item.quantity <= 0) {
          return res.status(400).json({
            success: false,
            message: `Quantity is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
          });
        }
      }

      const totalPrice = categoryPriceType === 'per_kg' 
        ? unitPrice * item.weight
        : unitPrice * item.quantity;

      enrichedItems.push({
        service: service._id,
        serviceName: service.name,
        quantity: item.quantity || 1,
        weight: item.weight || 0,
        clothingCategory: item.clothingCategory || 'normal_clothes',
        unitPrice,
        totalPrice,
        estimatedTime: service.estimatedTime,
        notes: item.notes || '',
        excludeFromMinimum: Boolean(service.excludeFromMinimumOrder)
      });

      totalEstimatedTime += service.estimatedTime;
    }

    // Handle customer (only existing customers allowed)
    let customer;
    if (customerId) {
      customer = await Customer.findById(customerId);
      if (!customer) {
        return res.status(400).json({
          success: false,
          message: 'Customer not found'
        });
      }
    } else {
      return res.status(400).json({
        success: false,
        message: 'customerId is required - only existing customers can place orders'
      });
    }

    // Calculate totals
    const subtotal = enrichedItems.reduce((sum, item) => sum + item.totalPrice, 0);
    const taxAmount = 0; // Can be configured later

    // Extra items (hangers, bags, ...) priced from the "Other Items" catalog,
    // and the discount (admin promotion chosen by the cashier, or the
    // customer's own student / campaign entitlement)
    let extraCharges;
    let discountInfo;
    try {
      extraCharges = await buildExtraCharges(extraItems);
      discountInfo = await resolveDiscount({
        customer,
        subtotal,
        discountId,
        noDiscount: noDiscount === true || noDiscount === 'true'
      });
    } catch (pricingError) {
      if (pricingError.statusCode === 400) {
        return res.status(400).json({ success: false, message: pricingError.message });
      }
      throw pricingError;
    }
    const discountAmount = discountInfo.amount;

    // Calculate express service fee (1 Day Service)
    const expressServiceFee = isExpressService ? EXPRESS_SERVICE_FEE : 0;
    
    // Get pickup and delivery charges from request (or use defaults)
    let pickupCharges = 0;
    let deliveryCharges = 0;
    let deliveryDistance = req.body.deliveryDistance || 0;
    
    // If pickup is required, get charges from request or set default
    if (pickupRequired) {
      // Check explicitly for undefined/null to allow 0 (free) values
      pickupCharges = (req.body.pickupCharges !== undefined && req.body.pickupCharges !== null) 
        ? parseFloat(req.body.pickupCharges) 
        : 50; // Default LKR 50 only if not provided
    }
    
    // If delivery is required, get charges from request
    if (deliveryRequired) {
      // Check explicitly for undefined/null to allow 0 (free) values
      deliveryCharges = (req.body.deliveryCharges !== undefined && req.body.deliveryCharges !== null)
        ? parseFloat(req.body.deliveryCharges)
        : 0;
      // If no custom charge provided and distance > 40km, calculate charge
      if (deliveryCharges === 0 && deliveryDistance > 40) {
        deliveryCharges = (deliveryDistance - 40) * 10; // LKR 10 per km beyond 40km
      }
    }
    
    const baseTotal = round2(subtotal + taxAmount + expressServiceFee + extraCharges.total + pickupCharges + deliveryCharges - discountAmount);
    const minimumAdjustment = minimumOrderAdjustment(baseTotal, {
      subtotal,
      exemptSubtotal: exemptItemsSubtotal(enrichedItems)
    });
    const totalAmount = round2(baseTotal + minimumAdjustment);

    // Use customer address as default if not provided
    const finalPickupAddress = pickupAddress || customer.address || {};
    const finalDeliveryAddress = deliveryAddress || customer.address || {};

    // Every order is confirmed as soon as it is created. Pickup orders simply
    // start at the "pickup" step; walk-ins start at "received".
    const isPickupOrder = pickupRequired === true || pickupRequired === 'true';
    const initialStatus = isPickupOrder ? 'pickup' : 'received';
    const initialPhase = 'confirmed';
    const itemsConfirmed = true;

    // Create order
    const orderData = {
      customer: customer._id,
      customerInfo: {
        name: customer.fullName,
        phone: customer.phoneNumber,
        email: customer.email,
        address: customer.address
      },
      items: enrichedItems,
      serviceStatuses: Array.from(allServiceStatuses), // Add service statuses from all services
      pickupRequired: pickupRequired || false,
      pickupAddress: finalPickupAddress,
      deliveryRequired: wantsDelivery,
      deliveryAddress: finalDeliveryAddress,
      shopHandoverRequired: wantsHandover,
      expectedHandoverDate: wantsHandover ? parsedHandoverDate : null,
      expectedPickupDate: isPickupOrder ? parsedPickupDate : null,
      subtotal,
      taxAmount,
      isExpressService,
      expressServiceFee,
      extraCharges,
      pickupCharges,
      deliveryCharges,
      deliveryDistance,
      discount: discountInfo, // Add discount object
      discountAmount,
      minimumOrderAdjustment: minimumAdjustment,
      totalAmount,
      paidAmount: 0,
      balanceAmount: totalAmount,
      specialInstructions,
      tags: tags || [],
      expectedDeliveryDate: wantsDelivery ? parsedDeliveryDate : null,
      createdBy: req.user.id,
      status: initialStatus,
      orderPhase: initialPhase,
      itemsConfirmed: itemsConfirmed,
      isEditable: true
    };

    const order = await Order.create(orderData);

    // Track how often a promotion is used
    if (discountInfo.type === 'promotion' && discountInfo.promotion) {
      Discount.updateOne({ _id: discountInfo.promotion }, { $inc: { usageCount: 1 } }).catch(() => {});
    }

    // Customer order count / spend are refreshed by the Order save hook

    // Orders are confirmed on creation, so the first-order flag is set right away
    if (!customer.firstOrderCompleted) {
      await customer.markFirstOrderCompleted(order._id);
    }

    // Send appropriate email to customer based on order type
    try {
      if (customer.email && customer.email.trim() !== '') {
        if (order.pickupRequired) {
          // PICKUP ORDER: Send Email 1 (Pickup Scheduled - No amounts)
          await sendPickupScheduledEmail({
            email: customer.email,
            orderNumber: order.orderNumber,
            customerName: customer.fullName,
            pickupAddress: finalPickupAddress
          });
        } else {
          // WALK-IN ORDER: Send Email 2 (Order Confirmed - Full details)
          await sendOrderConfirmation({
            email: customer.email,
            orderNumber: order.orderNumber,
            customerName: customer.fullName,
            totalAmount: order.totalAmount,
            orderDetails: {
              items: enrichedItems,
              pickupRequired: order.pickupRequired,
              deliveryRequired: order.deliveryRequired,
              estimatedTime: totalEstimatedTime,
              subtotal: order.subtotal,
              discountAmount: order.discountAmount,
              minimumOrderAdjustment: order.minimumOrderAdjustment,
              taxAmount: order.taxAmount,
              expressServiceFee: order.expressServiceFee,
              extraCharges: order.extraCharges,
              pickupCharges: order.pickupCharges,
              deliveryCharges: order.deliveryCharges,
              deliveryDistance: order.deliveryDistance
            }
          });
        }
      }
    } catch (emailError) {
      // Log error but don't fail the order creation
      // Order is still created successfully even if email fails
    }

    res.status(201).json({
      success: true,
      message: 'Order created successfully',
      data: {
        order: await Order.findById(order._id)
          .populate('customer', 'fullName phoneNumber address')
          .populate('items.service', 'name priceType basePrice clothingPrices clothingPriceTypes statuses')
          .populate('createdBy', 'name')
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to create order',
      error: error.message
    });
  }
};

// Calendar: pickups, deliveries and shop handovers in a date window, plus
// required ones that still have no date.
const getDeliverySchedule = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const range = {};
    if (startDate) {
      const d = new Date(startDate);
      if (!Number.isNaN(d.getTime())) range.$gte = d;
    }
    if (endDate) {
      const d = new Date(endDate);
      if (!Number.isNaN(d.getTime())) range.$lte = d;
    }
    const hasRange = Object.keys(range).length > 0;

    const base = { isDeleted: { $ne: true }, orderPhase: { $ne: 'cancelled' } };
    const select = 'orderNumber customerInfo pickupAddress deliveryAddress status orderPhase totalAmount balanceAmount paidAmount '
      + 'pickupRequired expectedPickupDate deliveryRequired expectedDeliveryDate actualDeliveryDate shopHandoverRequired expectedHandoverDate handedOverAt '
      + 'items.serviceName items.quantity items.weight createdAt specialInstructions';

    const TYPES = [
      { type: 'pickup', flag: 'pickupRequired', dateField: 'expectedPickupDate', isDone: (o) => o.status !== 'pickup' },
      { type: 'delivery', flag: 'deliveryRequired', dateField: 'expectedDeliveryDate', isDone: (o) => o.status === 'complete' || !!o.actualDeliveryDate },
      { type: 'handover', flag: 'shopHandoverRequired', dateField: 'expectedHandoverDate', isDone: (o) => o.status === 'complete' || !!o.handedOverAt }
    ];

    const orders = await Order.find({
      ...base,
      $or: TYPES.map(t => ({ [t.flag]: true }))
    }).select(select).sort({ createdAt: 1 }).lean();

    const events = [];
    const unscheduled = [];
    orders.forEach((order) => {
      TYPES.forEach((t) => {
        if (!order[t.flag]) return;
        const date = order[t.dateField];
        const done = t.isDone(order);
        if (!date) {
          if (!done) unscheduled.push({ type: t.type, order });
          return;
        }
        const time = new Date(date).getTime();
        if (hasRange && ((range.$gte && time < range.$gte.getTime()) || (range.$lte && time > range.$lte.getTime()))) return;
        events.push({ type: t.type, date, done, order });
      });
    });
    events.sort((a, b) => new Date(a.date) - new Date(b.date));

    res.json({ success: true, data: { events, unscheduled } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch schedule', error: error.message });
  }
};

// Pricing rules the POS needs for live estimates (server stays authoritative)
const getPricingConfig = (req, res) => {
  res.json({
    success: true,
    data: {
      minimumOrderAmount: MINIMUM_ORDER_AMOUNT,
      expressServiceFee: EXPRESS_SERVICE_FEE
    }
  });
};

// Get all orders with filtering and pagination
const getOrders = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      status,
      paymentStatus,
      serviceStatus,
      customerId,
      staffId,
      startDate,
      endDate,
      search,
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    // Build filter object
    const filter = { isDeleted: false };

    if (status) {
      if (Array.isArray(status)) {
        filter.status = { $in: status };
      } else {
        filter.status = status;
      }
    }

    // Filter by payment status
    if (paymentStatus) {
      if (paymentStatus === 'paid') {
        filter.balanceAmount = { $lte: Order.BALANCE_EPSILON };
      } else if (paymentStatus === 'unpaid') {
        // Matches the "Unpaid Orders" widget: money still due on a live order
        filter.balanceAmount = { $gt: Order.BALANCE_EPSILON };
        filter.orderPhase = { $ne: 'cancelled' };
        if (!filter.status) filter.status = { $ne: 'cancelled' };
      }
    }

    // Filter by service status
    if (serviceStatus) {
      filter.serviceStatuses = { $in: [serviceStatus] };
    }

    // Filter by express service (1 Day Service)
    if (req.query.isExpressService !== undefined) {
      filter.isExpressService = req.query.isExpressService === 'true' || req.query.isExpressService === true;
    }

    // $expr: older imported orders store these references as strings
    const exprs = [];
    if (customerId) {
      exprs.push({ $eq: [{ $toString: '$customer' }, String(customerId)] });
    }

    if (staffId) {
      exprs.push({ $in: [String(staffId), { $map: { input: { $ifNull: ['$assignedStaff', []] }, in: { $toString: '$$this' } } }] });
    }
    if (exprs.length) filter.$expr = exprs.length === 1 ? exprs[0] : { $and: exprs };

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
    }

    if (search) {
      filter.$or = [
        { orderNumber: { $regex: search, $options: 'i' } },
        { 'customerInfo.name': { $regex: search, $options: 'i' } },
        { 'customerInfo.phone': { $regex: search, $options: 'i' } }
      ];
    }

    // Calculate pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Build sort object
    const sort = {};
    sort[sortBy] = sortOrder === 'desc' ? -1 : 1;

    // Execute query
    const orders = await Order.find(filter)
      .populate('customer', 'fullName phoneNumber address')
      .populate('items.service', 'name priceType basePrice clothingPrices clothingPriceTypes estimatedTime statuses')
      .populate('createdBy', 'name')
      .populate('assignedStaff', 'name')
      .sort(sort)
      .skip(skip)
      .limit(parseInt(limit));

    const totalOrders = await Order.countDocuments(filter);
    const totalPages = Math.ceil(totalOrders / parseInt(limit));

    // Get order statistics
    const stats = await Order.getOrderStats(filter);

    res.json({
      success: true,
      data: {
        orders,
        pagination: {
          currentPage: parseInt(page),
          totalPages,
          totalOrders,
          hasNext: parseInt(page) < totalPages,
          hasPrev: parseInt(page) > 1
        },
        stats
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
      error: error.message
    });
  }
};

// Get single order by ID
const getOrder = async (req, res) => {
  try {
    const { id } = req.params;

    const order = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber address')
      .populate('items.service', 'name priceType basePrice clothingPrices clothingPriceTypes estimatedTime statuses')
      .populate('createdBy', 'name')
      .populate('assignedStaff', 'name');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    res.json({
      success: true,
      data: { order }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch order',
      error: error.message
    });
  }
};

// Update order
const updateOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    // Get the order first to check if it can be edited
    const existingOrder = await Order.findById(id);
    if (!existingOrder) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Check if order can be edited
    const canEdit = existingOrder.canEdit();
    if (!canEdit.allowed) {
      return res.status(403).json({
        success: false,
        message: canEdit.reason,
        orderPhase: existingOrder.orderPhase,
        paidAmount: existingOrder.paidAmount
      });
    }

    // Pricing inputs are handled explicitly below, never assigned directly
    const { extraItems, discountId, noDiscount } = updateData;
    delete updateData.extraItems;
    delete updateData.discountId;
    delete updateData.noDiscount;

    // Remove fields that shouldn't be updated directly (system-managed or money fields)
    PROTECTED_ORDER_FIELDS.forEach(field => delete updateData[field]);

    // If items are being updated, enrich them with service details
    if (updateData.items && Array.isArray(updateData.items)) {
      const enrichedItems = [];
      
      for (const item of updateData.items) {
        // If item already has service details, use them (for existing items)
        if (item.service && item.serviceName && item.unitPrice && item.totalPrice) {
          enrichedItems.push(item);
          continue;
        }

        // Otherwise, enrich the item (for new/modified items)
        const service = await Service.findById(item.serviceId);
        if (!service) {
          return res.status(400).json({
            success: false,
            message: `Service not found: ${item.serviceId}`
          });
        }

        // Calculate pricing based on service type and clothing category
        let unitPrice = service.basePrice;
        const clothingCategory = item.clothingCategory || 'normal_clothes';
        
        // Get category-specific priceType
        const categoryPriceType = getCategoryPriceType(service, clothingCategory);
        
        // Both per_kg and per_piece now use clothing category pricing
        if (clothingCategory) {
          // Convert Map to Object if necessary
          let pricesObj = service.clothingPrices;
          if (service.clothingPrices instanceof Map) {
            pricesObj = Object.fromEntries(service.clothingPrices);
          }
          
          // Try to get the price for the category
          const clothingPrice = pricesObj?.[clothingCategory];
          
          if (clothingPrice !== undefined && clothingPrice !== null) {
            unitPrice = Number(clothingPrice);
          } else {
            return res.status(400).json({
              success: false,
              message: `No price found for clothing category: ${clothingCategory} in service: ${service.name}. Available categories: ${Object.keys(pricesObj || {}).join(', ')}`
            });
          }
        }

        // Validate weight/quantity based on category-specific price type
        if (categoryPriceType === 'per_kg') {
          if (!item.weight || item.weight <= 0) {
            return res.status(400).json({
              success: false,
              message: `Weight is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
            });
          }
        } else if (categoryPriceType === 'per_piece') {
          if (!item.quantity || item.quantity <= 0) {
            return res.status(400).json({
              success: false,
              message: `Quantity is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
            });
          }
        }

        const totalPrice = categoryPriceType === 'per_kg' 
          ? unitPrice * item.weight
          : unitPrice * item.quantity;

        enrichedItems.push({
          service: service._id,
          serviceName: service.name,
          quantity: item.quantity || 1,
          weight: item.weight || 0,
          clothingCategory: item.clothingCategory || 'normal_clothes',
          unitPrice,
          totalPrice,
          estimatedTime: service.estimatedTime,
          notes: item.notes || '',
          excludeFromMinimum: Boolean(service.excludeFromMinimumOrder)
        });
      }

      // Items passed through as-is take the exemption from their service's current flag
      const passthroughIds = enrichedItems
        .filter(item => item.excludeFromMinimum === undefined)
        .map(item => item.service?._id || item.service);
      if (passthroughIds.length > 0) {
        const exemptServices = await Service.find({ _id: { $in: passthroughIds }, excludeFromMinimumOrder: true }).select('_id').lean();
        const exemptIds = new Set(exemptServices.map(svc => String(svc._id)));
        enrichedItems.forEach(item => {
          if (item.excludeFromMinimum === undefined) {
            item.excludeFromMinimum = exemptIds.has(String(item.service?._id || item.service));
          }
        });
      }
      
      updateData.items = enrichedItems;
    }

    // Apply the updates to existing order
    Object.assign(existingOrder, updateData);

    // Express fee follows the express flag
    if (updateData.isExpressService !== undefined) {
      existingOrder.expressServiceFee = updateData.isExpressService ? EXPRESS_SERVICE_FEE : 0;
    }
    if (updateData.pickupRequired === false) existingOrder.pickupCharges = 0;
    if (updateData.deliveryRequired === false) {
      existingOrder.deliveryCharges = 0;
      existingOrder.expectedDeliveryDate = null;
    }
    if (updateData.expectedDeliveryDate !== undefined) {
      const d = updateData.expectedDeliveryDate ? new Date(updateData.expectedDeliveryDate) : null;
      if (d && Number.isNaN(d.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid delivery date' });
      }
      existingOrder.expectedDeliveryDate = existingOrder.deliveryRequired ? d : null;
    }
    if (existingOrder.deliveryRequired && !existingOrder.expectedDeliveryDate) {
      return res.status(400).json({ success: false, message: 'A delivery date is required when delivery is enabled' });
    }

    // Shop handover (mutually exclusive with delivery)
    if (updateData.shopHandoverRequired === false) existingOrder.expectedHandoverDate = null;
    if (updateData.expectedHandoverDate !== undefined) {
      const d = updateData.expectedHandoverDate ? new Date(updateData.expectedHandoverDate) : null;
      if (d && Number.isNaN(d.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid handover date' });
      }
      existingOrder.expectedHandoverDate = existingOrder.shopHandoverRequired ? d : null;
    }
    if (existingOrder.deliveryRequired && existingOrder.shopHandoverRequired) {
      return res.status(400).json({ success: false, message: 'Choose either delivery or shop handover, not both' });
    }
    if (existingOrder.shopHandoverRequired && !existingOrder.expectedHandoverDate) {
      return res.status(400).json({ success: false, message: 'A handover date is required when shop handover is selected' });
    }

    // Pickup date
    if (updateData.pickupRequired === false) existingOrder.expectedPickupDate = null;
    if (updateData.expectedPickupDate !== undefined) {
      const d = updateData.expectedPickupDate ? new Date(updateData.expectedPickupDate) : null;
      if (d && Number.isNaN(d.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid pickup date' });
      }
      existingOrder.expectedPickupDate = existingOrder.pickupRequired ? d : null;
    }
    if (existingOrder.pickupRequired && !existingOrder.expectedPickupDate) {
      existingOrder.expectedPickupDate = new Date();
    }

    // Re-price extras and the discount against the (possibly new) subtotal
    try {
      if (extraItems !== undefined) {
        existingOrder.extraCharges = await buildExtraCharges(extraItems);
      }

      const newSubtotal = existingOrder.items.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0);
      const customer = await Customer.findById(existingOrder.customer);
      const wantsNoDiscount = noDiscount === true || noDiscount === 'true';

      let discountInfo;
      if (discountId || wantsNoDiscount) {
        discountInfo = await resolveDiscount({ customer, subtotal: newSubtotal, discountId, noDiscount: wantsNoDiscount });
      } else {
        discountInfo = await repriceExistingDiscount(existingOrder, customer, newSubtotal);
      }

      const previousPromotion = existingOrder.discount?.promotion ? String(existingOrder.discount.promotion) : null;
      const nextPromotion = discountInfo.promotion ? String(discountInfo.promotion) : null;
      if (previousPromotion !== nextPromotion) {
        if (previousPromotion) Discount.updateOne({ _id: previousPromotion }, { $inc: { usageCount: -1 } }).catch(() => {});
        if (nextPromotion) Discount.updateOne({ _id: nextPromotion }, { $inc: { usageCount: 1 } }).catch(() => {});
      }

      existingOrder.discount = discountInfo;
      existingOrder.discountAmount = discountInfo.amount;
    } catch (pricingError) {
      if (pricingError.statusCode === 400) {
        return res.status(400).json({ success: false, message: pricingError.message });
      }
      throw pricingError;
    }

    existingOrder.recalculateTotal();
    await existingOrder.save();

    // Reload with populated data
    const order = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber address')
      .populate('items.service', 'name priceType clothingPrices clothingPriceTypes statuses')
      .populate('createdBy', 'name');

    res.json({
      success: true,
      message: 'Order updated successfully',
      warning: canEdit.warning,
      data: { order }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to update order',
      error: error.message
    });
  }
};

// Update order status
const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, notes, staffId, autoProgress } = req.body;

    const validStatuses = [
      'pickup', 'received', 'washing', 'drying', 'ironing', 
      'dry_cleaning', 'folding', 'packing', 'deliver', 'complete'
    ];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid order status'
      });
    }

    const order = await Order.findById(id)
      .populate('items.service', 'name priceType clothingPrices clothingPriceTypes statuses');
    
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // If autoProgress is true, determine next status automatically
    let newStatus = status;
    if (autoProgress) {
      // Get all service statuses from order items
      const allServiceStatuses = order.items.reduce((acc, item) => {
        if (item.service && item.service.statuses) {
          acc.push(...item.service.statuses);
        }
        return acc;
      }, []);
      
      // Remove duplicates
      const uniqueServiceStatuses = [...new Set(allServiceStatuses)];
      
      newStatus = determineNextStatus(
        order.status, 
        uniqueServiceStatuses, 
        order.pickupRequired, 
        order.deliveryRequired
      );
    }

    await order.updateStatus(newStatus, staffId, notes);

    // Stamp hand-back times when the order is closed manually
    if (newStatus === 'complete') {
      const now = new Date();
      if (order.deliveryRequired && !order.actualDeliveryDate) order.actualDeliveryDate = now;
      if (order.shopHandoverRequired && !order.handedOverAt) order.handedOverAt = now;
      await order.save();
    }

    // Handle phase transitions based on status changes
    // Transition to completed phase when order reaches final statuses
    if ((newStatus === 'deliver' || newStatus === 'complete') && order.orderPhase === 'processing') {
      order.transitionPhase('completed', `Order ${newStatus === 'deliver' ? 'ready for delivery' : 'completed'}`);
      await order.save();
      console.log(`Order ${order.orderNumber} transitioned to completed phase (status: ${newStatus})`);
    }

    res.json({
      success: true,
      message: `Order status updated to ${newStatus} successfully`,
      data: { order }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to update order status',
      error: error.message
    });
  }
};

// Add payment to order
const addPayment = async (req, res) => {
  try {
    const { id } = req.params;
    const { method, amount, transactionId, notes, status = 'completed', extraCharges } = req.body;

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Validate payment method
    if (!['cash', 'bank_transfer'].includes(method)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid payment method. Only cash and bank_transfer are allowed.'
      });
    }

    // For bank transfer, transaction ID is required
    if (method === 'bank_transfer' && !transactionId) {
      return res.status(400).json({
        success: false,
        message: 'Transaction ID is required for bank transfer payments'
      });
    }

    // Amount must be a positive number and may not exceed what is still owed
    // (extras added with this payment, if any, raise the balance first)
    const paymentAmount = Math.round((Number(amount) || 0) * 100) / 100;
    if (paymentAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Payment amount must be greater than 0' });
    }
    const pendingExtras = extraCharges?.items?.length ? Number(extraCharges.total) || 0 : 0;
    const maxPayable = Math.round((order.balanceAmount + pendingExtras) * 100) / 100;
    if (paymentAmount > maxPayable + 0.009) {
      return res.status(400).json({
        success: false,
        message: `Payment of ${paymentAmount} exceeds the remaining balance of ${maxPayable}`
      });
    }

    // Handle extra charges (e.g., hangers, bags, etc.)
    if (extraCharges && extraCharges.items && extraCharges.items.length > 0) {
      // Add or update extra charges on the order
      if (!order.extraCharges) {
        order.extraCharges = { items: [], total: 0 };
      }
      
      // Append new extra items
      order.extraCharges.items.push(...extraCharges.items);
      
      // Update total extra charges
      order.extraCharges.total = (order.extraCharges.total || 0) + extraCharges.total;
      
      // Recalculate order total to include extra charges
      order.recalculateTotal();
      
      console.log(`[Payment] Added extra charges: ${extraCharges.total} to order ${order.orderNumber}`);
      console.log(`[Payment] New order total: ${order.totalAmount}`);
    }

    // For cash payments, no transaction ID needed
    const paymentData = {
      method,
      amount: paymentAmount,
      transactionId: method === 'cash' ? null : transactionId,
      notes,
      status,
      processedAt: new Date()
    };

    await order.addPayment(paymentData);

    // A fully paid order is finished: jump straight to complete from any status
    if (order.balanceAmount <= 0) {
      const now = new Date();
      order.status = 'complete';
      if (order.orderPhase !== 'completed') {
        order.orderPhase = 'completed';
        order.isEditable = false;
      }
      if (order.deliveryRequired && !order.actualDeliveryDate) order.actualDeliveryDate = now;
      if (order.shopHandoverRequired && !order.handedOverAt) order.handedOverAt = now;
      await order.save();
    } else if (order.orderPhase === 'confirmed' && order.paidAmount > 0) {
      // Transition to processing phase when first (partial) payment is made
      order.transitionPhase('processing', 'Payment received, order now in processing');
      await order.save();
    }

    // Reload order with populated data
    const updatedOrder = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber email')
      .populate('items.service', 'name basePrice clothingPrices clothingPriceTypes estimatedTime statuses')
      .populate('createdBy', 'fullName email')
      .populate('assignedStaff', 'fullName phoneNumber');

    // Send receipt email automatically if order is fully paid
    try {
      if (updatedOrder.balanceAmount <= 0 && updatedOrder.customer?.email) {
        const { sendReceipt } = require('../services/notificationService');
        await sendReceipt({
          email: updatedOrder.customer.email,
          orderNumber: updatedOrder.orderNumber,
          customerName: updatedOrder.customer.fullName,
          order: updatedOrder
        });
      }
    } catch (emailError) {
      // Don't fail the payment if email fails
    }

    res.json({
      success: true,
      message: `Payment added successfully via ${method === 'cash' ? 'cash' : 'bank transfer'}`,
      data: { order: updatedOrder }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to add payment',
      error: error.message
    });
  }
};

// Delete order (hard delete - admin only)
const deleteOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const { force = false } = req.query; // Optional force parameter

    const order = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber email');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Safety checks before hard delete
    if (order.paidAmount > 0 && !force) {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete order with payments. Refund payments first or use force=true parameter.',
        orderPhase: order.orderPhase,
        paidAmount: order.paidAmount
      });
    }

    if ((order.orderPhase === 'processing' || order.orderPhase === 'completed') && !force) {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete order that is being processed or completed. Cancel the order first or use force=true.',
        orderPhase: order.orderPhase
      });
    }

    // Log deletion for audit trail
    console.log(`[DELETE ORDER] Admin ${req.user.id} is permanently deleting order ${order.orderNumber}`, {
      orderId: order._id,
      customerId: order.customer?._id,
      totalAmount: order.totalAmount,
      paidAmount: order.paidAmount,
      status: order.status,
      phase: order.orderPhase
    });

    // Customer order count / spend are refreshed by the Order delete hook
    // HARD DELETE - permanently remove from database
    await Order.findByIdAndDelete(id);

    res.json({
      success: true,
      message: 'Order permanently deleted from database',
      deletedOrder: {
        orderNumber: order.orderNumber,
        customerId: order.customer?._id,
        totalAmount: order.totalAmount
      }
    });
  } catch (error) {
    console.error('[DELETE ORDER ERROR]', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete order',
      error: error.message
    });
  }
};

// Get order analytics
const getOrderAnalytics = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const offset = resolveOffset(req.query.tz);

    const filter = { isDeleted: false };
    const range = buildDateRange(startDate, endDate, offset);
    if (range) filter.createdAt = range;
    const liveFilter = Order.liveMatch(range ? { createdAt: range } : {});

    const [overview, ordersByStatus, dailyStats] = await Promise.all([
      Order.getOrderStats(filter),
      // Status breakdown shows every order, cancelled included
      Order.aggregate([
        { $match: filter },
        { $group: { _id: '$status', count: { $sum: 1 }, totalAmount: { $sum: '$totalAmount' } } },
        { $sort: { count: -1 } }
      ]),
      // Per shop-calendar day, cancelled excluded
      Order.aggregate([
        { $match: liveFilter },
        {
          $group: {
            _id: dayGroupId('$createdAt', offset),
            orders: { $sum: 1 },
            revenue: { $sum: '$totalAmount' }
          }
        },
        { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1 } }
      ])
    ]);

    // Calendar days in the range (for a true per-day average, quiet days included)
    let dayCount = dailyStats.length;
    if (range?.$gte) {
      const to = range.$lte ? Math.min(range.$lte.getTime(), Date.now()) : Date.now();
      dayCount = Math.max(1, Math.ceil((to - range.$gte.getTime()) / DAY));
    }

    res.json({
      success: true,
      data: {
        overview: { ...overview, dayCount },
        ordersByStatus,
        dailyStats
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch order analytics',
      error: error.message
    });
  }
};

/**
 * @desc    Live workflow snapshot for the Orders page header
 * @route   GET /api/orders/overview?tz=
 * @access  Private
 */
const getOrdersOverview = async (req, res) => {
  try {
    const offset = resolveOffset(req.query.tz);
    const now = new Date();
    const todayStart = startOfDay(now, offset);
    const todayEnd = endOfDay(now, offset);

    const [statusCounts, todayOrders, todayPayments] = await Promise.all([
      Order.aggregate([
        { $match: Order.liveMatch({ status: { $nin: ['complete', 'cancelled'] } }) },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),
      Order.countDocuments(Order.liveMatch({ createdAt: { $gte: todayStart, $lte: todayEnd } })),
      sumPaymentsReceived(todayStart, todayEnd)
    ]);

    const byStatus = Object.fromEntries(statusCounts.map((s) => [s._id, s.count]));
    const sum = (keys) => keys.reduce((n, k) => n + (byStatus[k] || 0), 0);

    res.json({
      success: true,
      data: {
        // Waiting to start: being collected or received at the shop
        pendingOrders: sum(ORDER_STAGE_GROUPS.pending),
        // Being washed / dried / ironed / dry cleaned / folded
        processingOrders: sum(ORDER_STAGE_GROUPS.processing),
        // Packed or out for delivery, waiting for the customer
        readyOrders: sum(ORDER_STAGE_GROUPS.ready),
        todayOrders,
        todayRevenue: todayPayments.amount,
        todayPayments: todayPayments.count
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch orders overview', error: error.message });
  }
};

// Bulk update orders
const bulkUpdateOrders = async (req, res) => {
  try {
    const { orderIds, action, data } = req.body;

    if (!orderIds || !Array.isArray(orderIds) || orderIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Order IDs are required'
      });
    }

    let result;
    switch (action) {
      case 'updateStatus':
        result = await Order.updateMany(
          { _id: { $in: orderIds } },
          { status: data.status }
        );
        break;
      case 'assignStaff':
        result = await Order.updateMany(
          { _id: { $in: orderIds } },
          { $addToSet: { assignedStaff: data.staffId } }
        );
        break;
      case 'delete':
        result = await Order.updateMany(
          { _id: { $in: orderIds } },
          { isDeleted: true }
        );
        break;
      default:
        return res.status(400).json({
          success: false,
          message: 'Invalid action'
        });
    }

    // Status changes / deletes can change what counts toward customer totals
    if (action === 'updateStatus' || action === 'delete') {
      const customerIds = await Order.distinct('customer', { _id: { $in: orderIds } });
      await Promise.all(customerIds.map((cid) => Customer.refreshOrderStats(cid).catch(() => null)));
    }

    res.json({
      success: true,
      message: `Bulk ${action} completed successfully`,
      data: { modifiedCount: result.modifiedCount }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to bulk update orders',
      error: error.message
    });
  }
};

// Confirm order items after pickup (update actual quantities)
const confirmOrderItems = async (req, res) => {
  try {
    const { id } = req.params;
    const { items } = req.body;

    // Validate required fields
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Items array is required'
      });
    }

    // Get the order
    const order = await Order.findById(id)
      .populate('customer', 'fullName email phoneNumber');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Check if order can be confirmed
    const canConfirm = order.canConfirm();
    if (!canConfirm.allowed) {
      return res.status(400).json({
        success: false,
        message: canConfirm.reason
      });
    }

    // Validate and enrich updated items with service details
    const confirmedItems = [];
    let totalEstimatedTime = 0;

    for (const itemUpdate of items) {
      // Find original item in order
      const originalItem = order.items.find(i => i._id.toString() === itemUpdate.itemId);
      
      if (!originalItem) {
        return res.status(400).json({
          success: false,
          message: `Original item not found: ${itemUpdate.itemId}`
        });
      }

      // Get service details
      const service = await Service.findById(originalItem.service);
      if (!service) {
        return res.status(400).json({
          success: false,
          message: `Service not found: ${originalItem.service}`
        });
      }

      // Use updated quantities or keep original
      const actualQuantity = itemUpdate.actualQuantity !== undefined ? itemUpdate.actualQuantity : originalItem.quantity;
      const actualWeight = itemUpdate.actualWeight !== undefined ? itemUpdate.actualWeight : originalItem.weight;
      const clothingCategory = itemUpdate.clothingCategory || originalItem.clothingCategory || 'normal_clothes';

      // Get category-specific priceType
      const categoryPriceType = getCategoryPriceType(service, clothingCategory);
      
      // Calculate pricing based on service type and clothing category
      let unitPrice = service.basePrice;
      
      if (clothingCategory) {
        let pricesObj = service.clothingPrices;
        if (service.clothingPrices instanceof Map) {
          pricesObj = Object.fromEntries(service.clothingPrices);
        }
        
        const clothingPrice = pricesObj?.[clothingCategory];
        
        if (clothingPrice !== undefined && clothingPrice !== null && clothingPrice > 0) {
          unitPrice = Number(clothingPrice);
        }
      }

      // Validate actual quantities based on category-specific price type
      if (categoryPriceType === 'per_kg' && (!actualWeight || actualWeight <= 0)) {
        return res.status(400).json({
          success: false,
          message: `Weight is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
        });
      } else if (categoryPriceType === 'per_piece' && (!actualQuantity || actualQuantity <= 0)) {
        return res.status(400).json({
          success: false,
          message: `Quantity is required and must be greater than 0 for service: ${service.name} (category: ${clothingCategory})`
        });
      }

      const totalPrice = categoryPriceType === 'per_kg' 
        ? unitPrice * actualWeight
        : unitPrice * actualQuantity;

      confirmedItems.push({
        service: service._id,
        serviceName: service.name,
        quantity: actualQuantity,
        weight: actualWeight,
        clothingCategory: clothingCategory,
        unitPrice,
        totalPrice,
        estimatedTime: service.estimatedTime,
        notes: itemUpdate.notes || originalItem.notes || '',
        excludeFromMinimum: Boolean(service.excludeFromMinimumOrder)
      });

      totalEstimatedTime += service.estimatedTime;
    }

    // Recalculate totals
    const subtotal = confirmedItems.reduce((sum, item) => sum + item.totalPrice, 0);
    const taxAmount = 0;
    
    // Get fresh customer data and re-price the discount the order was placed
    // with (promotion, customer entitlement or explicit "no discount")
    const customer = await Customer.findById(order.customer._id);
    const discountInfo = await repriceExistingDiscount(order, customer, subtotal);
    const discountAmount = discountInfo.amount;

    if (discountAmount > 0) {
      console.log(`[Confirm Items] ${discountInfo.description}: LKR ${discountAmount.toFixed(2)}`);
    }
    
    // Include express service fee and extra charges in total
    const expressServiceFee = order.expressServiceFee || 0;
    const extraChargesTotal = order.extraCharges?.total || 0;
    const pickupCharges = Number(order.pickupCharges) || 0;
    const deliveryCharges = Number(order.deliveryCharges) || 0;
    const baseTotal = round2(subtotal + taxAmount + expressServiceFee + extraChargesTotal + pickupCharges + deliveryCharges - discountAmount);
    const minimumAdjustment = minimumOrderAdjustment(baseTotal, {
      subtotal,
      exemptSubtotal: exemptItemsSubtotal(confirmedItems)
    });
    const totalAmount = round2(baseTotal + minimumAdjustment);
    const balanceAmount = round2(totalAmount - (order.paidAmount || 0));

    const originalTotal = order.totalAmount;
    const difference = totalAmount - originalTotal;

    console.log(`[Confirm Items] Order ${order.orderNumber} totals:`, {
      originalTotal,
      newTotal: totalAmount,
      difference,
      itemCount: confirmedItems.length,
      pickupCharges,
      deliveryCharges,
      expressServiceFee,
      extraChargesTotal
    });

    // Save confirmation history for audit trail
    order.confirmationHistory = {
      estimatedTotal: originalTotal,
      actualTotal: totalAmount,
      difference: difference,
      confirmedAt: new Date(),
      confirmedBy: req.user.id,
      notes: difference !== 0 ? `Total ${difference > 0 ? 'increased' : 'decreased'} by LKR ${Math.abs(difference).toFixed(2)}` : 'No change in total'
    };

    // Update order with confirmed items and recalculated amounts
    order.items = confirmedItems;
    order.subtotal = subtotal;
    order.taxAmount = taxAmount;
    order.discount = discountInfo; // Update discount object
    order.discountAmount = discountAmount;
    order.minimumOrderAdjustment = minimumAdjustment;
    order.totalAmount = totalAmount;
    order.balanceAmount = balanceAmount;
    
    // Mark items as confirmed
    order.itemsConfirmed = true;
    order.confirmedAt = new Date();
    order.confirmedBy = req.user.id;

    // Transition order phase from draft to confirmed
    order.transitionPhase('confirmed', 'Items confirmed after pickup');
    
    // Change status to "received" if still in pickup
    if (order.status === 'pickup') {
      await order.updateStatus('received', req.user.id, 'Items received and confirmed');
    }

    await order.save();

    // Mark first order completed for pickup orders (after confirmation)
    if (!customer.firstOrderCompleted) {
      await customer.markFirstOrderCompleted(order._id);
      console.log(`[Confirm Items] First order marked as completed for customer ${customer.fullName}`);
    }

    // Send Email 2: Order Confirmed (Full details with actual amounts)
    try {
      if (order.customer && order.customer.email && order.customer.email.trim() !== '') {
        await sendOrderConfirmation({
          email: order.customer.email,
          orderNumber: order.orderNumber,
          customerName: order.customer.fullName,
          totalAmount: order.totalAmount,
          orderDetails: {
            items: confirmedItems,
            pickupRequired: order.pickupRequired,
            deliveryRequired: order.deliveryRequired,
            estimatedTime: totalEstimatedTime,
            subtotal: order.subtotal,
            discountAmount: order.discountAmount,
            minimumOrderAdjustment: order.minimumOrderAdjustment,
            taxAmount: order.taxAmount,
            expressServiceFee: order.expressServiceFee,
            extraCharges: order.extraCharges,
            pickupCharges: order.pickupCharges,
            deliveryCharges: order.deliveryCharges,
            deliveryDistance: order.deliveryDistance
          }
        });
        console.log(`✅ Order confirmation email (with actual amounts) sent to ${order.customer.email} for order ${order.orderNumber}`);
      }
    } catch (emailError) {
      console.error('❌ Failed to send order confirmation email:', emailError.message);
    }

    // Reload order with populated data
    const updatedOrder = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber email address')
      .populate('items.service', 'name priceType basePrice clothingPrices clothingPriceTypes estimatedTime statuses')
      .populate('createdBy', 'name')
      .populate('confirmedBy', 'name');

    res.json({
      success: true,
      message: 'Items confirmed and order updated successfully',
      data: { order: updatedOrder }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to confirm items',
      error: error.message
    });
  }
};

// Send bank account details to customer
const sendBankDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const { amount } = req.body;

    // Get order details
    const order = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber email');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Validate amount
    const transferAmount = amount || order.balanceAmount;
    if (!transferAmount || transferAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transfer amount'
      });
    }

    // Get bank account details from environment or configuration
    const bankDetails = {
      bankName: process.env.BANK_NAME,
      accountName: process.env.BANK_ACCOUNT_NAME || process.env.BUSINESS_NAME,
      accountNumber: process.env.BANK_ACCOUNT_NUMBER,
      branch: process.env.BANK_BRANCH,
      swiftCode: process.env.BANK_SWIFT_CODE
    };

    // Send bank details to customer via email
    const result = await sendBankAccountDetails({
      email: order.customerInfo?.email || order.customer?.email,
      orderNumber: order.orderNumber,
      amount: transferAmount,
      bankDetails
    });

    // Always return success even if notifications fail
    // The frontend can still display bank details manually
    if (result.success) {
      res.json({
        success: true,
        message: result.message,
        data: {
          sentVia: result.sentVia,
          details: result.results
        }
      });
    } else {
      // Return 200 with warning instead of 500
      // This allows the payment flow to continue
      res.json({
        success: true,
        warning: true,
        message: 'Bank details could not be sent automatically. Please inform customer manually.',
        originalMessage: result.message,
        data: {
          sentVia: [],
          details: result.results,
          bankDetails: bankDetails // Include bank details so frontend can display them
        }
      });
    }
  } catch (error) {
    console.error('Error sending bank details:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send bank account details',
      error: error.message
    });
  }
};

// Send receipt to customer email
const sendReceiptToCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const { email: customEmail } = req.body;

    // Get order with populated data
    const order = await Order.findById(id)
      .populate('customer', 'fullName phoneNumber email')
      .populate('items.service', 'name basePrice clothingPrices clothingPriceTypes estimatedTime statuses');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    // Use custom email if provided, otherwise use customer's email
    const recipientEmail = customEmail || order.customer?.email;

    if (!recipientEmail || recipientEmail.trim() === '') {
      return res.status(400).json({
        success: false,
        message: 'Email address is required'
      });
    }

    // Send receipt
    const { sendReceipt } = require('../services/notificationService');
    const result = await sendReceipt({
      email: recipientEmail,
      orderNumber: order.orderNumber,
      customerName: order.customer?.fullName || 'Customer',
      order: order
    });

    if (result.success) {
      res.json({
        success: true,
        message: `Receipt sent successfully to ${recipientEmail}`,
        data: { sentTo: recipientEmail }
      });
    } else {
      res.status(500).json({
        success: false,
        message: result.message || 'Failed to send receipt'
      });
    }
  } catch (error) {
    console.error('Error sending receipt:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send receipt',
      error: error.message
    });
  }
};

// Record that a receipt was printed (called by the POS after a successful print).
// Uses an atomic $inc so it never runs the order's pricing/save hooks.
const logReceiptPrint = async (req, res) => {
  try {
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, isDeleted: { $ne: true } },
      {
        $inc: { printCount: 1 },
        $set: { lastPrintedAt: new Date(), lastPrintedBy: req.user?._id }
      },
      { new: true, projection: { printCount: 1, lastPrintedAt: 1 } }
    );

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    res.json({
      success: true,
      data: { printCount: order.printCount, lastPrintedAt: order.lastPrintedAt }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to record receipt print',
      error: error.message
    });
  }
};

module.exports = {
  logReceiptPrint,
  getPricingConfig,
  getDeliverySchedule,
  createOrder,
  getOrders,
  getOrder,
  updateOrder,
  updateOrderStatus,
  addPayment,
  deleteOrder,
  getOrderAnalytics,
  getOrdersOverview,
  bulkUpdateOrders,
  sendBankDetails,
  confirmOrderItems,
  sendReceiptToCustomer
};