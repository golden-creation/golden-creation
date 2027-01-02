import { describeOrderShippingMetadata } from "./order-shipping-columns.js";

export function presentStoredOrderShipping(order = {}) {
  const described = describeOrderShippingMetadata(order);
  const presented = presentOrderShipping(order, []);
  const { quote_snapshot: _quoteSnapshot, quoteSnapshot: _quoteSnapshotCamel, ...publicOrder } = order;
  return {
    ...publicOrder,
    ...described.fields,
    shippingPresentation: {
      ...presented,
      snapshotUsed: described.snapshotUsed === true,
      rewritesHistoricalOrder: false,
    },
  };
}

export function summarizeStoredOrderShipping(orders = []) {
  let customerShippingCollected = 0;
  let estimatedCourierCharge = 0;
  let gcContribution = 0;
  let recordedOrders = 0;
  let unavailableOrders = 0;
  for (const order of Array.isArray(orders) ? orders : []) {
    const presented = presentOrderShipping(order, []);
    if (presented.customerShippingCollected != null) {
      customerShippingCollected += Number(presented.customerShippingCollected) || 0;
    }
    if (presented.unavailable) {
      unavailableOrders += 1;
      continue;
    }
    recordedOrders += 1;
    estimatedCourierCharge += Number(presented.estimatedCourierCharge) || 0;
    gcContribution += Number(presented.gcContribution) || 0;
  }
  return {
    customerShippingCollected: Number(customerShippingCollected.toFixed(2)),
    estimatedCourierCharge: Number(estimatedCourierCharge.toFixed(2)),
    gcContribution: Number(gcContribution.toFixed(2)),
    recordedOrders,
    unavailableOrders,
    doubleCountedShipping: false,
    rewritesHistoricalOrder: false,
  };
}

export function presentOrderShipping(order = {}, expenses = []) {
  const described = describeOrderShippingMetadata(order);
  const estimatedValue = described.fields.estimated_courier_charge;
  const missing = estimatedValue == null;
  const seen = new Set();
  const matched = [];
  for (const expense of expenses) {
    if ((expense.orderNumber || "") !== (order.order_number || "")) continue;
    const identity = expense.shipmentId || expense.awb || expense.parcelReference || expense.id;
    if (!identity || seen.has(String(identity))) continue;
    seen.add(String(identity));
    matched.push(expense);
  }
  const actual = matched.reduce((sum, expense) => sum + Number(expense.actual || 0), 0);
  const estimated = missing ? null : Number(estimatedValue);
  const collected = order.shipping_fee == null ? null : Number(order.shipping_fee);
  const contribution = described.fields.shipping_contribution == null
    ? null
    : Number(described.fields.shipping_contribution);
  const net = estimated == null || collected == null || !matched.length ? null : actual - collected;
  return {
    state: order.state || null,
    pin: order.zip_code || null,
    mode: described.fields.shipping_mode || order.shipping_mode || null,
    estimatedCourierCharge: estimated,
    gcContribution: contribution,
    customerShippingCollected: collected,
    doubleCountedShipping: false,
    couponDiscount: order.shipping_coupon_discount == null ? null : Number(order.shipping_coupon_discount),
    customerShipping: collected,
    threshold: order.shipping_threshold == null ? null : Number(order.shipping_threshold),
    cap: order.shipping_cap == null ? null : Number(order.shipping_cap),
    actualCourierExpense: matched.length ? actual : null,
    estimateDifference: estimated == null || !matched.length ? null : actual - estimated,
    netBorne: net == null ? null : Math.max(0, net),
    shippingSurplus: net != null && net < 0 ? Math.abs(net) : net == null ? null : 0,
    unavailable: missing,
    collectsMore: false,
  };
}
