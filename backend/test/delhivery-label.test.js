import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import { MAX_LABEL_BYTES, buildInternalManifest, fetchPackingSlip, renderTestLabel } from "../services/delhivery-label.js";

const booked = {
  id: 1, orderNumber: "GC1", parcelReference: "1", awbNumber: "AWB1", bookingStatus: "booked",
  paymentMode: "cod", codAmount: 80, shippingMode: "surface", pickupLocation: "Warehouse",
  packedWeightGrams: 500, customerName: "Asha", address: "12 Road", mobile: "9876543210",
};

test("labels require a confirmed AWB and keep provider data unset", () => {
  const label = renderTestLabel(booked, { printSize: "4x6" });
  assert.equal(label.testOnly, true);
  assert.equal(label.awb, "AWB1");
  assert.equal(label.codAmount, 80);
  assert.equal(label.barcode, "Provider barcode was not supplied.");
  assert.equal(renderTestLabel({ ...booked, awbNumber: "" }).eligible, false);
  assert.equal(renderTestLabel({ ...booked, bookingStatus: "cancelled" }).eligible, false);
  assert.equal(renderTestLabel({ ...booked, bookingStatus: "reconciliation_required" }).eligible, false);
  assert.equal(renderTestLabel({ ...booked, deliveryMethod: "Porter" }).eligible, false);
});

test("a manifest totals mixed payments and rejects unsafe combinations", () => {
  const second = { ...booked, id: 2, orderNumber: "GC2", parcelReference: "1", awbNumber: "AWB2", paymentMode: "prepaid", codAmount: 0 };
  const sameOrder = { ...booked, id: 3, parcelReference: "2", awbNumber: "AWB3", codAmount: 20 };
  const manifest = buildInternalManifest([booked, second, sameOrder], { preparedBy: "Admin", reference: "GC-MF-1" });
  assert.equal(manifest.totalOrders, 2);
  assert.equal(manifest.totalParcels, 3);
  assert.equal(manifest.totalCodAmount, 100);
  assert.equal(manifest.marksDispatched, false);
  assert.equal(manifest.providerManifest, false);
  assert.throws(() => buildInternalManifest([booked, { ...booked, id: 4, awbNumber: "AWB1" }]), /twice/);
  assert.throws(() => buildInternalManifest([booked, { ...second, pickupLocation: "Other" }]), /pickup/);
  assert.throws(() => buildInternalManifest([{ ...booked, activeManifest: true }]), /active handover/);
  assert.throws(() => buildInternalManifest([{ ...booked, orderNumber: "106", awbNumber: "AWB106" }]), { code: "ORDER_106_BLOCKED" });
  assert.throws(() => buildInternalManifest([{ ...booked, orderNumber: "108", awbNumber: "48351010003194" }]), { code: "PROTECTED_LIVE_SHIPMENT" });
});

test("provider label responses are validated without exposing a token", async () => {
  const env = { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" };
  let address = "";
  const ok = await fetchPackingSlip("AWB1", {
    env,
    fetchImpl: async (url) => {
      address = String(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ packages: [{ wbn: "AWB1" }] }) };
    },
  });
  assert.equal(ok.body.packages[0].wbn, "AWB1");
  assert.equal(address.includes("staging-secret"), false);
  await assert.rejects(() => fetchPackingSlip("AWB1", { env, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "not-json" }) }), /invalid/i);
  await assert.rejects(() => fetchPackingSlip("AWB1", { env, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "x".repeat(MAX_LABEL_BYTES + 1) }) }), /too large/i);
  await assert.rejects(() => fetchPackingSlip("AWB1", { env: { ...env, DELHIVERY_ENABLED: "false" }, fetchImpl: async () => { throw new Error("network"); } }), /disabled/i);
});

test("document previews stay local and permission protected", async () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: null }, denied, () => {});
  assert.equal(denied.statusCode, 401);
  const handlers = createDelhiveryAdminHandlers({
    query: async (sql) => sql.includes("delhivery_shipments") ? [booked] : [],
  });
  const labels = { body: null, status() { return this; }, json(body) { this.body = body; return this; } };
  await handlers.labelPreview({ admin: { id: 1, role: "super admin" }, body: { ids: [1], url: "https://evil.example" } }, labels);
  assert.equal(labels.body.message, "A provider URL is not accepted");
  const sqls = [];
  const safe = createDelhiveryAdminHandlers({ query: async (sql) => { sqls.push(sql); return [booked]; } });
  const preview = { body: null, json(body) { this.body = body; }, status() { return this; } };
  await safe.manifestPreview({ admin: { id: 1, role: "super admin", name: "Admin" }, body: { ids: [1] } }, preview);
  assert.equal(preview.body.marksDispatched, false);
  assert.equal(sqls.some((sql) => /\b(update|insert|delete)\b/i.test(sql)), false);
  const sql = fs.readFileSync(new URL("../scripts/delhivery-manifest-migration.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_manifests/);
  assert.equal(/\bALTER TABLE\b/i.test(sql), false);
});
