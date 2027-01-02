import { websiteStockWasDeducted } from "./order-cancellation.js";
import { isolatedOperationalApplicationEnabled } from "./physical-count.service.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export const ORDER_LIFECYCLE_MATRIX = [
  { event: "Full Online checkout", website: "deduct_once", physical: "unchanged", notes: "Website stock is reserved at checkout" },
  { event: "Full COD checkout", website: "deduct_once", physical: "unchanged", notes: "COD deducts website stock at order creation" },
  { event: "Partial COD checkout", website: "deduct_once", physical: "unchanged", notes: "Partial COD deducts website stock at order creation" },
  { event: "Pending online payment", website: "already_deducted", physical: "unchanged", notes: "Hold keeps the checkout deduction" },
  { event: "Payment capture", website: "no_second_deduction", physical: "unchanged", notes: "Capture records payment only" },
  { event: "Payment failure or expiry", website: "controlled_release_after_verification", physical: "unchanged", notes: "Release requires authoritative payment-state verification" },
  { event: "Late payment capture", website: "blocked_if_released", physical: "unchanged", notes: "Late capture cannot race with stock release" },
  { event: "Cancellation", website: "restore_only_if_deducted", physical: "restore_only_if_dispatched", notes: "Restore quantities actually deducted" },
  { event: "Manual admin order", website: "pending_owner_policy", physical: "unchanged", notes: "Manual order stock policy remains configurable" },
  { event: "Porter order", website: "same_as_checkout", physical: "dispatch_location_required", notes: "Porter does not create a second website deduction" },
  { event: "AWB booking", website: "unchanged", physical: "unchanged", notes: "Booking an AWB does not deduct physical stock" },
  { event: "Delhivery dispatch", website: "unchanged", physical: "deduct_once_from_selected_location", notes: "Dispatch requires shop or warehouse" },
  { event: "Customer delivery", website: "unchanged", physical: "unchanged", notes: "Delivery does not deduct stock again" },
  { event: "COD collection", website: "unchanged", physical: "unchanged", notes: "COD collection does not deduct stock" },
  { event: "Return or RTO receipt", website: "unchanged_until_inspection", physical: "unchanged_until_inspection", notes: "Returns do not auto-restore sellable stock" },
  { event: "Damaged return", website: "non_sellable", physical: "non_sellable", notes: "Damaged items remain non-sellable" },
  { event: "BUSY sales import", website: "no_duplicate_deduction", physical: "preview_only", notes: "Website orders already deducted keep movement preview 0" },
];

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_order_movements LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

export async function recordOrderMovement(query, movement) {
  if (!(await schemaReady(query))) throw httpError("Order movement schema is not installed on this isolated database", 503);
  const existing = await query("SELECT * FROM inventory_order_movements WHERE movement_key = ? LIMIT 1", [movement.movementKey]);
  if (existing[0]) return { idempotent: true, movement: existing[0] };
  const inserted = await query(
    `INSERT INTO inventory_order_movements
      (movement_key, order_id, order_number, item_code, product_id, variant_id, location, quantity,
       previous_balance, new_balance, movement_kind, application_status, actor, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      movement.movementKey,
      movement.orderId || null,
      movement.orderNumber || null,
      movement.itemCode || null,
      movement.productId || null,
      movement.variantId || null,
      movement.location || null,
      movement.quantity,
      movement.previousBalance ?? null,
      movement.newBalance ?? null,
      movement.movementKind,
      movement.applicationStatus,
      movement.actor || null,
      movement.notes || null,
    ]
  );
  const rows = await query("SELECT * FROM inventory_order_movements WHERE id = ?", [inserted.insertId]);
  return { idempotent: false, movement: rows[0] };
}

export async function getManualOrderStockPolicy(query) {
  const rows = await query(
    "SELECT setting_value FROM inventory_lifecycle_settings WHERE setting_key = 'manual_order_stock_policy' LIMIT 1"
  ).catch(() => []);
  return rows[0]?.setting_value || "pending_owner_approval";
}

export async function setManualOrderStockPolicy(query, value, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical inventory lifecycle writes stay disabled");
  const allowed = new Set(["pending_owner_approval", "deduct_website", "do_not_deduct"]);
  if (!allowed.has(value)) throw httpError("Unknown manual order stock policy", 422);
  await query(
    `INSERT INTO inventory_lifecycle_settings (setting_key, setting_value)
     VALUES ('manual_order_stock_policy', ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
    [value]
  );
  return { policy: value, updatedBy: admin?.id || null, productionActivated: false };
}

function fakeGatewayState(adapter, order) {
  if (!adapter || typeof adapter.getPaymentState !== "function") {
    throw httpError("Authoritative payment-state verification requires a fake adapter in isolated tests", 422);
  }
  return adapter.getPaymentState(order);
}

export async function applyIsolatedLifecycleEvent(query, payload, admin, env = process.env) {
  if (!isolatedOperationalApplicationEnabled(env)) {
    throw httpError("Isolated order lifecycle writes are disabled outside isolated tests", 409);
  }
  await refuseHistoricalInventoryWrite(query, "Historical inventory lifecycle writes stay disabled");
  const orderId = Number(payload.orderId);
  const orders = await query("SELECT * FROM orders WHERE id = ? LIMIT 1", [orderId]);
  const order = orders[0];
  if (!order) throw httpError("Synthetic order was not found", 404);
  if ([106, 108].includes(Number(order.id))) throw httpError("Protected orders 106 and 108 cannot be modified", 409);

  const event = String(payload.event || "");
  const items = await query("SELECT * FROM order_items WHERE order_id = ?", [orderId]);
  const quantity = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const productId = Number(items[0]?.product_id || payload.productId || 0);
  const variantId = items[0]?.variant_id ? Number(items[0].variant_id) : null;

  if (event === "website_deduct") {
    const key = `website_deduct:${orderId}`;
    const existing = await query("SELECT id FROM inventory_order_movements WHERE movement_key = ? LIMIT 1", [key]).catch(() => []);
    if (existing[0] || order.stock_restored_at) {
      return { idempotent: true, websiteChanged: false };
    }
    const stockRows = variantId
      ? await query("SELECT stock, sku FROM product_variants WHERE id = ? LIMIT 1", [variantId])
      : await query("SELECT stock_quantity, sku FROM products WHERE id = ? LIMIT 1", [productId]);
    const previous = Number(variantId ? stockRows[0]?.stock : stockRows[0]?.stock_quantity);
    if (previous < quantity) throw httpError("Insufficient website stock", 409);
    if (variantId) await query("UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?", [quantity, variantId, quantity]);
    else await query("UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity >= ?", [quantity, productId, quantity]);
    await recordOrderMovement(query, {
      movementKey: key,
      orderId,
      orderNumber: order.order_number,
      itemCode: stockRows[0]?.sku || items[0]?.sku || null,
      productId,
      variantId,
      location: "website",
      quantity: -quantity,
      previousBalance: previous,
      newBalance: previous - quantity,
      movementKind: "website_deduct",
      applicationStatus: "applied",
      actor: admin?.email || "isolated",
    });
    return { websiteChanged: true, previous, next: previous - quantity };
  }

  if (event === "payment_capture") {
    await recordOrderMovement(query, {
      movementKey: `payment_capture:${orderId}`,
      orderId,
      orderNumber: order.order_number,
      productId,
      variantId,
      location: "website",
      quantity: 0,
      movementKind: "payment_capture",
      applicationStatus: "no_stock_change",
      actor: admin?.email || "isolated",
      notes: "Payment capture does not deduct stock again",
    });
    return { websiteChanged: false, physicalChanged: false };
  }

  if (event === "payment_release") {
    const gateway = payload.gatewayOutcome
      ? { outcome: payload.gatewayOutcome }
      : fakeGatewayState(payload.adapter, order);
    if (gateway.outcome !== "failed_verified" && gateway.outcome !== "expired_verified") {
      throw httpError("Payment release requires authoritative failed or expired verification", 409);
    }
    if (order.stock_restored_at) return { idempotent: true, websiteChanged: false };
    if (!websiteStockWasDeducted(order) && String(order.payment_status) !== "Pending") {
      throw httpError("Cancellation restores only quantities actually deducted", 409);
    }
    const key = `website_restore:${orderId}`;
    const existing = await query("SELECT id FROM inventory_order_movements WHERE movement_key = ? LIMIT 1", [key]);
    if (existing[0]) return { idempotent: true, websiteChanged: false };
    const stockRows = variantId
      ? await query("SELECT stock, sku FROM product_variants WHERE id = ? LIMIT 1", [variantId])
      : await query("SELECT stock_quantity, sku FROM products WHERE id = ? LIMIT 1", [productId]);
    const previous = Number(variantId ? stockRows[0]?.stock : stockRows[0]?.stock_quantity);
    if (variantId) await query("UPDATE product_variants SET stock = stock + ? WHERE id = ?", [quantity, variantId]);
    else await query("UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ?", [quantity, productId]);
    await query("UPDATE orders SET stock_restored_at = NOW(), payment_status = 'Failed', order_status = 'Cancelled' WHERE id = ? AND stock_restored_at IS NULL", [orderId]);
    await recordOrderMovement(query, {
      movementKey: key,
      orderId,
      orderNumber: order.order_number,
      itemCode: stockRows[0]?.sku || items[0]?.sku || null,
      productId,
      variantId,
      location: "website",
      quantity,
      previousBalance: previous,
      newBalance: previous + quantity,
      movementKind: "website_restore",
      applicationStatus: "applied",
      actor: admin?.email || "isolated",
    });
    return { websiteChanged: true };
  }

  if (event === "late_capture") {
    if (order.stock_restored_at || order.order_status === "Cancelled") {
      await recordOrderMovement(query, {
        movementKey: `late_capture:${orderId}`,
        orderId,
        orderNumber: order.order_number,
        quantity: 0,
        movementKind: "late_capture",
        applicationStatus: "blocked",
        actor: admin?.email || "isolated",
        notes: "Late capture cannot race with stock release",
      });
      throw httpError("Late payment capture cannot race with stock release", 409);
    }
    return applyIsolatedLifecycleEvent(query, { ...payload, event: "payment_capture" }, admin, env);
  }

  if (event === "cancel") {
    if (order.stock_restored_at) return { idempotent: true, websiteChanged: false };
    if (!websiteStockWasDeducted({ ...order, stock_restored_at: null })) {
      await query("UPDATE orders SET order_status = 'Cancelled' WHERE id = ?", [orderId]);
      return { websiteChanged: false, restored: false };
    }
    return applyIsolatedLifecycleEvent(query, {
      ...payload,
      event: "payment_release",
      adapter: { getPaymentState: () => ({ outcome: "failed_verified" }) },
    }, admin, env);
  }

  if (event === "awb_book" || event === "deliver" || event === "cod_collect") {
    await recordOrderMovement(query, {
      movementKey: `${event}:${orderId}`,
      orderId,
      orderNumber: order.order_number,
      quantity: 0,
      movementKind: event,
      applicationStatus: "no_stock_change",
      actor: admin?.email || "isolated",
    });
    return { websiteChanged: false, physicalChanged: false };
  }

  if (event === "dispatch") {
    const location = String(payload.location || "").trim();
    if (!["shop", "warehouse"].includes(location)) throw httpError("Dispatch requires an explicitly selected shop or warehouse location", 422);
    if (order.physical_stock_deducted_at) return { idempotent: true, physicalChanged: false };
    const stockRows = await query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
      [productId, location]
    );
    const previous = Number(stockRows[0]?.stock_on_hand || 0);
    if (previous < quantity) throw httpError("Insufficient physical stock at the selected location", 409);
    await query(
      "UPDATE product_stock_counts SET stock_on_hand = stock_on_hand - ? WHERE product_id = ? AND bucket = ?",
      [quantity, productId, location]
    );
    await query(
      "UPDATE orders SET physical_stock_deducted_at = NOW(), fulfillment_stock_source = ?, order_status = 'Dispatched' WHERE id = ? AND physical_stock_deducted_at IS NULL",
      [location, orderId]
    );
    await recordOrderMovement(query, {
      movementKey: `dispatch:${orderId}`,
      orderId,
      orderNumber: order.order_number,
      productId,
      location,
      quantity: -quantity,
      previousBalance: previous,
      newBalance: previous - quantity,
      movementKind: "dispatch",
      applicationStatus: "applied",
      actor: admin?.email || "isolated",
    });
    return { physicalChanged: true, location };
  }

  if (event === "return_inspect") {
    const outcome = String(payload.outcome || "");
    if (!payload.physicalReceived) throw httpError("Physical return receipt is required before inspection", 422);
    const sellable = outcome === "accepted";
    await recordOrderMovement(query, {
      movementKey: `return_inspect:${orderId}`,
      orderId,
      orderNumber: order.order_number,
      productId,
      quantity: sellable ? quantity : 0,
      movementKind: "return_inspect",
      applicationStatus: sellable ? "pending_owner_restore" : "non_sellable",
      actor: admin?.email || "isolated",
      notes: sellable ? "Accepted returns stay pending a separate inventory restore" : "Damaged or rejected returns remain non-sellable",
    });
    return { websiteChanged: false, sellableRestored: false, outcome };
  }

  throw httpError("Unknown isolated lifecycle event", 422);
}

export function inspectExistingOrderLifecycle(order = {}) {
  return {
    websiteDeducted: websiteStockWasDeducted(order),
    paymentCaptureDeductsStock: false,
    awbDeductsPhysicalStock: false,
    deliveryDeductsStock: false,
    codCollectionDeductsStock: false,
    returnsAutoRestoreSellable: false,
    productionActivation: false,
    matrix: ORDER_LIFECYCLE_MATRIX,
  };
}
