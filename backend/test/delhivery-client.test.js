import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_PRODUCTION_ORIGIN,
  DELHIVERY_STAGING_ORIGIN,
  delhiveryRequest,
  describeDelhiveryConfig,
  readDelhiveryConfig,
  redactDelhiverySecrets,
} from "../services/delhivery-client.js";

const token = "staging-token-value";

function stagingEnv(overrides = {}) {
  return {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: token,
    DELHIVERY_PRODUCTION_API_TOKEN: "production-token-value",
    DELHIVERY_TIMEOUT_MS: "1000",
    ...overrides,
  };
}

test("Delhivery is disabled by default", () => {
  const config = readDelhiveryConfig({});
  assert.equal(config.enabled, false);
  assert.equal(describeDelhiveryConfig(config).tokenConfigured, false);
  assert.equal(describeDelhiveryConfig(config).environment, "unset");
});

test("a missing Delhivery token is rejected without a live request", async () => {
  const env = stagingEnv({ DELHIVERY_STAGING_API_TOKEN: "", DELHIVERY_API_TOKEN: "" });
  await assert.rejects(
    () => delhiveryRequest({ env, path: "/api/v1/packages/json/", fetchImpl: () => { throw new Error("fetch called"); } }),
    { code: "DELHIVERY_TOKEN_MISSING", message: "Delhivery API token is missing." }
  );
});

test("an invalid Delhivery environment is rejected", async () => {
  await assert.rejects(
    () => delhiveryRequest({ env: stagingEnv({ DELHIVERY_ENV: "live" }), path: "/api/v1/packages/json/", fetchImpl: () => { throw new Error("fetch called"); } }),
    { code: "DELHIVERY_ENV_INVALID" }
  );
});

test("an unapproved Delhivery host is rejected", async () => {
  await assert.rejects(
    () => delhiveryRequest({
      env: stagingEnv({ DELHIVERY_STAGING_BASE_URL: "https://evil.example/api" }),
      path: "/api/v1/packages/json/",
      fetchImpl: () => { throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_HOST_INVALID" }
  );
  await assert.rejects(
    () => delhiveryRequest({
      env: stagingEnv({ DELHIVERY_STAGING_BASE_URL: "http://staging-express.delhivery.com" }),
      path: "/api/v1/packages/json/",
      fetchImpl: () => { throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_HOST_INVALID" }
  );
});

test("staging and production credentials stay on their own hosts", async () => {
  let called = "";
  const fetchImpl = async (url, options) => {
    called = `${url.origin} ${options.headers.Authorization}`;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  await delhiveryRequest({ env: stagingEnv(), path: "/api/v1/packages/json/", query: { waybill: "1" }, fetchImpl });
  assert.equal(called, `${DELHIVERY_STAGING_ORIGIN} Token ${token}`);
  assert.equal(readDelhiveryConfig(stagingEnv()).token, token);

  const production = readDelhiveryConfig({
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_API_TOKEN: "production-token-value",
    DELHIVERY_STAGING_API_TOKEN: token,
  });
  assert.equal(production.token, "production-token-value");
  assert.equal(production.baseUrl, "");
  const resolved = new URL(DELHIVERY_PRODUCTION_ORIGIN);
  assert.equal(resolved.hostname, "track.delhivery.com");
});

test("an unauthorized Delhivery response does not reveal the token", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: token }), { status: 401, headers: { "content-type": "application/json" } });
  await assert.rejects(
    () => delhiveryRequest({ env: stagingEnv(), path: "/api/v1/packages/json/", fetchImpl }),
    (error) => error.code === "DELHIVERY_UNAUTHORIZED" && !error.message.includes(token)
  );
});

test("a Delhivery timeout is reported without the token", async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      reject(error);
    });
  });
  await assert.rejects(
    () => delhiveryRequest({ env: stagingEnv({ DELHIVERY_TIMEOUT_MS: "1000" }), path: "/api/v1/packages/json/", fetchImpl }),
    { code: "DELHIVERY_TIMEOUT", message: "Delhivery request timed out." }
  );
});

test("an invalid Delhivery response is rejected", async () => {
  const fetchImpl = async () => new Response("not-json", { status: 200, headers: { "content-type": "text/plain" } });
  await assert.rejects(
    () => delhiveryRequest({ env: stagingEnv(), path: "/api/v1/packages/json/", fetchImpl }),
    { code: "DELHIVERY_INVALID_RESPONSE" }
  );
});

test("credential text is redacted", () => {
  const redacted = redactDelhiverySecrets(`Authorization: Token ${token} failed with ${token}`, [token]);
  assert.equal(redacted.includes(token), false);
  assert.match(redacted, /\[redacted\]/);
});

test("production requests are blocked during automated tests", async () => {
  let called = false;
  await assert.rejects(
    () => delhiveryRequest({
      env: {
        NODE_ENV: "test",
        NODE_TEST_CONTEXT: "1",
        DELHIVERY_ENABLED: "true",
        DELHIVERY_ENV: "production",
        DELHIVERY_PRODUCTION_API_TOKEN: "production-token-value",
        DELHIVERY_PRODUCTION_BASE_URL: DELHIVERY_PRODUCTION_ORIGIN,
      },
      path: "/api/cmu/create.json",
      method: "POST",
      body: { shipments: [] },
      fetchImpl: () => { called = true; throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_PRODUCTION_BLOCKED" }
  );
  assert.equal(called, false);
});

test("each environment uses only its own token", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(`${url.origin} ${options.headers.Authorization}`);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const shared = {
    DELHIVERY_ENABLED: "true",
    DELHIVERY_API_TOKEN: "generic-token-value",
    DELHIVERY_STAGING_API_TOKEN: "staging-only-token",
    DELHIVERY_PRODUCTION_API_TOKEN: "production-only-token",
    DELHIVERY_TIMEOUT_MS: "1000",
  };
  await delhiveryRequest({ env: { ...shared, NODE_ENV: "development", DELHIVERY_ENV: "staging" }, path: "/api/v1/packages/json/", fetchImpl });
  await assert.rejects(
    () => delhiveryRequest({
      env: { ...shared, NODE_ENV: "production", NODE_TEST_CONTEXT: "1", DELHIVERY_ENV: "production" },
      path: "/api/v1/packages/json/",
      fetchImpl,
    }),
    { code: "DELHIVERY_PRODUCTION_BLOCKED" }
  );
  const production = readDelhiveryConfig({ ...shared, NODE_ENV: "production", DELHIVERY_ENV: "production" });
  assert.equal(production.token, "production-only-token");
  assert.equal(seen.length, 1);
  assert.equal(seen[0], `${DELHIVERY_STAGING_ORIGIN} Token staging-only-token`);
  assert.equal(seen[0].includes("generic-token-value"), false);
  assert.equal(seen[0].includes("production-only-token"), false);
  assert.equal(production.legacyTokenConfigured, true);
  assert.equal(production.warnings[0].includes("generic-token-value"), false);
});

test("a generic token is never sent when the environment token is missing", async () => {
  let called = false;
  await assert.rejects(
    () => delhiveryRequest({
      env: stagingEnv({ DELHIVERY_STAGING_API_TOKEN: "", DELHIVERY_API_TOKEN: "production-token-value" }),
      path: "/api/v1/packages/json/",
      fetchImpl: () => { called = true; throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_TOKEN_MISSING" }
  );
  await assert.rejects(
    () => delhiveryRequest({
      env: { NODE_ENV: "production", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "production", DELHIVERY_API_TOKEN: "staging-token-value" },
      path: "/api/v1/packages/json/",
      fetchImpl: () => { called = true; throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_TOKEN_MISSING" }
  );
  assert.equal(called, false);
});

test("the same token for staging and production is rejected before a request", async () => {
  let called = false;
  await assert.rejects(
    () => delhiveryRequest({
      env: stagingEnv({ DELHIVERY_STAGING_API_TOKEN: "same-token-value", DELHIVERY_PRODUCTION_API_TOKEN: "same-token-value" }),
      path: "/api/v1/packages/json/",
      fetchImpl: () => { called = true; throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_TOKEN_DUPLICATED" }
  );
  assert.equal(called, false);
});

test("a disabled integration makes no network request", async () => {
  let called = false;
  await assert.rejects(
    () => delhiveryRequest({
      env: stagingEnv({ DELHIVERY_ENABLED: "false" }),
      path: "/api/v1/packages/json/",
      fetchImpl: () => { called = true; throw new Error("fetch called"); },
    }),
    { code: "DELHIVERY_DISABLED" }
  );
  assert.equal(called, false);
});

test("write requests are not retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
  };
  await assert.rejects(
    () => delhiveryRequest({ env: stagingEnv(), path: "/api/cmu/create.json", method: "POST", body: {}, fetchImpl }),
    { code: "DELHIVERY_REQUEST_FAILED" }
  );
  assert.equal(calls, 1);
});
