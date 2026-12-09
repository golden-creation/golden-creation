import assert from "node:assert/strict";
import test from "node:test";
import { standardDeliveryCharge } from "../services/payment-policy.js";
import { auditCsv, shippingDataIssues } from "../services/shipping-data-audit.js";
import { normalizeShippingCharge, quoteDelhiveryParcels, quoteDelhiveryShipping, SHIPPING_CHARGE_PATH } from "../services/delhivery-shipping-cost.js";

function env(overrides = {}) {
  return {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "staging-only-token",
    DELHIVERY_PRODUCTION_API_TOKEN: "production-only-token",
    DELHIVERY_ORIGIN_PIN: "122011",
    ...overrides,
  };
}

function charge(overrides = {}) {
  return [{ charge_DL: 100, gross_amount: 100, total_amount: 118, tax_data: { CGST: 9, SGST: 9 }, zone: "D", charged_weight: 500, ...overrides }];
}

function fetchFor(body, status = 200) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

const base = {
  mode: "surface",
  shipmentType: "forward",
  paymentMode: "prepaid",
  originPin: "122001",
  destinationPin: "110001",
  chargeableWeightGrams: 500,
  destinationState: "DL",
  customerShippingCharge: 99,
};

test("surface, express, prepaid, COD, and partial COD use documented parameters", async () => {
  const { calls, fetchImpl } = fetchFor(charge());
  const prepaid = await quoteDelhiveryShipping(base, { env: env(), fetchImpl });
  const express = await quoteDelhiveryShipping({ ...base, mode: "express", destinationPin: "560087", destinationState: "KA" }, { env: env(), fetchImpl });
  const cod = await quoteDelhiveryShipping({ ...base, paymentMode: "cod", codDue: 1500 }, { env: env(), fetchImpl });
  const partial = await quoteDelhiveryShipping({ ...base, paymentMode: "partial-cod", codDue: 250 }, { env: env(), fetchImpl });
  assert.equal(calls[0].pathname, SHIPPING_CHARGE_PATH);
  assert.equal(calls[0].searchParams.get("md"), "S");
  assert.equal(calls[0].searchParams.get("o_pin"), "122011");
  assert.equal(calls[1].searchParams.get("md"), "E");
  assert.equal(calls[2].searchParams.get("pt"), "COD");
  assert.equal(calls[3].searchParams.get("pt"), "COD");
  assert.equal(calls[3].search.includes("250"), false);
  assert.equal(partial.codDue, 250);
  assert.equal(prepaid.totalAmount, 118);
  assert.equal(prepaid.gst, 18);
  assert.equal(prepaid.difference, null);
  assert.equal(prepaid.authorizesCustomerCharge, false);
  assert.equal(express.zone, "D");
  assert.equal(express.state, "KA");
  assert.equal(cod.codCharge, "unknown");
});

test("provider total is not increased by GST and missing breakdown stays unknown", async () => {
  const { fetchImpl } = fetchFor([{ gross_amount: 100, total_amount: 118, tax_data: { IGST: 18 } }]);
  const quote = await quoteDelhiveryShipping(base, { env: env(), fetchImpl });
  assert.equal(quote.totalAmount, 118);
  assert.equal(quote.fuelSurcharge, "unknown");
  assert.equal(quote.lmSurcharge, "unknown");
  assert.equal(quote.peakSurcharge, "unknown");
  const inconsistent = await quoteDelhiveryShipping(base, { env: env(), fetchImpl: fetchFor([{ gross_amount: 10, total_amount: 50, tax_data: { IGST: 1 } }]).fetchImpl });
  assert.equal(inconsistent.ok, true);
  assert.equal(inconsistent.inconsistent, true);
  assert.equal(inconsistent.totalAmount, 50);
});

test("RTO is one request and an unsupported shipment type makes no request", async () => {
  const { calls, fetchImpl } = fetchFor(charge({ charge_RTO: 200, total_amount: 200, gross_amount: 200, tax_data: {} }));
  const rto = await quoteDelhiveryShipping({ ...base, shipmentType: "rto" }, { env: env(), fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get("ss"), "RTO");
  assert.equal(rto.totalAmount, 200);
  let called = false;
  const unsupported = await quoteDelhiveryShipping({ ...base, shipmentType: "pickup-request" }, { env: env(), fetchImpl: () => { called = true; } });
  assert.equal(called, false);
  assert.equal(unsupported.ok, false);
});

test("failures do not become zero or 129 and parcels are not combined", async () => {
  for (const [status, code] of [[401, "DELHIVERY_UNAUTHORIZED"], [503, "DELHIVERY_UNAVAILABLE"], [429, "DELHIVERY_RATE_LIMITED"]]) {
    const quote = await quoteDelhiveryShipping(base, { env: env(), fetchImpl: async () => new Response("{}", { status }) });
    assert.equal(quote.ok, false);
    assert.equal(quote.totalAmount, null);
    assert.equal(quote.errorCode, code);
  }
  const timeout = await quoteDelhiveryShipping(base, {
    env: env({ DELHIVERY_TIMEOUT_MS: "1000" }),
    fetchImpl: (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
  });
  assert.equal(timeout.errorCode, "DELHIVERY_TIMEOUT");
  assert.equal(timeout.totalAmount, null);
  const empty = await quoteDelhiveryShipping(base, { env: env(), fetchImpl: async () => new Response("[]", { status: 200 }) });
  assert.equal(empty.totalAmount, null);
  const quotes = await quoteDelhiveryParcels([
    { ...base, chargeableWeightGrams: 500 },
    { ...base, chargeableWeightGrams: 1000 },
  ], { env: env(), fetchImpl: async (url) => new Response(JSON.stringify(charge({ charged_weight: url.searchParams.get("cgm") })), { status: 200 }) });
  assert.deepEqual(quotes.quotes.map((quote) => quote.requestedChargeableWeightGrams), [500, 1000]);
  assert.equal(quotes.combinedChargeableWeightGrams, null);
  assert.equal(quotes.combinedTotalAmount, null);
});

test("missing weight, invalid divisor, disabled integration, and production stay off the network", async () => {
  let calls = 0;
  const fetchImpl = () => { calls += 1; throw new Error("fetch called"); };
  const missing = await quoteDelhiveryShipping({ ...base, chargeableWeightGrams: undefined, parcel: { items: [{ weight: null, quantity: 1 }] } }, { env: env(), fetchImpl });
  const divisor = await quoteDelhiveryShipping({ ...base, chargeableWeightGrams: undefined, parcel: { items: [{ weight: 100, weightUnit: "g", quantity: 1 }], packagingWeight: 10, packedDimensions: { length: 10, width: 10, height: 10, unit: "cm" }, divisor: 0 } }, { env: env(), fetchImpl });
  const disabled = await quoteDelhiveryShipping(base, { env: env({ DELHIVERY_ENABLED: "false" }), fetchImpl });
  const production = await quoteDelhiveryShipping(base, { env: env({ NODE_ENV: "test", NODE_TEST_CONTEXT: "1", DELHIVERY_ENV: "production" }), fetchImpl });
  assert.equal(missing.ok, false);
  assert.equal(divisor.ok, false);
  assert.equal(disabled.errorCode, "DELHIVERY_DISABLED");
  assert.equal(production.errorCode, "DELHIVERY_PRODUCTION_BLOCKED");
  assert.equal(calls, 0);
  assert.equal(standardDeliveryCharge(100), 99);
  const override = await quoteDelhiveryShipping({ ...base, originPin: "122003" }, { env: env(), fetchImpl: async (url) => { calls += 1; return new Response(JSON.stringify(charge()), { status: 200 }); } });
  assert.equal(override.originPin, "122011");
  const bulky = await quoteDelhiveryShipping({ ...base, parcel: { packedDimensions: { length: 40, width: 30, height: 20, unit: "cm" } } }, { env: env(), fetchImpl });
  assert.equal(bulky.errorCode, "VOLUMETRIC_DIVISOR_INVALID");
  const missingOrigin = await quoteDelhiveryShipping(base, { env: env({ DELHIVERY_ORIGIN_PIN: "" }), fetchImpl });
  assert.equal(missingOrigin.errorCode, "DELHIVERY_ORIGIN_PIN_INVALID");
  assert.equal(calls, 1);
});

test("unknown destination state is preserved and product issues export without estimates", () => {
  const issues = shippingDataIssues({ weight: null, weightUnit: "", dimensions: { length: -1, width: 1, height: 1, unit: "cm" } });
  assert.equal(issues.includes("missing weight"), true);
  assert.equal(issues.includes("invalid length"), true);
  const csv = auditCsv([{ productId: 7, barcode: "=barcode", sku: "SKU", productName: "Pen", brand: "Brand", category: "Cat", weight: "", weightUnit: "stone", dimensions: null, issues: ["unsupported weight unit"] }]);
  assert.match(csv, /PRD-7/);
  assert.match(csv, /'=barcode/);
  const spaced = auditCsv([{ productId: 8, barcode: "\t=barcode", sku: " =sku", productName: "\r@name", brand: " +brand", category: "Cat", weight: "", weightUnit: "g", dimensions: null, issues: ["missing dimensions"] }]);
  assert.match(spaced, /'\t=barcode/);
  assert.match(spaced, /' =sku/);
  assert.match(spaced, /'\r@name/);
  assert.match(spaced, /' \+brand/);
  assert.equal(csv.includes("500"), false);
});

function portalQuote(mode, status) {
  return {
    total_amount: 129,
    gross_amount: 0,
    charged_weight: 500,
    divisor: mode === "express" ? 5000 : 4000,
    zone: mode === "express" ? "C" : "C2",
    status,
    wt_sop_type: "max",
    wt_rule_id: null,
    charge_COD: 0,
    charge_CCOD: 0,
    charge_RTO: 0,
    charge_DTO: 0,
    tax_data: { CGST: 0, SGST: 0 },
  };
}

test("six staging portal responses stay non-commercial and a real total can still be 129", () => {
  for (const [mode, status] of [["surface", "Delivered"], ["express", "Delivered"], ["surface", "RTO"], ["express", "RTO"]]) {
    const quote = normalizeShippingCharge(portalQuote(mode, status), { ...base, mode, environment: "staging", configuredDivisor: mode === "express" ? 5000 : 4000 });
    assert.equal(quote.nonCommercial, true);
    assert.equal(quote.authorizesCustomerCharge, false);
    assert.equal(quote.authorizesShipment, false);
    assert.equal(quote.codChargeState, "zero");
    assert.equal(quote.rtoChargeState, "zero");
    assert.equal(quote.providerTotal, 129);
  }
  const missingTax = normalizeShippingCharge({ ...portalQuote("surface", "Delivered"), tax_data: undefined }, { ...base, environment: "staging", configuredDivisor: 4000 });
  assert.equal(missingTax.gstState, "missing");
  assert.equal(missingTax.nonCommercial, true);
  const production = normalizeShippingCharge({ ...charge()[0], total_amount: 129, gross_amount: 111, tax_data: { IGST: 18 }, divisor: 4500 }, { ...base, environment: "production", configuredDivisor: 4500 });
  assert.equal(production.nonCommercial, false);
  assert.equal(production.commercial, true);
  assert.equal(production.totalAmount, 129);
  const mismatch = normalizeShippingCharge({ ...charge()[0], divisor: 4000 }, { ...base, environment: "production", configuredDivisor: 5000 });
  assert.equal(mismatch.divisorMismatch, true);
  assert.equal(mismatch.authorizesCustomerCharge, false);
  const absentCod = normalizeShippingCharge(charge()[0], { ...base, environment: "production", configuredDivisor: 5000 });
  assert.equal(absentCod.codChargeState, "missing");
  assert.equal(absentCod.ccodChargeState, "missing");
});
