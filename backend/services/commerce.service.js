import db from "../config/db.js";
import { allocateCustomerOrderNumber } from "./order-number.service.js";
import { categoryGstTotal, composeCheckoutTotal } from "./checkout-totals.js";
import { validateDiscountCart } from "./discount.service.js";
import {
  PORTER_DELIVERY_LABEL,
  PORTER_PICKUP,
  allocateDiscountedLines,
  assertCapturedQuote,
  buildPaymentPlan,
  checkoutShippingDecision,
  rupeesToPaise,
} from "./payment-policy.js";
import { eligiblePinSet, pinIsEligible } from "./ncr-pins.js";
import {
  attachCheckoutShippingVerification,
  checkoutShippingIntegrationEnabled,
  checkoutShippingPilotRuntimeEnabled,
  SHIPPING_CALCULATION_ERROR,
  SHIPPING_VERIFICATION_MESSAGE,
} from "./delhivery-shipping-policy.js";
import { checkoutShippingLiveForCart } from "./delhivery-checkout-shipping-pilot-scope.js";
import {
  buildPersistedCheckoutSnapshot,
  discardClientShippingClaims,
  serverCheckoutSnapshotForOrder,
  resolveCheckoutCommercialShipping,
  resolveCheckoutQuoteTransport,
  resolveCheckoutDeliveryDecision,
  serverCheckoutSurfaceMode,
} from "./delhivery-checkout-quote.js";
import {
  buildCheckoutParcelFromCatalog,
  PACKAGING_TRUST_CUSTOMER,
  PACKAGING_TRUST_STAFF,
  PENDING_MEASUREMENT,
} from "./checkout-parcel.js";
import { resolveServerPackagingAssignment } from "./packaging-eligibility.js";
import { readPackagingAllowanceSettings } from "./checkout-packaging-allowance.js";
import { createMysqlPackagingRepository } from "./packaging-master-repository.js";
import { assertCheckoutCustomerContact } from "./checkout-contact.js";
import {
  assertCheckoutWeightLimit,
  checkoutWeightLimitPublic,
  evaluateCheckoutCartWeight,
} from "./checkout-weight-limit.js";
import {
  ordersHaveShipmentUpdatePermissionColumns,
  readCheckoutShipmentUpdatePermission,
} from "./shipment-update-permission.js";
import {
  ordersHaveShippingSnapshotColumns,
  shippingColumnsFromSnapshot,
} from "./order-shipping-columns.js";

export function dbQuery(sql, values = [], connection = db) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export function getConnection() {
  return new Promise((resolve, reject) => {
    db.getConnection((error, connection) => {
      if (error) reject(error);
      else resolve(connection);
    });
  });
}

export function connectionQuery(connection, sql, values = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export function beginTransaction(connection) {
  return new Promise((resolve, reject) => {
    connection.beginTransaction((error) => (error ? reject(error) : resolve()));
  });
}

export function commit(connection) {
  return new Promise((resolve, reject) => {
    connection.commit((error) => (error ? reject(error) : resolve()));
  });
}

export function rollback(connection) {
  return new Promise((resolve) => connection.rollback(resolve));
}

function cleanString(value) {
  return String(value || "").trim();
}

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function parseJson(value, fallback = []) {
  if (!value) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function loadProduct(productId, variantId, connection = db, includeMeasurements = false) {
  const measurementColumns = includeMeasurements
    ? `p.weight AS product_weight,
        p.weight_unit AS product_weight_unit,
        p.dimensions AS product_dimensions,
        pv.weight AS variant_weight,
        pv.weight_unit AS variant_weight_unit,
        pv.dimensions AS variant_dimensions,`
    : "";
  const rows = await dbQuery(
    `
      SELECT
        p.id,
        p.sku,
        p.name,
        p.price,
        p.gst_inclusive,
        p.stock_quantity,
        p.category_id,
        p.status,
        p.deleted_at,
        ${measurementColumns}
        b.name AS brand_name,
        c.name AS category_name,
        pv.id AS variant_id,
        pv.sku AS variant_sku,
        pv.price AS variant_price,
        pv.stock AS variant_stock,
        pv.status AS variant_status,
        pv.visibility AS variant_visibility
      FROM products p
      LEFT JOIN brands b ON b.id = p.brand_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN product_variants pv
        ON pv.product_id = p.id AND pv.id = ?
      WHERE p.id = ?
      LIMIT 1
    `,
    [variantId || 0, productId],
    connection
  );
  const product = rows[0];

  if (!product || product.deleted_at || product.status !== "Active") {
    throw new Error("A product in your cart is no longer available");
  }
  if (variantId && !product.variant_id) {
    throw new Error(`${product.name} variant is no longer available`);
  }
  if (
    variantId &&
    (product.variant_status !== "Active" || product.variant_visibility === "Hidden")
  ) {
    throw new Error(`${product.name} variant is unavailable`);
  }

  return product;
}

async function loadProductCollections(productIds, connection = db) {
  const ids = [...new Set(productIds.map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await dbQuery(
    `SELECT product_id, collection_id
       FROM collection_products
      WHERE product_id IN (${ids.map(() => "?").join(",")})`,
    ids,
    connection
  );
  return rows.reduce((map, row) => {
    const current = map.get(Number(row.product_id)) || [];
    current.push(Number(row.collection_id));
    map.set(Number(row.product_id), current);
    return map;
  }, new Map());
}

export function checkoutQuantity(value, label = "quantity") {
  const text = String(value ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(text)) {
    const error = new Error(`The ${label} must be a whole number of at least 1. Fractional quantities are not accepted.`);
    error.statusCode = 400;
    throw error;
  }
  const quantity = Number(text);
  if (!Number.isInteger(quantity) || quantity < 1 || !Number.isSafeInteger(quantity)) {
    const error = new Error(`The ${label} must be a whole number of at least 1. Fractional quantities are not accepted.`);
    error.statusCode = 400;
    throw error;
  }
  return quantity;
}

async function normalizeProductLine(item, connection = db) {
  const quantity = checkoutQuantity(item.quantity, "product quantity");
  const productId = Number(item.productId || item.product_id || item.id) || 0;
  const variantId = Number(item.variantId || item.variant_id) || null;
  if (!productId) throw new Error("A cart product is missing its product ID");

  const product = await loadProduct(productId, variantId, connection, true);
  const price = toMoney(variantId ? product.variant_price : product.price);
  const stock = Number(variantId ? product.variant_stock : product.stock_quantity);
  if (stock < quantity) {
    throw new Error(`${product.name} has only ${Math.max(0, stock)} unit(s) available`);
  }

  const useVariantMeasurement = Boolean(variantId && product.variant_id);
  return {
    productId,
    sku: product.sku || "",
    variantId,
    variantSku: product.variant_sku || cleanString(item.variantSku || item.variant_sku),
    variantTitle: checkoutVariantTitle(item.variantTitle || item.variant_title),
    variantOptions: parseJson(item.variantOptions || item.variant_options, []),
    productName: checkoutItemName(product.name, "product"),
    itemType: "Product",
    bundleName: null,
    bundleItems: [],
    categoryId: Number(product.category_id) || null,
    categoryName: product.category_name || "",
    brand: product.brand_name || "",
    quantity,
    price,
    lineTotal: toMoney(price * quantity),
    gstInclusive: Boolean(Number(product.gst_inclusive ?? 1)),
    weight: useVariantMeasurement ? null : product.product_weight,
    weightUnit: useVariantMeasurement ? null : product.product_weight_unit,
    dimensions: useVariantMeasurement
      ? null
      : parseJson(product.product_dimensions, product.product_dimensions || null),
    variantWeight: useVariantMeasurement ? product.variant_weight : null,
    variantWeightUnit: useVariantMeasurement ? product.variant_weight_unit : null,
    variantDimensions: useVariantMeasurement
      ? parseJson(product.variant_dimensions, product.variant_dimensions || null)
      : null,
    taxComponents: [{
      categoryId: Number(product.category_id) || null,
      amount: toMoney(price * quantity),
      gstInclusive: Boolean(Number(product.gst_inclusive ?? 1)),
    }],
    stockLines: [{ productId, variantId, quantity }],
  };
}

async function normalizeBundleLine(item, connection = db) {
  const quantity = checkoutQuantity(item.quantity, "bundle quantity");
  const bundleType = cleanString(item.bundleType || item.bundle_type).toLowerCase();
  const requestedBundleId = Number(item.bundleId || item.bundle_id) || 0;
  let name = cleanString(item.bundleName || item.name) || "Golden Creation Bundle";
  let price = 0;
  let bundleItems = [];

  if (bundleType !== "custom" && requestedBundleId) {
    const bundles = await dbQuery(
      `SELECT id, name, price
         FROM bundle_products
        WHERE id = ? AND status = 'Active' AND deleted_at IS NULL
        LIMIT 1`,
      [requestedBundleId],
      connection
    );
    if (!bundles.length) throw new Error("A bundle in your cart is unavailable");
    const rows = await dbQuery(
      `SELECT bpi.product_id, bpi.variant_id, bpi.quantity, p.name
         FROM bundle_product_items bpi
         JOIN products p ON p.id = bpi.product_id
        WHERE bpi.bundle_id = ?
          AND p.status = 'Active'
          AND p.deleted_at IS NULL
        ORDER BY bpi.sort_order, bpi.id`,
      [requestedBundleId],
      connection
    );
    name = bundles[0].name;
    price = toMoney(bundles[0].price);
    bundleItems = rows;
  } else {
    bundleItems = Array.isArray(item.bundleItems) ? item.bundleItems : [];
  }

  if (!bundleItems.length) throw new Error(`${name} has no products`);

  const stockLines = [];
  const resolvedItems = [];
  let customPrice = 0;
  for (const bundleItem of bundleItems) {
    const unitQuantity = checkoutQuantity(bundleItem.quantity, "bundle item quantity");
    const product = await loadProduct(
      Number(bundleItem.productId || bundleItem.product_id),
      Number(bundleItem.variantId || bundleItem.variant_id) || null,
      connection,
      true
    );
    const unitPrice = toMoney(product.variant_id ? product.variant_price : product.price);
    const requiredQuantity = unitQuantity * quantity;
    const stock = Number(product.variant_id ? product.variant_stock : product.stock_quantity);
    if (stock < requiredQuantity) {
      throw new Error(`${product.name} has only ${Math.max(0, stock)} unit(s) available`);
    }
    customPrice += unitPrice * unitQuantity;
    stockLines.push({
      productId: Number(product.id),
      variantId: Number(product.variant_id) || null,
      quantity: requiredQuantity,
    });
    const useVariantMeasurement = Boolean(product.variant_id);
    resolvedItems.push({
      productId: Number(product.id),
      variantId: Number(product.variant_id) || null,
      name: product.name,
      quantity: unitQuantity,
      price: unitPrice,
      categoryId: Number(product.category_id) || null,
      gstInclusive: Boolean(Number(product.gst_inclusive ?? 1)),
      weight: useVariantMeasurement ? null : product.product_weight,
      weightUnit: useVariantMeasurement ? null : product.product_weight_unit,
      dimensions: useVariantMeasurement
        ? null
        : parseJson(product.product_dimensions, product.product_dimensions || null),
      variantWeight: useVariantMeasurement ? product.variant_weight : null,
      variantWeightUnit: useVariantMeasurement ? product.variant_weight_unit : null,
      variantDimensions: useVariantMeasurement
        ? parseJson(product.variant_dimensions, product.variant_dimensions || null)
        : null,
    });
  }

  if (bundleType === "custom" || !requestedBundleId) price = toMoney(customPrice);
  name = checkoutItemName(name, "bundle");
  const categoryId = resolvedItems[0]?.categoryId || null;
  const componentBase = resolvedItems.reduce(
    (sum, resolvedItem) => sum + resolvedItem.price * resolvedItem.quantity * quantity,
    0
  );
  const componentScale = componentBase > 0 ? (price * quantity) / componentBase : 1;
  return {
    productId: null,
    variantId: null,
    variantSku: "",
    variantTitle: "",
    variantOptions: [],
    productName: name,
    itemType: "Bundle",
    bundleName: name,
    bundleItems: resolvedItems,
    categoryId,
    categoryName: "Bundle",
    brand: "",
    quantity,
    price,
    lineTotal: toMoney(price * quantity),
    gstInclusive: resolvedItems.every((resolvedItem) => resolvedItem.gstInclusive),
    taxComponents: resolvedItems.map((resolvedItem) => ({
      categoryId: resolvedItem.categoryId,
      amount: toMoney(resolvedItem.price * resolvedItem.quantity * quantity * componentScale),
      gstInclusive: resolvedItem.gstInclusive,
    })),
    stockLines,
  };
}

export async function normalizeCartItems(items, connection = db) {
  if (!Array.isArray(items) || !items.length) {
    throw new Error("Order must contain at least one item");
  }
  const normalized = [];
  for (const item of items) {
    const isBundle =
      Boolean(item.isBundle) ||
      cleanString(item.itemType || item.item_type).toLowerCase() === "bundle";
    normalized.push(
      isBundle
        ? await normalizeBundleLine(item, connection)
        : await normalizeProductLine(item, connection)
    );
  }
  const collectionMap = await loadProductCollections(
    normalized.flatMap((item) => item.stockLines.map((line) => line.productId)),
    connection
  );
  normalized.forEach((item) => {
    item.collectionIds = [
      ...new Set(
        item.stockLines.flatMap((line) => collectionMap.get(line.productId) || [])
      ),
    ];
  });
  return normalized;
}

async function categoryAncestorMap(categoryIds, connection = db) {
  const pending = [...new Set(categoryIds.map(Number).filter(Boolean))];
  const map = new Map(pending.map((id) => [id, new Set([id])]));
  let frontier = [...pending];
  let guard = 0;

  while (frontier.length && guard < 50) {
    const rows = await dbQuery(
      `SELECT id, parent_id FROM categories WHERE id IN (${frontier.map(() => "?").join(",")})`,
      frontier,
      connection
    );
    const next = [];
    rows.forEach((row) => {
      if (!row.parent_id) return;
      for (const original of pending) {
        if (map.get(original)?.has(Number(row.id))) {
          map.get(original).add(Number(row.parent_id));
        }
      }
      next.push(Number(row.parent_id));
    });
    frontier = [...new Set(next)];
    guard += 1;
  }
  return map;
}

export function locationMatches(location, address) {
  const type = cleanString(location.location_type).toLowerCase();
  const value = cleanString(location.location_value).toLowerCase();
  if (type === "all india") return true;
  if (type === "state") return value === cleanString(address.state).toLowerCase();
  if (type === "pincode") {
    return value.replace(/\s+/g, "") === cleanString(address.zipCode || address.zip_code).replace(/\s+/g, "").toLowerCase();
  }
  return false;
}

export function selectShippingRuleCandidate({
  rules,
  targetMap,
  locationMap,
  categoryMap,
  items,
  address,
}) {
  const candidates = [];
  for (const rule of rules) {
    const ruleLocations = locationMap.get(Number(rule.id)) || [
      { location_type: "All India", location_value: "" },
    ];
    if (!ruleLocations.some((location) => locationMatches(location, address))) continue;

    const ruleTargets = targetMap.get(Number(rule.id)) || [];
    let specificity = 0;
    let matched = ruleTargets.length === 0;
    for (const target of ruleTargets) {
      const targetId = Number(target.target_id);
      let targetMatched = false;
      if (target.target_type === "Product") {
        targetMatched = items.some((item) =>
          item.stockLines.some((line) => line.productId === targetId)
        );
        if (targetMatched) specificity = Math.max(specificity, 3);
      } else if (target.target_type === "Collection") {
        targetMatched = items.some((item) => item.collectionIds.includes(targetId));
        if (targetMatched) specificity = Math.max(specificity, 2);
      } else if (target.target_type === "Category") {
        targetMatched = items.some((item) => {
          const ids = [
            item.categoryId,
            ...item.bundleItems.map((bundleItem) => bundleItem.categoryId),
          ].filter(Boolean);
          return ids.some((id) => categoryMap.get(Number(id))?.has(targetId));
        });
        if (targetMatched) specificity = Math.max(specificity, 1);
      }
      matched = matched || targetMatched;
      if (specificity === 3) break;
    }
    if (matched) candidates.push({ ...rule, specificity });
  }

  candidates.sort(
    (a, b) =>
      Number(b.priority || 0) - Number(a.priority || 0) ||
      Number(b.specificity || 0) - Number(a.specificity || 0) ||
      Number(b.min_order_value || 0) - Number(a.min_order_value || 0) ||
      Number(a.id) - Number(b.id)
  );
  return candidates[0] || null;
}

export async function resolveShippingRule(items, subtotal, address = {}, connection = db) {
  const rules = await dbQuery(
    `SELECT id, name, region, min_order_value, charge, delivery_days, eta, status, priority
       FROM shipping_rules
      WHERE status = 'Active' AND min_order_value <= ?`,
    [subtotal],
    connection
  );
  if (!rules.length) return null;

  const ruleIds = rules.map((rule) => Number(rule.id));
  const [targets, locations] = await Promise.all([
    dbQuery(
      `SELECT rule_id, target_type, target_id
         FROM shipping_rule_targets
        WHERE rule_id IN (${ruleIds.map(() => "?").join(",")})`,
      ruleIds,
      connection
    ),
    dbQuery(
      `SELECT rule_id, location_type, location_value
         FROM shipping_rule_locations
        WHERE rule_id IN (${ruleIds.map(() => "?").join(",")})`,
      ruleIds,
      connection
    ),
  ]);
  const targetMap = targets.reduce((map, row) => {
    const list = map.get(Number(row.rule_id)) || [];
    list.push(row);
    map.set(Number(row.rule_id), list);
    return map;
  }, new Map());
  const locationMap = locations.reduce((map, row) => {
    const list = map.get(Number(row.rule_id)) || [];
    list.push(row);
    map.set(Number(row.rule_id), list);
    return map;
  }, new Map());
  const categoryMap = await categoryAncestorMap(
    items.flatMap((item) => [
      item.categoryId,
      ...item.bundleItems.map((bundleItem) => bundleItem.categoryId),
    ]),
    connection
  );

  const selected = selectShippingRuleCandidate({
    rules,
    targetMap,
    locationMap,
    categoryMap,
    items,
    address,
  });
  return selected
    ? {
        id: Number(selected.id),
        name: selected.name,
        charge: toMoney(selected.charge),
        deliveryDays: Number(selected.delivery_days || 0),
        eta: selected.eta,
      }
    : null;
}

async function resolveTax(items, discountedSubtotal, subtotal, connection = db) {
  const components = items.flatMap((item) => item.taxComponents || []);
  const categoryIds = [...new Set(components.map((item) => item.categoryId).filter(Boolean))];
  if (!categoryIds.length || subtotal <= 0) {
    items.forEach((item) => {
      item.gstRate = 0;
      item.gstAmount = 0;
    });
    return 0;
  }
  const rows = await dbQuery(
    `SELECT category_id, MAX(tax_rate) AS tax_rate
       FROM category_tax_rules
      WHERE status = 'Active'
        AND category_id IN (${categoryIds.map(() => "?").join(",")})
      GROUP BY category_id`,
    categoryIds,
    connection
  );
  const rates = new Map(rows.map((row) => [Number(row.category_id), Number(row.tax_rate || 0)]));
  const taxed = categoryGstTotal(items, rates, discountedSubtotal, subtotal);
  taxed.items.forEach((item, index) => {
    items[index].gstRate = item.gstRate;
    items[index].gstAmount = item.gstAmount;
  });
  return taxed.total;
}

async function resolvePaymentOptions(items, connection = db, context = {}) {
  const settingsRows = await dbQuery("SELECT * FROM payment_settings WHERE id = 1", [], connection);
  const settings = settingsRows[0] || {};
  const configured =
    Boolean(cleanString(process.env.RAZORPAY_KEY_ID)) &&
    Boolean(cleanString(process.env.RAZORPAY_KEY_SECRET)) &&
    Boolean(cleanString(process.env.RAZORPAY_WEBHOOK_SECRET));
  const lines = allocateDiscountedLines(items, context.productDiscountAmount || 0);
  const distance = { verified: false, meters: null, kilometers: null, inactive: true, reason: "" };
  const plan = buildPaymentPlan({
    lines,
    shippingFee: context.shippingFee || 0,
    taxAmount: context.taxAmount || 0,
    settings,
    distance,
    pin: context.pin || "",
    razorpayConfigured: configured,
    deliveryMethod: context.deliveryMethod,
    quoteTotal: context.quoteTotal,
  });
  return {
    ...plan,
    razorpayConfigured: configured,
    keyId: configured ? process.env.RAZORPAY_KEY_ID : "",
  };
}

export async function buildCheckoutQuote(payload, connection = db, options = {}) {
  if (!connection) connection = db;
  options = options || {};
  payload = discardClientShippingClaims(payload || {});
  const contactCustomer = payload.customer || payload;
  assertCheckoutCustomerContact(contactCustomer);
  const env = options.env || process.env;
  // Live commercial checkout shipping requires activation + execution + env flag + clear kill-switch.
  // Focused tests may opt in via options.checkoutShippingLive without opening durable source gates.
  // After source gates open, live quotes stay restricted to product 4260 / SKU 17804.
  const items = await normalizeCartItems(payload.items, connection);
  const packagingRepository =
    options.packagingRepository ||
    createMysqlPackagingRepository({
      query: (sql, values = []) => dbQuery(sql, values, connection),
    });
  const [paymentSettings] = await dbQuery("SELECT * FROM payment_settings WHERE id = 1", [], connection);
  const packagingAllowance = readPackagingAllowanceSettings(paymentSettings);
  const weightLimit = await evaluateCheckoutCartWeight({
    items,
    repository: packagingRepository,
    env,
    divisor: options.volumetricDivisor,
    packagingAllowance,
  });
  const delhiveryCheckoutOn = checkoutShippingLiveForCart({
    env,
    items,
    checkoutShippingLive: options.checkoutShippingLive === true,
    integrationEnabled: checkoutShippingIntegrationEnabled(env),
    restrictedPilotEnabled: checkoutShippingPilotRuntimeEnabled(env),
    customerId: options.customerId,
    approvedCustomerId: options.approvedCustomerId,
  });
  const subtotal = toMoney(items.reduce((sum, item) => sum + item.lineTotal, 0));
  const customer = payload.customer || payload;
  const deliveryMethod = cleanString(payload.deliveryMethod || customer.deliveryMethod) === "Porter" ? "Porter" : "Standard";
  const pin = customer.zipCode || customer.zip_code || payload.zipCode || "";
  let shippingRule = await resolveShippingRule(items, subtotal, customer, connection);
  const street = customer.streetAddress || customer.address || "";
  const address = [street, customer.city, customer.state, pin].filter(Boolean).join(", ");
  const pinEligible = pinIsEligible(pin, eligiblePinSet(paymentSettings?.eligible_pins));
  const distance = { verified: false, meters: null, kilometers: null, inactive: true, reason: "" };
  if (deliveryMethod === "Porter") {
    const porterAllowed = Boolean(Number(paymentSettings?.porter_enabled)) && pinEligible;
    if (!porterAllowed) {
      const error = new Error("Local Porter delivery is available only for an approved Delhi-NCR PIN code");
      error.statusCode = 422;
      throw error;
    }
    shippingRule = {
      id: shippingRule?.id || null,
      name: PORTER_DELIVERY_LABEL,
      charge: 0,
      deliveryMethod: "Porter",
      pickup: PORTER_PICKUP,
    };
  } else if (!shippingRule) {
    const error = new Error("Delivery is not available for this address");
    error.statusCode = 422;
    throw error;
  }

  let discountAmount = 0;
  let productDiscountAmount = 0;
  let discountCode = cleanString(payload.discountCode || payload.couponCode);
  let appliedDiscounts = [];
  const legacyShipping = checkoutShippingDecision({
    deliveryMethod,
    subtotal,
    merchandiseAfterDiscount: subtotal,
    delhiveryCheckoutEnabled: delhiveryCheckoutOn,
  });
  const policyShippingBeforeDiscount = legacyShipping.before;
  let shippingFee = policyShippingBeforeDiscount;
  const discountQuery = (sql, values = []) => dbQuery(sql, values, connection);
  const discountResult = await validateDiscountCart({
    code: discountCode,
    items,
    subtotal,
    shippingFee,
    taxAmount: 0,
    customer: payload.customer || {},
    paymentMethod: payload.paymentMethod || payload.customer?.paymentMethod,
    state: payload.customer?.state || payload.state,
  }, discountQuery);
  if (!discountResult.valid && discountCode) {
    const error = new Error(discountResult.message || "Coupon code is invalid");
    error.statusCode = 400;
    throw error;
  }
  if (discountResult.valid) {
    discountAmount = toMoney(discountResult.totals?.discountAmount);
    productDiscountAmount = toMoney(
      discountResult.totals?.productDiscountAmount ?? discountAmount
    );
    appliedDiscounts = discountResult.appliedDiscounts || [];
    discountCode = appliedDiscounts[0]?.code || discountCode || "";
  }
  const merchandiseAfterDiscount = toMoney(Math.max(0, subtotal - productDiscountAmount));
  const shippingDecision = checkoutShippingDecision({
    deliveryMethod,
    subtotal,
    merchandiseAfterDiscount,
    delhiveryCheckoutEnabled: delhiveryCheckoutOn,
  });
  const policyShipping = shippingDecision.fee;
  // Merchandise discounts stay authoritative. Shipping coupons cannot bypass the contribution cap.
  shippingFee = toMoney(Math.max(0, policyShipping));
  const couponFreeShipping = false;
  const shippingSettings = {
    enabled: paymentSettings?.shipping_contribution_enabled == null
      ? true
      : Boolean(Number(paymentSettings.shipping_contribution_enabled)),
    minimumOrderValue: paymentSettings?.shipping_contribution_minimum ?? "1000.00",
    maximumContribution: paymentSettings?.shipping_contribution_maximum ?? "99.00",
    surfaceEnabled: paymentSettings?.shipping_surface_enabled == null
      ? true
      : Boolean(Number(paymentSettings.shipping_surface_enabled)),
    expressEnabled: paymentSettings?.shipping_express_enabled == null
      ? true
      : Boolean(Number(paymentSettings.shipping_express_enabled)),
  };

  let commercialShipping = null;
  let checkoutParcel = null;
  if (delhiveryCheckoutOn && deliveryMethod !== "Porter") {
    const shippingMode = serverCheckoutSurfaceMode();
    // Customer path: server automatically selects suitable packaging from stored
    // product dimensions, weight and quantity. Never trust client packagingId,
    // packaging objects, dims, weight, status, measurementVersion, or chargeable weight.
    // JSON Packaging Master is not an authoritative checkout fallback.
    const packagingTrustMode =
      options.packagingTrustMode === PACKAGING_TRUST_STAFF ? PACKAGING_TRUST_STAFF : PACKAGING_TRUST_CUSTOMER;

    if (packagingTrustMode === PACKAGING_TRUST_STAFF && options.trustedPackaging) {
      checkoutParcel = buildCheckoutParcelFromCatalog({
        items,
        trustMode: PACKAGING_TRUST_STAFF,
        trustedPackaging: options.trustedPackaging,
        mode: shippingMode,
        env,
        divisor: options.volumetricDivisor,
        packagingAllowance,
      });
    } else {
      const assignment = await resolveServerPackagingAssignment({
        items,
        repository: packagingRepository,
        customerPackagingId: payload.packagingId,
      });
      if (!assignment.ok) {
        checkoutParcel = {
          ok: false,
          status: PENDING_MEASUREMENT,
          reason: assignment.reason || PENDING_MEASUREMENT,
          errors: assignment.errors || [],
          shippingStatus: PENDING_MEASUREMENT,
          packagingId: assignment.packagingId,
          measurementVersion: assignment.measurementVersion,
          parcel: null,
          chargeableWeightGrams: null,
        };
      } else {
        checkoutParcel = buildCheckoutParcelFromCatalog({
          items,
          packagingId: assignment.packagingId,
          packagingCatalog: [assignment.packaging],
          trustMode: PACKAGING_TRUST_CUSTOMER,
          mode: shippingMode,
          env,
          divisor: options.volumetricDivisor,
          packagingAllowance,
        });
      }
    }

    if (!checkoutParcel.ok) {
      commercialShipping = {
        ok: false,
        shippingQuoteRequired: true,
        shippingVerified: false,
        shippingServiceable: true,
        shippingStatus: PENDING_MEASUREMENT,
        shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
        reason: checkoutParcel.reason || "pending_measurement",
        courierCharge: null,
        gcContribution: null,
        customerShipping: null,
        shippingFee: 0,
        booksShipment: false,
        measurementErrors: checkoutParcel.errors || [],
      };
    } else {
      const transport = resolveCheckoutQuoteTransport(options);
      commercialShipping = await resolveCheckoutCommercialShipping(
        {
          mode: shippingMode,
          destinationPin: pin,
          merchandiseAfterDiscount,
          discountAmount,
          couponFreeShipping,
          shippingSettings,
          paymentMode: payload.paymentMethod || payload.paymentMode || "prepaid",
          cartItems: items,
          items,
          weightItems: checkoutParcel.weightItems,
          parcel: checkoutParcel.parcel,
          chargeableWeightGrams: checkoutParcel.chargeableWeightGrams,
          actualWeightGrams: checkoutParcel.actualWeightGrams,
          volumetricWeightGrams: checkoutParcel.volumetricWeightGrams,
          packagingId: checkoutParcel.packagingId,
          measurementVersion: checkoutParcel.measurementVersion,
        },
        {
          quoteProvider: transport.quoteProvider,
          fetchImpl: transport.fetchImpl,
          env,
          now: options.now,
          ttlMs: options.quoteTtlMs,
        }
      );
      if (commercialShipping.ok) {
        shippingFee = toMoney(commercialShipping.shippingFee);
      }
    }
  }

  let priced = composeCheckoutTotal({
    subtotal,
    productDiscountAmount,
    shippingFee: deliveryMethod === "Porter" ? 0 : shippingFee,
    shippingDiscountAmount: 0,
    taxAmount: await resolveTax(items, toMoney(Math.max(0, subtotal - productDiscountAmount)), subtotal, connection),
  });
  const discountedSubtotal = priced.discountedSubtotal;
  shippingFee = priced.shippingFee;
  const taxAmount = priced.taxAmount;
  const paymentOptions = await resolvePaymentOptions(items, connection, {
    pin,
    street,
    address,
    city: customer.city,
    state: customer.state,
    deliveryMethod,
    productDiscountAmount,
    shippingFee,
    taxAmount,
    distance,
  });
  const allocatedTotal = paymentOptions.fullOnline.amountOnline;
  if (rupeesToPaise(allocatedTotal) !== rupeesToPaise(priced.totalAmount)) {
    priced = { ...priced, totalAmount: allocatedTotal };
  }

  const quote = {
    items,
    subtotal,
    discountAmount,
    productDiscountAmount,
    discountCode,
    discountId: appliedDiscounts[0]?.id || null,
    appliedDiscounts,
    discountedSubtotal,
    shippingFee,
    courierCharge: commercialShipping?.ok ? commercialShipping.courierCharge : null,
    gcContribution: commercialShipping?.ok ? commercialShipping.gcContribution : null,
    customerShipping: commercialShipping?.ok ? commercialShipping.customerShipping : null,
    providerTotal: commercialShipping?.ok ? commercialShipping.providerTotal : null,
    chargeableWeightGrams: weightLimit.chargeableWeightGrams ?? commercialShipping?.chargeableWeightGrams ?? checkoutParcel?.chargeableWeightGrams ?? null,
    actualWeightGrams: weightLimit.actualWeightGrams ?? commercialShipping?.actualWeightGrams ?? checkoutParcel?.actualWeightGrams ?? null,
    volumetricWeightGrams: weightLimit.volumetricWeightGrams ?? commercialShipping?.volumetricWeightGrams ?? checkoutParcel?.volumetricWeightGrams ?? null,
    weightLimit: checkoutWeightLimitPublic(weightLimit),
    packagingWeight: commercialShipping?.packagingWeight ?? checkoutParcel?.parcel?.packagingWeight,
    packedDimensions: commercialShipping?.packedDimensions ?? checkoutParcel?.parcel?.packedDimensions,
    volumetricDivisor: commercialShipping?.volumetricDivisor ?? checkoutParcel?.volumetricDivisor ?? checkoutParcel?.parcel?.divisor ?? options.volumetricDivisor ?? null,
    shippingMode: commercialShipping?.mode || payload.shippingMode || null,
    destinationPin: pin,
    measurementStatus: checkoutParcel?.status || null,
    measurementErrors: checkoutParcel?.errors || commercialShipping?.measurementErrors || null,
    packagingId: commercialShipping?.packagingId ?? checkoutParcel?.packagingId ?? null,
    measurementVersion: commercialShipping?.measurementVersion ?? checkoutParcel?.measurementVersion ?? null,
    shippingQuoteExpiresAt: commercialShipping?.shippingQuoteExpiresAt || null,
    shippingFingerprint: commercialShipping?.shippingFingerprint || null,
    storedShippingFingerprint: commercialShipping?.storedShippingFingerprint || null,
    shippingFingerprintAccepted: commercialShipping?.shippingFingerprintAccepted,
    shippingFingerprintCart: commercialShipping?.shippingFingerprintCart,
    shippingFingerprintMerchandise: commercialShipping?.shippingFingerprintMerchandise,
    shippingFingerprintDiscount: commercialShipping?.shippingFingerprintDiscount,
    shippingFingerprintPin: commercialShipping?.shippingFingerprintPin,
    shippingFingerprintParcels: commercialShipping?.shippingFingerprintParcels,
    shippingFingerprintPaymentMode: commercialShipping?.shippingFingerprintPaymentMode,
    shippingFingerprintMode: commercialShipping?.shippingFingerprintMode,
    shippingFingerprintCustomerCharge: commercialShipping?.shippingFingerprintCustomerCharge,
    shippingFingerprintProviderTotal: commercialShipping?.shippingFingerprintProviderTotal,
    shippingFingerprintExpiresAt: commercialShipping?.shippingFingerprintExpiresAt,
    shippingServiceable: commercialShipping ? commercialShipping.shippingServiceable !== false : undefined,
    shippingQuoteRequired: commercialShipping?.ok
      ? false
      : shippingDecision.shippingQuoteRequired,
    shippingVerified: commercialShipping?.ok
      ? true
      : !shippingDecision.shippingQuoteRequired,
    shippingStatus: commercialShipping?.ok
      ? "verified"
      : commercialShipping?.shippingStatus
        ? commercialShipping.shippingStatus
        : shippingDecision.shippingQuoteRequired
          ? "pending_verification"
          : deliveryMethod === "Porter"
            ? "porter_buyer_pays"
            : "legacy_flat",
    shippingVerificationMessage: commercialShipping?.ok
      ? null
      : shippingDecision.shippingQuoteRequired
        ? (delhiveryCheckoutOn
          ? SHIPPING_CALCULATION_ERROR
          : commercialShipping?.shippingVerificationMessage || SHIPPING_VERIFICATION_MESSAGE)
        : null,
    booksShipment: false,
    commercialShippingRequired: Boolean(delhiveryCheckoutOn && deliveryMethod !== "Porter"),
    liveCheckoutShipping: Boolean(delhiveryCheckoutOn && deliveryMethod !== "Porter"),
    commercialShippingActive: Boolean(delhiveryCheckoutOn && deliveryMethod !== "Porter" && commercialShipping?.ok),
    shippingChargeComponents: commercialShipping?.chargeComponents || null,
    providerQuotedAt: commercialShipping?.providerQuotedAt || null,
    shippingServiceability: commercialShipping?.serviceability || null,
    serviceabilityEvidence: commercialShipping?.serviceabilityEvidence || null,
    surfaceCheckoutProvider: commercialShipping?.surfaceCheckoutProvider === true,
    originPin: commercialShipping?.originPin || null,
    shippingRule,
    taxAmount,
    totalAmount: priced.totalAmount,
    paymentOptions,
    deliveryMethod,
    delivery: {
      method: deliveryMethod,
      porter: paymentOptions.porter,
      pickup: deliveryMethod === "Porter" ? PORTER_PICKUP : "",
      buyerPaysPorter: deliveryMethod === "Porter",
      shippingMode: commercialShipping?.mode || null,
      expressOffered: false,
      surfaceOffered: Boolean(commercialShipping?.ok && commercialShipping.mode === "surface"),
    },
  };
  quote.orderQuoteSnapshot = buildPersistedCheckoutSnapshot(quote, {
    paymentMethod: payload.paymentMethod || payload.paymentMode || null,
    paymentOption: payload.paymentOption || payload.paymentMethod || payload.paymentMode || null,
    env,
  });
  const verifiedQuote = attachCheckoutShippingVerification(
    quote,
    env,
    typeof options.now === "function" ? options.now() : Date.now()
  );
  if (deliveryMethod === "Porter" || !delhiveryCheckoutOn) return verifiedQuote;
  if (commercialShipping?.ok !== true) {
    const blockedPaymentOptions = { ...verifiedQuote.paymentOptions };
    if (blockedPaymentOptions.fullCod) {
      blockedPaymentOptions.fullCod = { ...blockedPaymentOptions.fullCod, enabled: false, amountCod: 0 };
    }
    if (blockedPaymentOptions.partialCod) {
      blockedPaymentOptions.partialCod = { ...blockedPaymentOptions.partialCod, enabled: false };
    }
    if (blockedPaymentOptions.fullOnline) {
      blockedPaymentOptions.fullOnline = { ...blockedPaymentOptions.fullOnline, enabled: false };
    }
    return {
      ...verifiedQuote,
      paymentOptions: blockedPaymentOptions,
      destinationPin: pin,
      eligiblePins: paymentSettings?.eligible_pins ?? null,
      deliveryEligible: false,
      covidZoneUnrestricted: false,
      surfaceOffered: false,
      expressOffered: false,
      shippingFee: verifiedQuote.shippingFee,
      shippingVerificationMessage: SHIPPING_CALCULATION_ERROR,
    };
  }
  const trustedEvidence = options.serviceabilityEvidence || options.destinationEvidence || verifiedQuote.serviceabilityEvidence || null;
  const delivery = resolveCheckoutDeliveryDecision({
    pin,
    eligiblePins: paymentSettings?.eligible_pins ?? null,
    evidence: trustedEvidence,
    shippingQuoteAvailable: Boolean(shippingRule) && Number.isFinite(Number(verifiedQuote.shippingFee)),
    shippingMode: verifiedQuote.shippingMode || serverCheckoutSurfaceMode(),
    originPin: verifiedQuote.originPin || options.originPin || "122011",
    nowMs: typeof options.now === "function" ? options.now() : Date.now(),
  });
  if (!delivery.ok) {
    const error = new Error(delivery.message);
    error.statusCode = 422;
    error.code = delivery.code || "DELIVERY_UNAVAILABLE";
    error.shippingStatus = delivery.reason || "unserviceable";
    throw error;
  }
  const gatedPaymentOptions = { ...verifiedQuote.paymentOptions };
  if (delivery.policy?.fullCodAllowed !== true && gatedPaymentOptions.fullCod) {
    gatedPaymentOptions.fullCod = { ...gatedPaymentOptions.fullCod, enabled: false, amountCod: 0 };
  }
  if (delivery.policy?.partialCodAllowed !== true && gatedPaymentOptions.partialCod) {
    gatedPaymentOptions.partialCod = { ...gatedPaymentOptions.partialCod, enabled: false };
  }
  return {
    ...verifiedQuote,
    paymentOptions: gatedPaymentOptions,
    destinationPin: pin,
    eligiblePins: paymentSettings?.eligible_pins ?? null,
    serviceabilityEvidence: trustedEvidence,
    deliveryPolicy: delivery.policy,
    deliveryEligible: true,
    covidZoneUnrestricted: false,
    surfaceOffered: trustedEvidence?.surfaceAvailable === true,
    expressOffered: false,
  };
}

export async function deductQuoteStock(connection, items) {
  for (const item of items) {
    for (const line of item.stockLines) {
      const result = line.variantId
        ? await connectionQuery(
            connection,
            "UPDATE product_variants SET stock=stock-? WHERE id=? AND stock>=?",
            [line.quantity, line.variantId, line.quantity]
          )
        : await connectionQuery(
            connection,
            "UPDATE products SET stock_quantity=stock_quantity-? WHERE id=? AND stock_quantity>=?",
            [line.quantity, line.productId, line.quantity]
          );
      if (!result.affectedRows) {
        throw new Error(`${item.productName} no longer has enough stock`);
      }
    }
  }
}

export function checkoutItemName(value, label = "item") {
  const name = String(value ?? "").trim();
  if (!name) {
    const error = new Error(`The ${label} name is missing. Checkout was stopped before an order was created.`);
    error.statusCode = 400;
    throw error;
  }
  if (name.length > 255) {
    const error = new Error(`The ${label} name is longer than 255 characters and was not shortened.`);
    error.statusCode = 400;
    throw error;
  }
  return name;
}

function checkoutVariantTitle(value) {
  const title = cleanString(value);
  if (title.length > 255) {
    const error = new Error("The variant name is longer than 255 characters and was not shortened.");
    error.statusCode = 400;
    throw error;
  }
  return title;
}

export async function allocateQuotedOrderNumber(connection) {
  return allocateCustomerOrderNumber((sql, values = []) => connectionQuery(connection, sql, values));
}

export async function insertQuotedOrder(
  connection,
  {
    payload,
    quote,
    paymentMethod,
    paymentStatus,
    orderStatus,
    amountPaid,
    codDue,
    paymentExpiresAt = null,
    checkoutAttemptId = null,
  }
) {
  for (const item of quote?.items || []) {
    checkoutItemName(item?.productName, item?.itemType === "Bundle" ? "bundle" : "product");
    checkoutVariantTitle(item?.variantTitle);
  }
  const contact = assertCheckoutCustomerContact(payload.customer || {});
  if (
    payload?.shippingSnapshot != null
    || payload?.orderQuoteSnapshot != null
    || payload?.quoteSnapshot != null
    || payload?.clientSnapshot != null
    || payload?.clientQuoteSnapshot != null
  ) {
    const error = new Error("A client shipping snapshot cannot be stored.");
    error.code = "CLIENT_SNAPSHOT_REJECTED";
    error.statusCode = 422;
    throw error;
  }
  assertCheckoutWeightLimit(quote?.weightLimit);
  assertCapturedQuote({ quote, paymentMethod, codDue, amountPaid });
  const persistedSnapshot = serverCheckoutSnapshotForOrder(quote, {
    paymentMethod,
    paymentOption: payload.paymentOption || paymentMethod,
    amountOnline: paymentMethod === "Full Online"
      ? quote.paymentOptions?.fullOnline?.amountOnline
      : paymentMethod === "Partial COD"
        ? quote.paymentOptions?.partialCod?.amountOnline
        : 0,
    amountCod: codDue,
  });
  const customer = payload.customer || {};
  const customerName =
    cleanString(customer.name) ||
    [cleanString(customer.firstName), cleanString(customer.lastName)]
      .filter(Boolean)
      .join(" ") ||
    "Guest Customer";
  const orderNumber = await allocateQuotedOrderNumber(connection);
  const orderResult = await connectionQuery(
    connection,
    `INSERT INTO orders (
       order_number, user_id, customer_name, customer_email, customer_phone,
       street_address, city, state, zip_code, payment_method, payment_status,
       subtotal, shipping_fee, tax_amount, discount_id, discount_code,
       discount_amount, total_amount, amount_paid, cod_due, payment_expires_at,
       quote_snapshot, delivery_method, partial_advance_percent, order_status, checkout_attempt_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      orderNumber,
      Number(payload.userId || customer.userId) || null,
      customerName,
      cleanString(customer.email) || null,
      contact.mobile,
      cleanString(customer.streetAddress) || null,
      cleanString(customer.city) || null,
      cleanString(customer.state) || null,
      contact.pin,
      paymentMethod,
      paymentStatus,
      quote.subtotal,
      quote.shippingFee,
      quote.taxAmount,
      quote.discountId,
      quote.discountCode || null,
      quote.discountAmount,
      quote.totalAmount,
      amountPaid,
      codDue,
      paymentExpiresAt,
      JSON.stringify(persistedSnapshot),
      quote.deliveryMethod || "Standard",
      paymentMethod === "Partial COD" ? quote.paymentOptions?.partialCod?.percentage || null : null,
      orderStatus,
      checkoutAttemptId,
    ]
  );
  const orderId = Number(orderResult.insertId);
  const permissionQuery = (sql, values = []) => connectionQuery(connection, sql, values);
  if (await ordersHaveShippingSnapshotColumns(permissionQuery)) {
    const shippingColumns = shippingColumnsFromSnapshot(persistedSnapshot);
    if (shippingColumns) {
      await connectionQuery(
        connection,
        `UPDATE orders
            SET shipping_mode = ?,
                estimated_courier_charge = ?,
                shipping_contribution = ?,
                shipping_coupon_discount = ?,
                shipping_threshold = ?,
                shipping_cap = ?
          WHERE id = ?
            AND shipping_mode IS NULL
            AND estimated_courier_charge IS NULL
            AND shipping_contribution IS NULL`,
        [
          shippingColumns.shipping_mode,
          shippingColumns.estimated_courier_charge,
          shippingColumns.shipping_contribution,
          shippingColumns.shipping_coupon_discount,
          shippingColumns.shipping_threshold,
          shippingColumns.shipping_cap,
          orderId,
        ]
      );
    }
  }

  if (await ordersHaveShipmentUpdatePermissionColumns(permissionQuery)) {
    const permission = readCheckoutShipmentUpdatePermission(customer);
    await connectionQuery(
      connection,
      `UPDATE orders
          SET shipment_email_updates = ?,
              shipment_sms_updates = ?,
              shipment_updates_captured_at = IF(? = 1, CURRENT_TIMESTAMP, shipment_updates_captured_at)
        WHERE id = ?`,
      [
        permission.shipmentEmailUpdates ? 1 : 0,
        permission.shipmentSmsUpdates ? 1 : 0,
        permission.asked ? 1 : 0,
        orderId,
      ]
    );
  }

  for (const item of quote.items) {
    await connectionQuery(
      connection,
      `INSERT INTO order_items (
         order_id, product_id, variant_id, variant_sku, variant_title,
         variant_options, item_type, bundle_name, bundle_items,
         product_name, quantity, price, line_total, gst_inclusive, gst_rate, gst_amount
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orderId,
        item.productId,
        item.variantId,
        item.variantSku || null,
        item.variantTitle || null,
        item.variantOptions?.length ? JSON.stringify(item.variantOptions) : null,
        item.itemType,
        item.bundleName,
        item.bundleItems?.length ? JSON.stringify(item.bundleItems) : null,
        item.productName,
        item.quantity,
        item.price,
        item.lineTotal,
        item.gstInclusive ? 1 : 0,
        item.gstRate || 0,
        item.gstAmount || 0,
      ]
    );
  }

  if (["Paid", "Partially Paid", "COD Due", "Refunded"].includes(paymentStatus)) {
    const { assignSequentialOrderNo } = await import("./sequential-order.service.js");
    await assignSequentialOrderNo(
      (sql, values = []) => connectionQuery(connection, sql, values),
      orderId
    );
  }
  return { orderId, orderNumber, customerName };
}

export async function restoreOrderStock(connection, orderId) {
  const rows = await connectionQuery(
    connection,
    `SELECT product_id, variant_id, quantity, item_type, bundle_items
       FROM order_items
      WHERE order_id = ?`,
    [orderId]
  );
  for (const row of rows) {
    const lines =
      row.item_type === "Bundle"
        ? parseJson(row.bundle_items, []).map((item) => ({
            productId: Number(item.productId || item.product_id),
            variantId: Number(item.variantId || item.variant_id) || null,
            quantity: checkoutQuantity(item.quantity, "bundle item quantity") * checkoutQuantity(row.quantity, "order quantity"),
          }))
        : [{
            productId: Number(row.product_id),
            variantId: Number(row.variant_id) || null,
            quantity: checkoutQuantity(row.quantity, "order quantity"),
          }];
    for (const line of lines) {
      if (line.variantId) {
        await connectionQuery(
          connection,
          "UPDATE product_variants SET stock=stock+? WHERE id=?",
          [line.quantity, line.variantId]
        );
      } else if (line.productId) {
        await connectionQuery(
          connection,
          "UPDATE products SET stock_quantity=stock_quantity+? WHERE id=?",
          [line.quantity, line.productId]
        );
      }
    }
  }
}
