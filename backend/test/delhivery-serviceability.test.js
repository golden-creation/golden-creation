import assert from "node:assert/strict";
import test from "node:test";
import { pinIsEligible } from "../services/ncr-pins.js";
import { porterAvailability, standardDeliveryCharge } from "../services/payment-policy.js";
import { checkDelhiveryServiceability, clearDelhiveryServiceabilityCache, PINCODE_PATH } from "../services/delhivery-serviceability.js";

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
  });
  const embargoed = (await checkDelhiveryServiceability("122001", { env: env(), fetchImpl })).results[0];
  const temporary = (await checkDelhiveryServiceability("122003", { env: env(), fetchImpl })).results[0];
  assert.equal(embargoed.embargo, true);
  assert.equal(embargoed.serviceable, false);
  assert.equal(temporary.embargo, "unknown");
  assert.equal(temporary.temporaryRestriction, "Containment");
  assert.equal(temporary.serviceable, true);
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

test("NCR COD eligibility and Porter stay independent of Delhivery", () => {
  assert.equal(pinIsEligible("110001"), true);
  assert.equal(pinIsEligible("560087"), false);
  const porter = porterAvailability({ enabled: 1, pin: "122001", pins: "122001,122002" });
  assert.equal(porter.available, true);
  assert.equal(porter.shippingFee, 0);
  assert.equal(standardDeliveryCharge(100), 99);
  assert.equal(standardDeliveryCharge(1500), 0);
});
