import assert from "node:assert/strict";
import test from "node:test";
import { pinIsEligible } from "../services/ncr-pins.js";
import { porterAvailability, standardDeliveryCharge } from "../services/payment-policy.js";
import { checkDelhiveryServiceability, checkoutDestinationState, classifyOptionalProviderField, classifyServiceabilityRemarks, clearDelhiveryServiceabilityCache, PINCODE_PATH } from "../services/delhivery-serviceability.js";
import { evaluateCheckoutDeliveryPolicy } from "../services/checkout-pin-serviceability.js";

function env(overrides = {}) {
  return {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "staging-only-token",
    DELHIVERY_PRODUCTION_API_TOKEN: "production-only-token",
    DELHIVERY_SERVICEABILITY_CACHE_MS: "60000",
    DELHIVERY_SERVICEABILITY_CACHE_MAX: "10",
    ...overrides,
  };
}

function postal(pin, fields = {}) {
  return { delivery_codes: [{ postal_code: { pin, pre_paid: "Y", cod: "Y", pickup: "Y", is_oda: "N", district: "Test", state_code: "TS", ...fields } }] };
}

function fetchFor(payloads) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const pin = url.searchParams.get("filter_codes");
    const payload = payloads[pin];
    if (payload instanceof Error) throw payload;
    if (typeof payload === "function") return payload();
    return new Response(JSON.stringify(payload ?? { delivery_codes: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

test("a valid PIN is checked and an invalid PIN makes no request", async () => {
  clearDelhiveryServiceabilityCache();
  const { calls, fetchImpl } = fetchFor({ 110001: postal(110001, { city: "Delhi", district: "New Delhi", state_code: "DL" }) });
  const result = await checkDelhiveryServiceability("110001", { env: env(), fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, PINCODE_PATH);
  assert.equal(result.results[0].pin, "110001");
  assert.equal(result.results[0].city, "Delhi");
  assert.equal(result.results[0].state, "DL");
  assert.equal(result.results[0].authorizesShipment, false);
  await assert.rejects(() => checkDelhiveryServiceability("12200", { env: env(), fetchImpl }), { code: "DELHIVERY_PIN_INVALID" });
  assert.equal(calls.length, 1);
});

test("prepaid, COD, pickup, and ODA flags follow documented fields", async () => {
  clearDelhiveryServiceabilityCache();
  const { fetchImpl } = fetchFor({ 560087: postal(560087, { city: "Bengaluru", district: "Bengaluru", state_code: "KA", pre_paid: "Y", cod: "N", pickup: "N", is_oda: "Y" }) });
  const [row] = (await checkDelhiveryServiceability("560087", { env: env(), fetchImpl })).results;
  assert.equal(row.prepaid, true);
  assert.equal(row.cod, false);
  assert.equal(row.pickup, false);
  assert.equal(row.reversePickup, "unknown");
  assert.equal(row.oda, true);
  assert.equal(row.city, "Bengaluru");
});

test("a missing provider row is not serviceable and does not invent flags", async () => {
  clearDelhiveryServiceabilityCache();
  const { fetchImpl } = fetchFor({ 999999: { delivery_codes: [] } });
  const [row] = (await checkDelhiveryServiceability("999999", { env: env(), fetchImpl })).results;
  assert.equal(row.found, false);
  assert.equal(row.serviceable, false);
  assert.equal(row.prepaid, "unknown");
  assert.equal(row.embargo, "unknown");
});

test("an explicit embargo field stays separate from a temporary zone", async () => {
  clearDelhiveryServiceabilityCache();
  const { fetchImpl } = fetchFor({
    122001: postal(122001, { embargo: "Y", pre_paid: "N", cod: "N", pickup: "N" }),
    122003: postal(122003, { covid_zone: "Containment" }),
    122004: postal(122004, { embargo: "N" }),
  });
  const embargoed = (await checkDelhiveryServiceability("122001", { env: env(), fetchImpl })).results[0];
  const temporary = (await checkDelhiveryServiceability("122003", { env: env(), fetchImpl })).results[0];
  const cleared = (await checkDelhiveryServiceability("122004", { env: env(), fetchImpl })).results[0];
  assert.equal(embargoed.embargo, true);
  assert.equal(embargoed.embargoState, "explicit");
  assert.equal(embargoed.serviceable, false);
  assert.equal(temporary.embargo, "unknown");
  assert.equal(temporary.temporaryRestriction, "Containment");
  assert.equal(temporary.serviceable, true);
  assert.equal(cleared.embargo, false);
  assert.equal(cleared.embargoState, "explicit");
});

test("missing flags stay unknown", async () => {
  clearDelhiveryServiceabilityCache();
  const { fetchImpl } = fetchFor({ 110001: { delivery_codes: [{ postal_code: { pin: 110001 } }] } });
  const [row] = (await checkDelhiveryServiceability("110001", { env: env(), fetchImpl })).results;
  assert.equal(row.prepaid, "unknown");
  assert.equal(row.cod, "unknown");
  assert.equal(row.pickup, "unknown");
  assert.equal(row.serviceable, "unknown");
  assert.equal(row.city, "unknown");
  assert.equal(row.embargo, "unknown");
});

test("multiple PINs are requested one at a time", async () => {
  clearDelhiveryServiceabilityCache();
  const { calls, fetchImpl } = fetchFor({ 110001: postal(110001), 560087: postal(560087) });
  const result = await checkDelhiveryServiceability(["110001", "560087"], { env: env(), fetchImpl });
  assert.deepEqual(calls.map((url) => url.searchParams.get("filter_codes")), ["110001", "560087"]);
  assert.equal(result.results.length, 2);
});

test("empty, malformed, unauthorized, timeout, rate limit, and outage responses are not serviceable", async () => {
  clearDelhiveryServiceabilityCache();
  const cases = [
    ["110001", () => new Response("", { status: 200 })],
    ["110002", () => new Response("not-json", { status: 200 })],
    ["110003", () => new Response("{}", { status: 401 })],
    ["110004", (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))],
    ["110005", () => new Response("{}", { status: 429 })],
    ["110006", () => new Response("{}", { status: 503 })],
  ];
  for (const [pin, responder] of cases) {
    let calls = 0;
    const fetchImpl = async (url, options) => {
      calls += 1;
      return responder(url, options);
    };
    const [row] = (await checkDelhiveryServiceability(pin, { env: env({ DELHIVERY_TIMEOUT_MS: "1000" }), fetchImpl })).results;
    assert.equal(row.ok, false, pin);
    assert.equal(row.serviceable, "unknown", pin);
    assert.equal(row.authorizesShipment, false);
    assert.ok(calls >= 1);
  }
});

test("cache hits expire, respect the maximum size, and a fresh check bypasses the cache", async () => {
  clearDelhiveryServiceabilityCache();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify(postal(110001)), { status: 200 });
  };
  let clock = 1_000;
  const settings = env({ DELHIVERY_SERVICEABILITY_CACHE_MS: "1000", DELHIVERY_SERVICEABILITY_CACHE_MAX: "1" });
  const first = await checkDelhiveryServiceability("110001", { env: settings, fetchImpl, now: () => clock });
  const second = await checkDelhiveryServiceability("110001", { env: settings, fetchImpl, now: () => clock + 10 });
  assert.equal(first.results[0].fromCache, false);
  assert.equal(second.results[0].fromCache, true);
  assert.equal(calls, 1);
  const expired = await checkDelhiveryServiceability("110001", { env: settings, fetchImpl, now: () => clock + 2000 });
  assert.equal(expired.results[0].fromCache, false);
  assert.equal(calls, 2);
  await checkDelhiveryServiceability("560087", { env: settings, fetchImpl: async () => new Response(JSON.stringify(postal(560087)), { status: 200 }), now: () => clock + 2000 });
  const refreshed = await checkDelhiveryServiceability("110001", { env: settings, fetchImpl, now: () => clock + 2000, fresh: true });
  assert.equal(refreshed.results[0].fromCache, false);
  assert.equal(refreshed.results[0].authorizesShipment, false);
});

test("staging and production cache entries stay separate", async () => {
  clearDelhiveryServiceabilityCache();
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(options.headers.Authorization);
    return new Response(JSON.stringify(postal(110001)), { status: 200 });
  };
  await checkDelhiveryServiceability("110001", { env: env(), fetchImpl });
  const [row] = (await checkDelhiveryServiceability("110001", {
    env: env({ NODE_ENV: "test", NODE_TEST_CONTEXT: "1", DELHIVERY_ENV: "production" }),
    fetchImpl,
  })).results;
  assert.equal(row.ok, false);
  assert.equal(row.errorCode, "DELHIVERY_PRODUCTION_BLOCKED");
  assert.equal(row.serviceable, "unknown");
  assert.equal(seen.length, 1);
  assert.equal(seen[0], "Token staging-only-token");
});

test("a disabled integration makes no serviceability request", async () => {
  clearDelhiveryServiceabilityCache();
  let called = false;
  const [row] = (await checkDelhiveryServiceability("110001", {
    env: env({ DELHIVERY_ENABLED: "false" }),
    fetchImpl: () => { called = true; throw new Error("fetch called"); },
  })).results;
  assert.equal(called, false);
  assert.equal(row.errorCode, "DELHIVERY_DISABLED");
  assert.equal(row.serviceable, "unknown");
});

test("remarks states stay distinct and do not authorize shipment", async () => {
  clearDelhiveryServiceabilityCache();
  assert.equal(classifyServiceabilityRemarks({}).remarksState, "missing");
  assert.equal(classifyServiceabilityRemarks({ remarks: null }).remarksState, "null");
  assert.equal(classifyServiceabilityRemarks({ remarks: 1 }).remarksState, "malformed");
  assert.equal(classifyServiceabilityRemarks({ remarks: "" }).remarksState, "blank");
  assert.equal(classifyServiceabilityRemarks({ remarks: "Embargo" }).remarksIndicateEmbargo, true);
  const { fetchImpl } = fetchFor({
    110001: postal(110001, { remarks: "", embargo: "N", covid_zone: "N" }),
    110002: postal(110002, { remarks: "Embargo", embargo: "N", covid_zone: "G" }),
    110003: postal(110003, { covid_zone: "G" }),
  });
  const blank = (await checkDelhiveryServiceability("110001", { env: env(), fetchImpl })).results[0];
  const embargo = (await checkDelhiveryServiceability("110002", { env: env(), fetchImpl })).results[0];
  const unresolved = (await checkDelhiveryServiceability("110003", { env: env(), fetchImpl })).results[0];
  assert.equal(blank.remarksState, "blank");
  assert.equal(blank.remarksIndicateServiceable, true);
  assert.equal(blank.authorizesShipment, false);
  assert.equal(embargo.remarksState, "nonblank");
  assert.equal(embargo.remarksIndicateEmbargo, true);
  assert.equal(embargo.authorizesShipment, false);
  assert.equal(unresolved.remarksState, "missing");
  assert.equal(unresolved.temporaryRestriction, "G");
  assert.equal(unresolved.embargo, "unknown");
  assert.equal(unresolved.authorizesShipment, false);
});

test("captured production fields keep missing embargo and undocumented G", async () => {
  clearDelhiveryServiceabilityCache();
  assert.equal(classifyOptionalProviderField({}, "embargo").state, "missing");
  assert.equal(classifyOptionalProviderField({ embargo: null }, "embargo").state, "null");
  assert.equal(classifyOptionalProviderField({ embargo: "N" }, "embargo").polarity, "negative");
  assert.equal(classifyOptionalProviderField({ embargo: "Y" }, "embargo").polarity, "positive");
  assert.equal(classifyOptionalProviderField({ embargo: { blocked: true } }, "embargo").state, "malformed");
  assert.equal(classifyOptionalProviderField({ covid_zone: "G" }, "covid_zone").state, "unknown");
  assert.equal(classifyOptionalProviderField({ covid_zone: "G" }, "covid_zone").value, "G");
  assert.equal(classifyOptionalProviderField({}, "covid_zone").state, "missing");
  assert.equal(classifyOptionalProviderField({ covid_zone: null }, "covid_zone").state, "null");
  const captured = {
    delivery_codes: [{
      postal_code: {
        pin: "110001",
        pre_paid: "Y",
        cod: "Y",
        pickup: "Y",
        covid_zone: "G",
        remarks: "",
      },
    }],
  };
  const { fetchImpl } = fetchFor({ 110001: captured });
  const [row] = (await checkDelhiveryServiceability("110001", {
    env: env(),
    fetchImpl,
    fresh: true,
    now: () => Date.parse("2026-12-13T05:11:30.245Z"),
  })).results;
  assert.equal(row.pin, "110001");
  assert.equal(row.remarksState, "blank");
  assert.equal(row.remarksIndicateServiceable, true);
  assert.equal(row.embargo, "unknown");
  assert.equal(row.embargoState, "missing");
  assert.equal(row.covidZone, "G");
  assert.equal(row.temporaryRestriction, "G");
  assert.equal(row.authorizesShipment, false);
  assert.equal(row.fromCache, false);
  assert.equal(row.checkedAt, "2026-12-13T05:11:30.245Z");
});

test("B34DC documented PIN serviceability stays separate from shipment authorization", async () => {
  clearDelhiveryServiceabilityCache();
  const captured = {
    delivery_codes: [{
      postal_code: {
        pin: "122011",
        pre_paid: "Y",
        cod: "Y",
        pickup: "Y",
        remarks: "",
        covid_zone: "G",
        is_oda: "N",
        inc: "unavailable",
      },
    }],
  };
  const { fetchImpl } = fetchFor({
    122011: captured,
    110001: { delivery_codes: [] },
    110002: postal(110002, { remarks: "Embargo" }),
    110003: postal(110003, {}),
    110004: postal(110004, { remarks: null }),
    110005: postal(110005, { remarks: 1 }),
    110006: postal(110006, { remarks: "Hold" }),
    110007: postal(110007, { remarks: "", embargo: "Y" }),
    110008: postal(110008, { pin: "110009", remarks: "" }),
    110010: postal(110010, { remarks: "", pre_paid: "N", cod: "Y" }),
  });
  const checkedAt = "2026-12-13T07:11:46.308Z";
  const [row] = (await checkDelhiveryServiceability("122011", {
    env: env(),
    fetchImpl,
    fresh: true,
    now: () => Date.parse(checkedAt),
  })).results;
  assert.equal(row.pin, "122011");
  assert.equal(row.remarksState, "blank");
  assert.equal(row.documentedPinServiceable, true);
  assert.equal(row.documentedPinDecision, "serviceable");
  assert.equal(row.covidZone, "G");
  assert.equal(row.covidZoneDocumented, false);
  assert.equal(row.restrictionMetadataUnresolved, true);
  assert.equal(row.embargoState, "missing");
  assert.equal(row.incPresent, true);
  assert.equal(row.authorizesShipment, false);
  assert.equal(row.fromCache, false);
  assert.equal(row.checkedAt, checkedAt);
  const empty = (await checkDelhiveryServiceability("110001", { env: env(), fetchImpl, fresh: true })).results[0];
  assert.equal(empty.found, false);
  assert.equal(empty.documentedPinServiceable, false);
  assert.equal(empty.pinServiceabilityCode, "SERVICEABILITY_NSZ");
  assert.equal((await checkDelhiveryServiceability("110002", { env: env(), fetchImpl, fresh: true })).results[0].pinServiceabilityCode, "SERVICEABILITY_EMBARGO");
  assert.equal((await checkDelhiveryServiceability("110003", { env: env(), fetchImpl, fresh: true })).results[0].documentedPinDecision, "unresolved");
  assert.equal((await checkDelhiveryServiceability("110004", { env: env(), fetchImpl, fresh: true })).results[0].remarksState, "null");
  assert.equal((await checkDelhiveryServiceability("110005", { env: env(), fetchImpl, fresh: true })).results[0].remarksState, "malformed");
  assert.equal((await checkDelhiveryServiceability("110006", { env: env(), fetchImpl, fresh: true })).results[0].documentedPinServiceable, false);
  assert.equal((await checkDelhiveryServiceability("110007", { env: env(), fetchImpl, fresh: true })).results[0].documentedPinServiceable, false);
  const mismatch = (await checkDelhiveryServiceability("110008", { env: env(), fetchImpl, fresh: true })).results[0];
  assert.equal(mismatch.found, false);
  assert.equal(mismatch.authorizesShipment, false);
  assert.equal((await checkDelhiveryServiceability("110010", { env: env(), fetchImpl, fresh: true })).results[0].prepaid, false);
});

test("checkout policy keeps NCR COD, serviceability, route, and rate separate", () => {
  const serviceable = checkoutDestinationState({
    found: true,
    prepaid: true,
    cod: true,
    embargo: false,
    documentedPinDecision: "serviceable",
    restrictionMetadataUnresolved: false,
    covidZone: null,
  });
  assert.equal(serviceable.state, "serviceable");
  const undocumented = checkoutDestinationState({
    found: true,
    prepaid: true,
    documentedPinDecision: "serviceable",
    restrictionMetadataUnresolved: true,
    covidZone: "G",
  });
  assert.equal(undocumented.state, "serviceable");
  assert.equal(undocumented.covidZoneUnrestricted, false);
  const undocumentedWithoutRemarks = checkoutDestinationState({
    found: true,
    prepaid: true,
    documentedPinDecision: "unresolved",
    restrictionMetadataUnresolved: true,
    covidZone: "G",
  });
  assert.equal(undocumentedWithoutRemarks.state, "unresolved");
  assert.equal(undocumentedWithoutRemarks.covidZoneUnrestricted, false);
  const ncr = evaluateCheckoutDeliveryPolicy({
    pin: "110001",
    eligiblePins: "110001",
    evidence: { found: true, prepaid: true, cod: true, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(ncr.fullCodAllowed, true);
  assert.equal(ncr.providerCodServiceability.verified, true);
  assert.equal(ncr.shippingRate.provesServiceability, false);
  const ncrWithoutProviderCod = evaluateCheckoutDeliveryPolicy({
    pin: "110001",
    eligiblePins: "110001",
    evidence: { found: true, prepaid: true, cod: false, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(ncrWithoutProviderCod.prepaidAllowed, true);
  assert.equal(ncrWithoutProviderCod.fullCodAllowed, false);
  assert.equal(ncrWithoutProviderCod.partialCodAllowed, false);
  const outside = evaluateCheckoutDeliveryPolicy({
    pin: "560001",
    eligiblePins: "110001",
    evidence: { found: true, prepaid: true, cod: true, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(outside.prepaidAllowed, true);
  assert.equal(outside.fullCodAllowed, false);
  assert.equal(outside.partialCodAllowed, false);
  const quotedOnly = evaluateCheckoutDeliveryPolicy({
    pin: "110001",
    eligiblePins: "110001",
    evidence: { found: true, prepaid: true, documentedPinDecision: "unresolved", restrictionMetadataUnresolved: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(quotedOnly.deliveryAvailable, false);
  assert.equal(quotedOnly.shippingRate.available, true);
});

test("NCR COD eligibility and Porter stay independent of Delhivery", () => {
  assert.equal(pinIsEligible("110001"), true);
  assert.equal(pinIsEligible("560087"), false);
  const porter = porterAvailability({ enabled: 1, pin: "122001", pins: "122001,122002" });
  assert.equal(porter.available, true);
  assert.equal(porter.shippingFee, 0);
  assert.equal(standardDeliveryCharge(100), 99);
  assert.equal(standardDeliveryCharge(1500), 0);
});
