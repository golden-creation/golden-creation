/**
 * Checkout shipment-update permission.
 * Separate from marketing consent. Missing or existing-customer state is never treated as granted.
 */

function clean(value) {
  return String(value ?? "").trim();
}

export function explicitPermissionGranted(value) {
  return value === true || value === 1 || clean(value).toLowerCase() === "true";
}

export function readCheckoutShipmentUpdatePermission(customer = {}) {
  const asked = customer.shipmentUpdatesAsked === true
    || Object.prototype.hasOwnProperty.call(customer, "shipmentEmailUpdates")
    || Object.prototype.hasOwnProperty.call(customer, "shipmentSmsUpdates");
  return Object.freeze({
    asked,
    shipmentEmailUpdates: asked && explicitPermissionGranted(customer.shipmentEmailUpdates),
    shipmentSmsUpdates: asked && explicitPermissionGranted(customer.shipmentSmsUpdates),
    marketingConsentUsed: false,
    assumedExistingCustomerConsent: false,
  });
}

export async function ordersHaveShipmentUpdatePermissionColumns(query) {
  if (typeof query !== "function") return false;
  try {
    const rows = await query(
      `SELECT COLUMN_NAME AS columnName
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'orders'
          AND COLUMN_NAME IN ('shipment_email_updates', 'shipment_sms_updates', 'shipment_updates_captured_at')`
    );
    if (!Array.isArray(rows)) return false;
    const names = new Set(rows.map((row) => clean(row.columnName || row.COLUMN_NAME)));
    return names.has("shipment_email_updates")
      && names.has("shipment_sms_updates")
      && names.has("shipment_updates_captured_at");
  } catch {
    return false;
  }
}
