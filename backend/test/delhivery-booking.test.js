import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import { allocateDelhiveryWaybills, buildShipmentPayload, classifyBookingResponse, createDelhiveryShipment } from "../services/delhivery-booking.js";
import { shipmentEligibility } from "../services/shipment-eligibility.js";

const fresh = { ok: true, checkedAt: new Date().toISOString(), prepaid: true, cod: true, embargo: false, temporaryRestriction: false };
const parcel = { reference: "1", shippingMode: "surface", weightGrams: 500, lengthCm: 10, widthCm: 8, heightCm: 6 };

function order(overrides = {}) {
  return {
    id: 9,
    orderNumber: "GC100",
    customerName: "Asha Verma",
    mobile: "9876543210",
    email: "asha@example.com",
    address: "12 Market Road",
    city: "Delhi",
    state: "Delhi",
    pin: "110001",
    orderStatus: "Processing",
    paymentMethod: "Full Online",
    paymentStatus: "Paid",
    amountPaid: 500,
    codDue: 0,
    deliveryMethod: "Standard",
    ...overrides,
  };
}

function decision(overrides = {}, extra = {}) {
  return shipmentEligibility({ order: order(overrides), parcel, pickupLocation: "Golden Creation", originPin: "122011", serviceability: fresh, ...extra });
}

test("prepaid, full COD, and partial COD map the stored amounts", () => {
  assert.equal(decision().paymentMode, "prepaid");
  assert.equal(decision().codAmount, 0);
  const cod = decision({ paymentMethod: "Full COD", paymentStatus: "Pending", amountPaid: 0, codDue: 500 });
  assert.equal(cod.eligible, true);
  assert.equal(cod.codAmount, 500);
  const partial = decision({ paymentMethod: "Partial COD", paymentStatus: "Partially Paid", amountPaid: 100, codDue: 400 });
  assert.equal(partial.codAmount, 400);
  assert.equal(decision({ paymentMethod: "Partial COD", paymentStatus: "Pending", amountPaid: 0, codDue: 400 }).blocks.some((item) => item.code === "ADVANCE_MISSING"), true);
  assert.equal(decision({ paymentMethod: "Full COD", paymentStatus: "Pending", amountPaid: 0, codDue: 500 }, { requestedCodAmount: 100 }).blocks.some((item) => item.code === "COD_AMOUNT_MISMATCH"), true);
  assert.equal(decision({ paymentMethod: "Full COD", pin: "560001", codDue: 500 }).blocks.some((item) => item.code === "NCR_COD_REJECTED"), true);
});

test("eligibility rejects Porter, closed orders, incomplete delivery data, and stale serviceability", () => {
  assert.equal(decision({ deliveryMethod: "Porter" }).blocks.some((item) => item.code === "PORTER_ORDER"), true);
  assert.equal(decision({ orderStatus: "Cancelled" }).blocks.some((item) => item.code === "ORDER_CLOSED"), true);
  assert.equal(decision({ orderStatus: "Delivered" }).blocks.some((item) => item.code === "ORDER_CLOSED"), true);
  assert.equal(decision({ address: "" }).blocks.some((item) => item.code === "ADDRESS_INCOMPLETE"), true);
  assert.equal(decision({ mobile: "" }).blocks.some((item) => item.code === "MOBILE_MISSING"), true);
  assert.equal(decision({ email: "" }).blocks.some((item) => item.code === "EMAIL_MISSING"), true);
  assert.equal(decision({ pin: "12" }).blocks.some((item) => item.code === "PIN_INVALID"), true);
  assert.equal(shipmentEligibility({ order: order(), parcel: { reference: "1", shippingMode: "surface" }, pickupLocation: "Golden Creation", originPin: "122011", serviceability: fresh }).blocks.some((item) => item.code === "PACKED_MEASUREMENTS_MISSING"), true);
  assert.equal(decision({}, { originPin: "" }).blocks.some((item) => item.code === "ORIGIN_PIN_MISSING"), true);
  assert.equal(decision({}, { pickupLocation: "" }).blocks.some((item) => item.code === "PICKUP_MISSING"), true);
  assert.equal(decision({}, { serviceability: { ...fresh, checkedAt: "2020-01-01T00:00:00.000Z" } }).blocks.some((item) => item.code === "SERVICEABILITY_UNAVAILABLE"), true);
  assert.equal(decision({}, { serviceability: { ...fresh, embargo: true } }).blocks.some((item) => item.code === "RESTRICTION"), true);
});

test("active bookings and unresolved attempts block another booking", () => {
  const duplicate = decision({}, { bookings: [{ parcelReference: "1", bookingStatus: "booked" }] });
  assert.equal(duplicate.blocks.some((item) => item.code === "DUPLICATE_BOOKING"), true);
  const otherParcel = decision({}, { bookings: [{ parcelReference: "2", bookingStatus: "booked" }] });
  assert.equal(otherParcel.eligible, true);
  const unresolved = decision({}, { attempts: [{ attemptStatus: "reconciliation_required" }] });
  assert.equal(unresolved.blocks.some((item) => item.code === "ATTEMPT_UNRESOLVED"), true);
  assert.equal(decision().changesOrder, false);
});

test("shipment requests use documented fields and do not retry writes", async () => {
  const payload = buildShipmentPayload({
    orderNumber: "GC100", customerName: "Asha", mobile: "9876543210", address: "12 Road", pin: "110001", city: "Delhi", state: "Delhi",
    paymentMode: "cod", codAmount: 80, invoiceValue: 500, shippingFee: 42.01, pickupLocation: "Golden Creation",
    parcels: [{ ...parcel, description: "Pen", quantity: 1, waybill: "AWB1" }, { ...parcel, reference: "2", description: "Pen", quantity: 1, waybill: "AWB2" }],
  });
  assert.equal(payload.shipments.length, 2);
  assert.equal(payload.shipments[0].waybill, "AWB1");
  assert.equal(payload.shipments[0].total_amount, 500);
  assert.equal(payload.shipments[0].cod_amount, 80);
  assert.equal(JSON.stringify(payload).includes("42.01"), false);
  const single = buildShipmentPayload({ orderNumber: "GC100", customerName: "Asha", mobile: "9876543210", address: "12 Road", pin: "110001", city: "Delhi", state: "Delhi", paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "Golden Creation", parcels: [{ ...parcel, description: "Parker Pen", quantity: 1 }] });
  assert.equal(single.shipments[0].total_amount, 500);
  assert.equal(single.shipments[0].cod_amount, undefined);
  assert.equal(single.shipments[0].waybill, undefined);
  assert.equal(payload.shipments[1].waybill, "AWB2");
  assert.throws(() => buildShipmentPayload({ orderNumber: "GC100", parcels: [parcel, { ...parcel, reference: "2" }] }), /waybill/);
  const env = { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com", DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "4000" };
  let calls = 0;
  const blocked = await createDelhiveryShipment({
    orderNumber: "GC-DELHIVERY-TEST-001", customerName: "Asha", mobile: "9876543210", address: "12 Road", pin: "110001", city: "Delhi", state: "Delhi",
    paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "Golden Creation", parcels: [{ ...parcel, description: "Parker Pen", quantity: 1 }],
  }, { env: { ...env, DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "" }, fetchImpl: () => { calls += 1; } });
  assert.equal(blocked.errorCode, "VOLUMETRIC_DIVISOR_INVALID");
  assert.equal(calls, 0);
  const timeout = await createDelhiveryShipment({
    orderNumber: "GC100", customerName: "Asha", mobile: "9876543210", address: "12 Road", pin: "110001", city: "Delhi", state: "Delhi",
    paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "Golden Creation", parcels: [{ ...parcel, description: "Pen", quantity: 1 }],
  }, { env, fetchImpl: async () => { calls += 1; throw Object.assign(new Error("aborted"), { name: "AbortError" }); } });
  assert.equal(calls, 1);
  assert.equal(timeout.outcome, "reconciliation_required");
  assert.equal(JSON.stringify(timeout).includes("staging-secret"), false);
  const disabled = await createDelhiveryShipment({
    orderNumber: "GC100", customerName: "Asha", mobile: "9876543210", address: "12 Road", pin: "110001", city: "Delhi", state: "Delhi",
    paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "Golden Creation", parcels: [{ ...parcel, description: "Pen", quantity: 1 }],
  }, { env: { ...env, DELHIVERY_ENABLED: "false" }, fetchImpl: () => { throw new Error("network"); } });
  assert.equal(disabled.outcome, "not_sent");
  assert.equal(classifyBookingResponse({ success: false }).outcome, "failed");
  assert.equal(classifyBookingResponse({ success: true }).outcome, "reconciliation_required");
  assert.equal(classifyBookingResponse("nope").outcome, "reconciliation_required");
});

test("waybill allocation does not put the token in the request URL", async () => {
  let requested = "";
  const env = { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" };
  const result = await allocateDelhiveryWaybills(1, {
    env,
    fetchImpl: async (url) => {
      requested = String(url);
      return { ok: true, status: 200, text: async () => JSON.stringify(["123456789012"]) };
    },
  });
  assert.equal(result.outcome, "allocated");
  assert.equal(requested.includes("token="), false);
  assert.equal(requested.includes("staging-secret"), false);
  let attempts = 0;
  await assert.rejects(() => allocateDelhiveryWaybills(1, {
    env,
    fetchImpl: async () => {
      attempts += 1;
      return { ok: false, status: 503, text: async () => "" };
    },
  }));
  assert.equal(attempts, 1);
});

test("booking preview is read only and permission protected", async () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: null }, denied, () => {});
  assert.equal(denied.statusCode, 401);
  const statements = [];
  const handlers = createDelhiveryAdminHandlers({
    env: { DELHIVERY_ENABLED: "false", DELHIVERY_ENV: "staging", DELHIVERY_PICKUP_LOCATION: "Golden Creation" },
    fetchImpl: () => { throw new Error("network"); },
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes("FROM orders")) return [{ id: 9, order_number: "GC100", customer_name: "Asha", customer_phone: "9876543210", street_address: "12 Road", city: "Delhi", state: "Delhi", zip_code: "110001", payment_method: "Full Online", payment_status: "Paid", amount_paid: 500, cod_due: 0, order_status: "Processing", delivery_method: "Standard" }];
      if (sql.includes("payment_settings")) return [{ eligible_pins: "110001" }];
      return [];
    },
  });
  const preview = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.preview({ admin: { id: 1, role: "super admin" }, query: { orderNumber: "GC100", weightGrams: "500", lengthCm: "10", widthCm: "8", heightCm: "6" } }, preview);
  assert.equal(preview.body.bookingEnabled, false);
  assert.equal(preview.body.changesOrder, false);
  assert.equal(statements.some((sql) => /\b(update|insert|delete)\b/i.test(sql)), false);
  assert.equal(JSON.stringify(preview.body).includes("token"), false);
});

test("shipment migration SQL is additive and replayable", () => {
  const sql = fs.readFileSync(new URL("../scripts/delhivery-shipment-migration.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_shipments/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_booking_attempts/);
  const executable = sql.replace(/--.*$/gm, "");
  assert.equal(/\b(ALTER TABLE|DROP TABLE|orders|products|payment_transactions)\b/i.test(executable), false);
});

test("a booking payload requires an explicit shipping mode", () => {
  assert.throws(() => buildShipmentPayload({ orderNumber: "GC1", customerName: "A", mobile: "9999999999", address: "B", pin: "110001", city: "Delhi", state: "Delhi", paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "Warehouse", parcels: [{ reference: "1", description: "Pen", quantity: 1, weightGrams: 500, lengthCm: 1, widthCm: 1, heightCm: 1 }] }), { code: "MODE_INVALID" });
  assert.throws(() => buildShipmentPayload({ orderNumber: "GC-DELHIVERY-TEST-001", customerName: "", mobile: "", address: "", pin: "110001", city: "", state: "", paymentMode: "prepaid", invoiceValue: 500, pickupLocation: "G-38, BAANI THE ADDRESS SHOPING ARCADE,", parcels: [{ reference: "1", shippingMode: "surface", description: "Parker Pen", quantity: 1, weightGrams: 200, lengthCm: 20, widthCm: 8, heightCm: 4 }] }), { code: "SHIPMENT_FIELD_MISSING" });
});
