/**
 * Order snapshot columns selected by admin order detail.
 * Types follow existing Delhivery storage:
 * - shipping mode values match delhivery_shipments.shipping_mode
 * - money scale matches delhivery_shipments.estimated_courier_cost DECIMAL(12,2)
 * Historical orders stay NULL. A missing value is not zero and does not authorize booking.
 */

export const ORDER_SHIPPING_COLUMNS = Object.freeze([
  Object.freeze({
    name: "shipping_mode",
    columnType: "enum('surface','express')",
    definition: "ENUM('surface','express') NULL",
    nullable: "YES",
    defaultValue: null,
    after: "shipping_fee",
  }),
  Object.freeze({
    name: "estimated_courier_charge",
    columnType: "decimal(12,2)",
    definition: "DECIMAL(12,2) NULL",
    nullable: "YES",
    defaultValue: null,
    after: "shipping_mode",
  }),
  Object.freeze({
    name: "shipping_contribution",
    columnType: "decimal(12,2)",
    definition: "DECIMAL(12,2) NULL",
    nullable: "YES",
    defaultValue: null,
    after: "estimated_courier_charge",
  }),
  Object.freeze({
    name: "shipping_coupon_discount",
    columnType: "decimal(12,2)",
    definition: "DECIMAL(12,2) NULL",
    nullable: "YES",
    defaultValue: null,
    after: "shipping_contribution",
  }),
  Object.freeze({
    name: "shipping_threshold",
    columnType: "decimal(12,2)",
    definition: "DECIMAL(12,2) NULL",
    nullable: "YES",
    defaultValue: null,
    after: "shipping_coupon_discount",
  }),
  Object.freeze({
    name: "shipping_cap",
    columnType: "decimal(12,2)",
    definition: "DECIMAL(12,2) NULL",
    nullable: "YES",
    defaultValue: null,
    after: "shipping_threshold",
  }),
]);

function recorded(value) {
  return !(value == null || value === "");
}

export function assessOrderShippingColumn(observed = {}) {
  const expected = ORDER_SHIPPING_COLUMNS.find((column) => column.name === observed.name);
  if (!expected) return { ok: false, issue: "unknown" };
  if (observed.present !== true) return { ok: false, issue: "missing", name: expected.name };
  const defaultValue = observed.defaultValue == null || observed.defaultValue === "" || observed.defaultValue === "NULL"
    ? null
    : String(observed.defaultValue);
  const compatible = String(observed.columnType || "").toLowerCase() === expected.columnType
    && String(observed.nullable || "").toUpperCase() === expected.nullable
    && defaultValue == null;
  if (!compatible) return { ok: false, issue: "incompatible", name: expected.name, expected: expected.columnType };
  return { ok: true, issue: "", name: expected.name };
}

export function assessOrderShippingColumns(rows = []) {
  const issues = ORDER_SHIPPING_COLUMNS.map((column) => {
    const observed = rows.find((row) => row.name === column.name) || { name: column.name, present: false };
    return assessOrderShippingColumn(observed);
  }).filter((result) => result.ok !== true);
  return { ok: issues.length === 0, issues };
}

export function describeOrderShippingMetadata(order = {}) {
  const fields = {
    shipping_mode: recorded(order.shipping_mode) ? String(order.shipping_mode) : null,
    estimated_courier_charge: recorded(order.estimated_courier_charge) ? String(order.estimated_courier_charge) : null,
    shipping_contribution: recorded(order.shipping_contribution) ? String(order.shipping_contribution) : null,
    shipping_coupon_discount: recorded(order.shipping_coupon_discount) ? String(order.shipping_coupon_discount) : null,
    shipping_threshold: recorded(order.shipping_threshold) ? String(order.shipping_threshold) : null,
    shipping_cap: recorded(order.shipping_cap) ? String(order.shipping_cap) : null,
  };
  return {
    fields,
    shippingRecorded: Object.values(fields).some((value) => value != null),
    authorizesBooking: false,
    routeVerified: false,
    authorizesShipment: false,
    fabricatedCharge: false,
  };
}
