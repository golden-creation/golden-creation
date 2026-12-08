import assert from "node:assert/strict";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
    setHeader() { return this; },
  };
}

const disabled = {
  NODE_ENV: "test",
  DELHIVERY_ENABLED: "false",
  DELHIVERY_ENV: "staging",
  DELHIVERY_API_TOKEN: "generic-secret-value",
  DELHIVERY_STAGING_API_TOKEN: "staging-secret-value",
};

test("Delhivery admin tools require the shipping permission and hide credentials", async () => {
  const unauthenticated = response();
  requireShippingAccess({ admin: null }, unauthenticated, () => {});
  assert.equal(unauthenticated.statusCode, 401);
  const denied = response();
  requireShippingAccess({ admin: { id: 4, role: "staff", permissions: ["orders"] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  const handlers = createDelhiveryAdminHandlers({ env: disabled, fetchImpl: () => { throw new Error("network"); } });
  const status = response();
  handlers.status({ admin: { id: 1, role: "super admin" } }, status);
  assert.equal(status.body.enabled, false);
  assert.equal(status.body.tokenConfigured, true);
  assert.equal(JSON.stringify(status.body).includes("staging-secret-value"), false);
  assert.equal(JSON.stringify(status.body).includes("generic-secret-value"), false);
  const service = response();
  await handlers.serviceability({ admin: { id: 1, role: "super admin" }, body: { pin: "110001" } }, service);
  assert.equal(service.body.results[0].errorCode, "DELHIVERY_DISABLED");
  const invalidPin = response();
  await handlers.serviceability({ admin: { id: 1, role: "super admin" }, body: { pin: "abc" } }, invalidPin);
  assert.equal(invalidPin.statusCode, 400);
  assert.match(invalidPin.body.message, /PIN code/);
  assert.equal(service.body.mock, true);
  const quote = response();
  await handlers.quote({ admin: { id: 1, role: "super admin" }, body: { mode: "surface", shipmentType: "reverse", paymentMode: "partial-cod", codDue: 80, originPin: "122001", destinationPin: "110001", chargeableWeightGrams: 500, url: "https://evil.example" } }, quote);
  assert.equal(quote.statusCode, 400);
  const weight = response();
  handlers.weight({ admin: { id: 1, role: "super admin" }, body: { weight: 500, weightUnit: "g", url: "https://evil.example" } }, weight);
  assert.equal(weight.statusCode, 400);
});

test("the admin audit keeps PRD serial separate from barcode", async () => {
  const handlers = createDelhiveryAdminHandlers({
    env: disabled,
    query: async (sql) => sql.includes("product_variants") ? [] : [{ id: 9, name: "=Pen", sku: "SKU-9", barcode: "BC9", weight: null, weightUnit: "", dimensions: "{not-json", brand: "Brand", category: "Cat" }],
  });
  const audit = response();
  await handlers.audit({ query: { page: 1, limit: 25 } }, audit);
  assert.equal(audit.body.rows[0].serialNumber, "PRD-9");
  assert.equal(audit.body.rows[0].barcode, "BC9");
  const csv = response();
  await handlers.audit({ query: { format: "csv" } }, csv);
  assert.match(csv.body, /PRD-9/);
  assert.match(csv.body, /'=Pen/);
});
