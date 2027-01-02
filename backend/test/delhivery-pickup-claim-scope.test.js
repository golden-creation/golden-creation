/**
 * Pickup claim-scope uniqueness: facility + IST pickup date.
 * Isolated MySQL/MariaDB and mocked provider only. No production writes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";

import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_DATE,
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
  DELHIVERY_PICKUP_CONTRACT,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  ISOLATED_FAKE_PICKUP,
  addIstCalendarDays,
  assertPickupFacilityDateClaimScope,
  buildActivePickupFacilityDateKey,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  buildProductionPickupRequestDeps,
  runAdminDelhiveryPickup,
} from "../services/delhivery-admin-pickup-flow.js";
import { FIXTURE_ORDER_TABLES, fixtureOrder, insertFixtureOrder, legacyEligibilityRows } from "./delhivery-pickup-eligibility-fixtures.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const FACILITY = REGISTERED_DELHIVERY_PICKUP_FACILITY;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const claimMigration = path.join(root, "scripts/delhivery-pickup-claim-scope-migration.sql");
const FUTURE_DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const NEXT_DATE = addIstCalendarDays(istPickupCalendarDate(), 2);
const FUTURE_TIME = "13:30:00";
const FUTURE_MANIFEST = "GC-MF-FUTURE-CLAIM";
const FUTURE_SHIPMENT_ID = 44;
const FUTURE_AWB = "48351010009999";

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function fakeEnv() {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-claim",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-claim",
    DELHIVERY_ORIGIN_PIN: "122001",
    DELHIVERY_PICKUP_LOCATION: FACILITY,
    DELHIVERY_TIMEOUT_MS: "10000",
  };
}

function futureBody(overrides = {}) {
  return {
    pickupLocation: FACILITY,
    pickupDate: FUTURE_DATE,
    pickupTime: FUTURE_TIME,
    manifestReference: FUTURE_MANIFEST,
    shipmentIds: [FUTURE_SHIPMENT_ID],
    ...overrides,
  };
}

test("claim uniqueness is facility + IST date; pickup time is not the key", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_CONTRACT.uniqueness, "facility_ist_date");
  assert.deepEqual([...DELHIVERY_PICKUP_CONTRACT.uniquenessFields], ["pickup_location", "pickup_date"]);
  assert.equal(DELHIVERY_PICKUP_CONTRACT.fields.includes("pickup_time"), true);
  assert.equal(
    buildActivePickupFacilityDateKey(FACILITY, FUTURE_DATE),
    `${FACILITY}|${FUTURE_DATE}`
  );
  assert.equal(assertPickupFacilityDateClaimScope({ pickupLocation: FACILITY, pickupDate: FUTURE_DATE }).ok, true);
  assert.equal(assertPickupFacilityDateClaimScope({ pickupLocation: "", pickupDate: FUTURE_DATE }).code, "PICKUP_LOCATION_MISSING");
  assert.equal(assertPickupFacilityDateClaimScope({ pickupLocation: FACILITY, pickupDate: "29-12-2026" }).code, "PICKUP_DATE_INVALID");
  const sql = fs.readFileSync(claimMigration, "utf8");
  assert.match(sql, /active_facility_date_key/);
  assert.match(sql, /uq_delhivery_pickup_active_facility_date/);
  assert.match(sql, /CONCAT\(pickup_location, ''\|'', pickup_date\)/);
  assert.doesNotMatch(sql, /CONCAT\(pickup_location, ''\|'', pickup_date, ''\|'', pickup_time\)/);
  assert.match(sql, /DROP INDEX uq_delhivery_pickup_active_location/);
  assert.doesNotMatch(sql, /DELETE FROM/i);
  assert.doesNotMatch(sql, /UPDATE\s+delhivery_pickup_requests/i);
  assert.match(sql, /PU-1797419946890-1/);
});

function createClaimHarness(overrides = {}) {
  const state = {
    schemaReady: true,
    manifests: [
      { id: 1, manifest_reference: FUTURE_MANIFEST },
      { id: 2, manifest_reference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE },
    ],
    shipments: [{
      id: FUTURE_SHIPMENT_ID,
      order_id: 122,
      order_number: "122",
      awb_number: FUTURE_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
    pickups: [{
      id: 1,
      request_reference: DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
      pickup_location: FACILITY,
      pickup_date: DELHIVERY_AUTHORIZED_PICKUP_DATE,
      pickup_time: "12:00:00",
      expected_package_count: 1,
      manifest_reference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
      provider_reference: null,
      request_status: "reconciliation_required",
      created_by: 1,
    }],
    pickupShipments: [{ pickup_request_id: 1, shipment_id: 4 }],
    pickupAttempts: [],
    nextPickupId: 2,
    ...overrides,
  };

  async function query(sql, params = []) {
    const text = String(sql);
    const eligibility = legacyEligibilityRows(state, text, params);
    if (eligibility) return eligibility;
    if (text.includes("information_schema.COLUMNS")) {
      return state.schemaReady ? [{ columnName: "active_facility_date_key" }] : [];
    }
    if (text.includes("information_schema.STATISTICS")) {
      return state.schemaReady
        ? [{ indexName: "uq_delhivery_pickup_active_facility_date" }]
        : [{ indexName: "uq_delhivery_pickup_active_location" }];
    }
    if (text.includes("FROM delhivery_manifests")) {
      return state.manifests.filter((row) => String(row.manifest_reference) === String(params[0]));
    }
    if (text.includes("FROM delhivery_shipments") && text.includes("id IN")) {
      const ids = params.map(Number);
      return state.shipments
        .filter((row) => ids.includes(Number(row.id)))
        .map((row) => ({
          id: row.id,
          orderId: row.order_id,
          orderNumber: row.order_number,
          awbNumber: row.awb_number,
          bookingStatus: row.booking_status,
          pickupLocation: row.pickup_location,
          parcelReference: row.parcel_reference,
        }));
    }
    if (text.includes("FROM delhivery_pickup_requests") && text.includes("request_status IN")) {
      return state.pickups
        .filter((row) => row.pickup_location === params[0]
          && String(row.pickup_date) === String(params[1])
          && ["requested", "reconciliation_required"].includes(row.request_status))
        .map((row) => ({
          id: row.id,
          requestReference: row.request_reference,
          requestStatus: row.request_status,
          providerReference: row.provider_reference,
          pickupLocation: row.pickup_location,
          pickupDate: row.pickup_date,
        }));
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      const id = state.nextPickupId++;
      state.pickups.push({
        id,
        request_reference: params[0],
        pickup_location: params[1],
        pickup_date: params[2],
        pickup_time: params[3],
        expected_package_count: params[4],
        manifest_reference: params[5],
        provider_reference: params[6],
        request_status: params[7],
        created_by: params[8],
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) {
      state.pickupShipments.push({ pickup_request_id: params[0], shipment_id: params[1] });
      return { insertId: state.pickupShipments.length, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_attempts")) {
      state.pickupAttempts.push({
        pickup_request_id: params[0],
        attempt_status: params[1],
        error_code: params[2],
        created_by: params[3],
      });
      return { insertId: state.pickupAttempts.length, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_pickup_requests")) {
      const row = state.pickups.find((item) => Number(item.id) === Number(params[params.length - 1]));
      if (!row) return { affectedRows: 0 };
      if (text.includes("request_status = 'failed'")) {
        if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
        row.request_status = "failed";
        row.provider_reference = null;
        return { affectedRows: 1 };
      }
      if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
      row.request_status = params[0];
      row.provider_reference = params[1];
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected claim-scope SQL: ${text}`);
  }

  return {
    state,
    query,
    runTransaction: async (work) => work(query),
  };
}

function productionDeps(harness, fetchImpl) {
  return buildProductionPickupRequestDeps({
    env: fakeEnv(),
    query: harness.query,
    runTransaction: harness.runTransaction,
    readConfig: () => ({ pickupLocation: FACILITY }),
    pickupExecutionEnabled: true,
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    providerTransport: fetchImpl,
  });
}

test("held request 1 does not block a later IST date; same date and same-day time remain duplicates", async () => {
  const harness = createClaimHarness();
  let fetchCalls = 0;
  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: `PU-FUTURE-${fetchCalls}` }) };
  });

  const laterDate = await runAdminDelhiveryPickup({ admin: admin(), body: futureBody() }, deps);
  assert.equal(laterDate.httpStatus, 201, laterDate.body?.code || laterDate.body?.message);
  assert.equal(laterDate.body.ok, true);
  assert.equal(harness.state.pickups.length, 2);
  assert.equal(harness.state.pickups[0].request_reference, DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE);
  assert.equal(harness.state.pickups[0].request_status, "reconciliation_required");

  const sameDateDifferentTime = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({ pickupTime: "16:00:00" }),
  }, deps);
  assert.equal(sameDateDifferentTime.httpStatus, 409);
  assert.equal(sameDateDifferentTime.body.code, "PICKUP_DUPLICATE");
  assert.equal(fetchCalls, 1);

  const heldDate = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({
      pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
      pickupTime: "12:00:00",
      manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
    }),
  }, deps);
  assert.equal(heldDate.httpStatus, 409);
  assert.equal(heldDate.body.code, "PICKUP_HISTORICAL_HOLD");
  assert.equal(harness.state.pickups[0].request_status, "reconciliation_required");
  assert.equal(fetchCalls, 1);
});

test("protected orders 106 and 108 stay blocked before any claim write", async () => {
  const held = createClaimHarness({
    shipments: [{
      id: 4,
      order_id: 108,
      order_number: "108",
      awb_number: DELHIVERY_AUTHORIZED_PICKUP_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
  });
  const heldResult = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({
      pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
      manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
      shipmentIds: [4],
    }),
  }, productionDeps(held, async () => {
    throw new Error("provider must not be called for held order 108");
  }));
  assert.equal(heldResult.body.code, "PICKUP_HISTORICAL_HOLD");
  assert.equal(held.state.pickups.length, 1);

  const blocked = createClaimHarness({
    shipments: [{
      id: FUTURE_SHIPMENT_ID,
      order_id: 106,
      order_number: "106",
      awb_number: FUTURE_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
  });
  const blockedResult = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody(),
  }, productionDeps(blocked, async () => {
    throw new Error("provider must not be called for blocked order 106");
  }));
  assert.equal(blockedResult.body.code, "ORDER_106_BLOCKED");
  assert.equal(blocked.state.pickups.length, 1);
});

test("missing claim-scope schema fails closed and concurrent same-day claims dispatch once", async () => {
  const missing = createClaimHarness({ schemaReady: false, pickups: [] });
  const refused = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody(),
  }, productionDeps(missing, async () => {
    throw new Error("provider must not run before claim-scope migration");
  }));
  assert.equal(refused.httpStatus, 409);
  assert.equal(refused.body.code, "PICKUP_ACTIVE_CLAIM_MIGRATION_REQUIRED");
  assert.equal(missing.state.pickups.length, 0);

  const harness = createClaimHarness({ pickups: [] });
  let fetchCalls = 0;
  let chain = Promise.resolve();
  const originalRun = harness.runTransaction;
  harness.runTransaction = (work) => {
    const next = chain.then(() => originalRun(work));
    chain = next.then(() => undefined, () => undefined);
    return next;
  };
  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: "PU-CONCURRENT-DATE" }) };
  });
  const [a, b] = await Promise.all([
    runAdminDelhiveryPickup({ admin: admin(), body: futureBody() }, deps),
    runAdminDelhiveryPickup({ admin: admin(), body: futureBody({ pickupTime: "16:00:00" }) }, deps),
  ]);
  const statuses = [a.httpStatus, b.httpStatus].sort((x, y) => x - y);
  assert.deepEqual(statuses, [201, 409]);
  assert.equal([a.body.code, b.body.code].includes("PICKUP_DUPLICATE"), true);
  assert.equal(fetchCalls, 1);
  assert.equal(harness.state.pickups.length, 1);
});

test("ambiguous provider failure keeps the facility/date claim and does not retry", async () => {
  const harness = createClaimHarness({ pickups: [] });
  let fetchCalls = 0;
  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
  });
  const first = await runAdminDelhiveryPickup({ admin: admin(), body: futureBody() }, deps);
  assert.equal(first.httpStatus, 409);
  assert.equal(first.body.code, "PICKUP_RESPONSE_AMBIGUOUS");
  assert.equal(first.body.requestStatus, "reconciliation_required");
  assert.equal(first.body.retried, false);
  assert.equal(harness.state.pickups[0].request_status, "reconciliation_required");

  const retrySameDay = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({ pickupTime: "16:00:00" }),
  }, deps);
  assert.equal(retrySameDay.body.code, "PICKUP_DUPLICATE");
  assert.equal(fetchCalls, 1);

  const sameShipmentLater = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({ pickupDate: NEXT_DATE }),
  }, deps);
  assert.equal(sameShipmentLater.body.code, "PICKUP_SHIPMENT_ALREADY_CLAIMED");
  assert.equal(fetchCalls, 1);

  harness.state.shipments.push({ ...harness.state.shipments[0], id: 45, order_id: 123, order_number: "123", awb_number: "48351010009123" });
  const laterDay = await runAdminDelhiveryPickup({
    admin: admin(),
    body: futureBody({ pickupDate: NEXT_DATE, shipmentIds: [45] }),
  }, deps);
  assert.equal(laterDay.httpStatus, 409);
  assert.equal(laterDay.body.code, "PICKUP_RESPONSE_AMBIGUOUS");
  assert.equal(fetchCalls, 2);
  assert.equal(harness.state.pickups.length, 2);
});

function isolatedEngineConfigs() {
  const mariaBinDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
  const mariaSecretDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  const mysqlBinDefault = "C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe";
  return [
    {
      name: "MariaDB",
      bin: process.env.GC_MARIADB_BIN || (fs.existsSync(mariaBinDefault) ? mariaBinDefault : ""),
      port: process.env.GC_MARIADB_PORT || "3312",
      user: "root",
      password: process.env.GC_MARIADB_PASSWORD
        || (fs.existsSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault)
          ? fs.readFileSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault, "utf8").trim()
          : ""),
      database: "gc_pickup_claim_maria_itest",
    },
    {
      name: "MySQL",
      bin: process.env.GC_MYSQL_BIN || (fs.existsSync(mysqlBinDefault) ? mysqlBinDefault : ""),
      port: process.env.GC_MYSQL_PORT || "3308",
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_pickup_claim_mysql_itest",
    },
  ];
}

function createSqlClient(engine) {
  const env = { ...process.env };
  if (engine.password) env.MYSQL_PWD = engine.password;
  const args = ["-h", "127.0.0.1", "-P", String(engine.port), "-u", engine.user];
  return {
    runRoot(sql) {
      return spawnSync(engine.bin, [...args, "-e", sql], { encoding: "utf8", env });
    },
    runDb(sql) {
      return spawnSync(engine.bin, [...args, "-D", engine.database, "-N", "-e", sql], { encoding: "utf8", env });
    },
    applyFile(filePath) {
      return spawnSync(engine.bin, [...args, engine.database], {
        input: fs.readFileSync(filePath, "utf8"),
        encoding: "utf8",
        env,
      });
    },
  };
}

async function withIsolatedEngine(t, engine, work) {
  if (!engine.bin || !fs.existsSync(engine.bin)) {
    t.skip(`isolated ${engine.name} client is required`);
    return;
  }
  const client = createSqlClient(engine);
  const reset = client.runRoot(`DROP DATABASE IF EXISTS ${engine.database}; CREATE DATABASE ${engine.database};`);
  if (reset.status !== 0) {
    const detail = `${reset.stderr || ""} ${reset.stdout || ""}`;
    if (/can't connect|10061|2002|2003|refused|Access denied/i.test(detail)) {
      t.skip(`isolated ${engine.name} server is not reachable`);
      return;
    }
    assert.equal(reset.status, 0, detail);
  }
  try {
    await work(client);
  } finally {
    client.runRoot(`DROP DATABASE IF EXISTS ${engine.database};`);
  }
}

function seedLegacyPickupSchema(client) {
  assert.equal(client.runDb(`
    CREATE TABLE delhivery_shipments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      order_id BIGINT UNSIGNED NOT NULL,
      order_number VARCHAR(40) NOT NULL,
      awb_number VARCHAR(40) NULL,
      booking_status VARCHAR(40) NOT NULL,
      pickup_location VARCHAR(120) NOT NULL,
      parcel_reference VARCHAR(40) NULL,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_manifests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      manifest_reference VARCHAR(80) NOT NULL,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_pickup_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      request_reference VARCHAR(80) NOT NULL,
      pickup_location VARCHAR(120) NOT NULL,
      pickup_date DATE NOT NULL,
      pickup_time TIME NOT NULL,
      expected_package_count INT UNSIGNED NOT NULL,
      manifest_reference VARCHAR(80) NULL,
      provider_reference VARCHAR(80) NULL,
      request_status VARCHAR(40) NOT NULL,
      active_location_key VARCHAR(160)
        GENERATED ALWAYS AS (
          CASE WHEN request_status IN ('requested', 'reconciliation_required') THEN pickup_location ELSE NULL END
        ) STORED,
      created_by INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_delhivery_pickup_reference (request_reference),
      UNIQUE KEY uq_delhivery_pickup_active_location (active_location_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_pickup_shipments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      pickup_request_id BIGINT UNSIGNED NOT NULL,
      shipment_id BIGINT UNSIGNED NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_delhivery_pickup_shipment (pickup_request_id, shipment_id),
      CONSTRAINT fk_delhivery_pickup_shipment_request
        FOREIGN KEY (pickup_request_id) REFERENCES delhivery_pickup_requests(id),
      CONSTRAINT fk_delhivery_pickup_shipment
        FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_pickup_attempts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      pickup_request_id BIGINT UNSIGNED NOT NULL,
      attempt_status VARCHAR(40) NOT NULL,
      error_code VARCHAR(80) NULL,
      created_by INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_delhivery_pickup_attempt (pickup_request_id, created_at),
      CONSTRAINT fk_delhivery_pickup_attempt
        FOREIGN KEY (pickup_request_id) REFERENCES delhivery_pickup_requests(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `).status, 0, "legacy pickup schema");
}

function seedHeldClaim(client) {
  assert.equal(client.runDb(`
    INSERT INTO delhivery_shipments
      (id, order_id, order_number, awb_number, booking_status, pickup_location, parcel_reference)
    VALUES
      (4, 108, '108', '${DELHIVERY_AUTHORIZED_PICKUP_AWB}', 'booked', '${FACILITY.replace(/'/g, "''")}', '1'),
      (${FUTURE_SHIPMENT_ID}, 122, '122', '${FUTURE_AWB}', 'booked', '${FACILITY.replace(/'/g, "''")}', '1'),
      (106, 106, '106', '48351010000106', 'booked', '${FACILITY.replace(/'/g, "''")}', '1');
    INSERT INTO delhivery_manifests (id, manifest_reference)
    VALUES (1, '${DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE}'), (2, '${FUTURE_MANIFEST}');
    INSERT INTO delhivery_pickup_requests
      (id, request_reference, pickup_location, pickup_date, pickup_time, expected_package_count,
       manifest_reference, provider_reference, request_status, created_by)
    VALUES
      (1, '${DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE}', '${FACILITY.replace(/'/g, "''")}', '${DELHIVERY_AUTHORIZED_PICKUP_DATE}',
       '12:00:00', 1, '${DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE}', NULL, 'reconciliation_required', 7),
      (9, 'PU-FAILED-HIST', '${FACILITY.replace(/'/g, "''")}', '2026-12-16', '11:00:00', 1,
       'GC-MF-FAILED', NULL, 'failed', 7);
    INSERT INTO delhivery_pickup_shipments (pickup_request_id, shipment_id) VALUES (1, 4);
    INSERT INTO delhivery_pickup_attempts (pickup_request_id, attempt_status, error_code, created_by)
    VALUES (1, 'dispatch_pending', '', 7),
           (1, 'reconciliation_required', 'DELHIVERY_REQUEST_FAILED', 7);
  `).status, 0, "seed held claim");
}

async function seedEligibility(pool) {
  const q = async (sql, params) => (await pool.query(sql, params))[0];
  for (const statement of FIXTURE_ORDER_TABLES.split(";").map((s) => s.trim()).filter(Boolean)) await q(statement);
  await q(`ALTER TABLE delhivery_shipments ADD provider VARCHAR(40) DEFAULT 'delhivery', ADD shipping_mode VARCHAR(20) DEFAULT 'surface',
    ADD payment_mode VARCHAR(20) DEFAULT 'prepaid', ADD cod_amount DECIMAL(12,2) DEFAULT 0, ADD packed_weight_grams INT DEFAULT 250,
    ADD length_cm DECIMAL(10,2) DEFAULT 20, ADD width_cm DECIMAL(10,2) DEFAULT 10, ADD height_cm DECIMAL(10,2) DEFAULT 5,
    ADD provider_status VARCHAR(80) DEFAULT 'UD', ADD shipment_type VARCHAR(20) DEFAULT 'forward'`);
  await q("ALTER TABLE delhivery_manifests ADD pickup_location VARCHAR(120), ADD shipping_mode VARCHAR(20) DEFAULT 'surface', ADD manifest_status VARCHAR(40) DEFAULT 'active'");
  await q("UPDATE delhivery_manifests SET pickup_location = ?", [FACILITY]);
  await q("CREATE TABLE delhivery_booking_attempts (id INT AUTO_INCREMENT PRIMARY KEY, shipment_id BIGINT UNSIGNED, attempt_status VARCHAR(40))");
  await q("CREATE TABLE delhivery_cancellation_operations (id INT AUTO_INCREMENT PRIMARY KEY, shipment_id BIGINT UNSIGNED, operation_status VARCHAR(40))");
  await q("CREATE TABLE delhivery_manifest_entries (id INT AUTO_INCREMENT PRIMARY KEY, manifest_id BIGINT UNSIGNED, shipment_id BIGINT UNSIGNED, entry_status VARCHAR(40))");
  await q("CREATE TABLE delhivery_tracking_events (id INT AUTO_INCREMENT PRIMARY KEY, awb_number VARCHAR(40), raw_status VARCHAR(80), status_type VARCHAR(20), scanned_at VARCHAR(40))");
  for (const [id, order] of [[FUTURE_SHIPMENT_ID, 122], [45, 123], [46, 124]]) {
    const awb = id === FUTURE_SHIPMENT_ID ? FUTURE_AWB : `48351010009${order}`;
    if (id !== FUTURE_SHIPMENT_ID) {
      await q("INSERT INTO delhivery_shipments (id, order_id, order_number, awb_number, booking_status, pickup_location, parcel_reference) VALUES (?, ?, ?, ?, 'booked', ?, '1')", [id, order, String(order), awb, FACILITY]);
    }
    await insertFixtureOrder(q, fixtureOrder(order));
    await q("INSERT INTO delhivery_shipments (id, order_id, order_number, booking_status, pickup_location, parcel_reference) VALUES (?, ?, ?, 'packing_saved', '', 'packing')", [1000 + id, order, String(order)]);
    await q("INSERT INTO delhivery_manifest_entries (manifest_id, shipment_id, entry_status) VALUES (2, ?, 'active')", [id]);
    await q("INSERT INTO delhivery_tracking_events (awb_number, raw_status, status_type, scanned_at) VALUES (?, 'Manifested', 'UD', '2026-12-30T10:00:00')", [awb]);
  }
}

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: claim-scope migration preserves rows, is idempotent, and detects conflicts`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedLegacyPickupSchema(client);
      seedHeldClaim(client);
      const beforeRows = client.runDb("SELECT id, request_reference, pickup_location, pickup_date, pickup_time, request_status, IFNULL(provider_reference,'NULL'), active_location_key FROM delhivery_pickup_requests ORDER BY id");
      const beforeAttempts = client.runDb("SELECT pickup_request_id, attempt_status, error_code FROM delhivery_pickup_attempts ORDER BY id");
      const beforeLinks = client.runDb("SELECT pickup_request_id, shipment_id FROM delhivery_pickup_shipments ORDER BY id");

      const firstApply = client.applyFile(claimMigration);
      assert.equal(firstApply.status, 0, `first claim-scope apply failed: ${firstApply.stderr}`);
      const secondApply = client.applyFile(claimMigration);
      assert.equal(secondApply.status, 0, `second claim-scope apply failed: ${secondApply.stderr}`);

      const afterRows = client.runDb("SELECT id, request_reference, pickup_location, pickup_date, pickup_time, request_status, IFNULL(provider_reference,'NULL'), active_location_key FROM delhivery_pickup_requests ORDER BY id");
      const afterAttempts = client.runDb("SELECT pickup_request_id, attempt_status, error_code FROM delhivery_pickup_attempts ORDER BY id");
      const afterLinks = client.runDb("SELECT pickup_request_id, shipment_id FROM delhivery_pickup_shipments ORDER BY id");
      assert.equal(afterRows.stdout.replace(/\r/g, ""), beforeRows.stdout.replace(/\r/g, ""), "original pickup rows and legacy claim keys preserved");
      assert.equal(afterAttempts.stdout.replace(/\r/g, ""), beforeAttempts.stdout.replace(/\r/g, ""), "attempt history preserved");
      assert.equal(afterLinks.stdout.replace(/\r/g, ""), beforeLinks.stdout.replace(/\r/g, ""), "shipment links preserved");

      const heldKey = client.runDb("SELECT request_status, active_location_key, active_facility_date_key FROM delhivery_pickup_requests WHERE id=1");
      assert.match(heldKey.stdout.replace(/\r/g, ""), /reconciliation_required/);
      assert.match(heldKey.stdout.replace(/\r/g, ""), new RegExp(FACILITY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(heldKey.stdout.replace(/\r/g, ""), new RegExp(`${FACILITY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\|${DELHIVERY_AUTHORIZED_PICKUP_DATE}`));
      const failedKey = client.runDb("SELECT IFNULL(active_facility_date_key,'NULL') FROM delhivery_pickup_requests WHERE id=9");
      assert.equal(failedKey.stdout.replace(/\r/g, "").trim(), "NULL");
      const indexes = client.runDb(`
        SELECT INDEX_NAME FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA='${engine.database}' AND TABLE_NAME='delhivery_pickup_requests'
         GROUP BY INDEX_NAME ORDER BY INDEX_NAME
      `);
      assert.match(indexes.stdout, /uq_delhivery_pickup_active_facility_date/);
      assert.doesNotMatch(indexes.stdout, /uq_delhivery_pickup_active_location/);
    });
  });

  test(`isolated ${engine.name}: migration rejects unknown status and overlapping facility/date claims`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedLegacyPickupSchema(client);
      seedHeldClaim(client);
      assert.equal(client.runDb("UPDATE delhivery_pickup_requests SET request_status='mystery' WHERE id=9").status, 0);
      const unknown = client.applyFile(claimMigration);
      assert.notEqual(unknown.status, 0, "unknown status must fail the migration");

      assert.equal(client.runDb("UPDATE delhivery_pickup_requests SET request_status='failed' WHERE id=9").status, 0);
      assert.equal(client.runDb("ALTER TABLE delhivery_pickup_requests DROP INDEX uq_delhivery_pickup_active_location").status, 0);
      assert.equal(client.runDb(`
        INSERT INTO delhivery_pickup_requests
          (id, request_reference, pickup_location, pickup_date, pickup_time, expected_package_count,
           manifest_reference, provider_reference, request_status, created_by)
        VALUES
          (10, 'PU-OVERLAP-10', '${FACILITY.replace(/'/g, "''")}', '${DELHIVERY_AUTHORIZED_PICKUP_DATE}',
           '16:00:00', 1, '${FUTURE_MANIFEST}', NULL, 'requested', 7)
      `).status, 0);
      const overlap = client.applyFile(claimMigration);
      assert.notEqual(overlap.status, 0, "overlapping facility/date claims must fail the migration");
      const held = client.runDb("SELECT request_reference, request_status FROM delhivery_pickup_requests WHERE id=1");
      assert.match(held.stdout.replace(/\r/g, ""), /PU-1797419946890-1/);
      assert.match(held.stdout.replace(/\r/g, ""), /reconciliation_required/);
    });
  });

  test(`isolated ${engine.name}: future pickup, duplicates, concurrency, holds and ambiguous failures`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedLegacyPickupSchema(client);
      seedHeldClaim(client);
      assert.equal(client.applyFile(claimMigration).status, 0);

      const pool = mysql.createPool({
        allowPublicKeyRetrieval: true,
        host: "127.0.0.1",
        port: Number(engine.port),
        user: engine.user,
        password: engine.password || undefined,
        database: engine.database,
        waitForConnections: true,
        connectionLimit: 4,
      });
      const query = async (sql, params = []) => {
        const [rows] = await pool.execute(sql, params);
        return rows;
      };
      const runTransaction = async (work) => {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const txQuery = async (sql, params = []) => {
            const [rows] = await conn.execute(sql, params);
            return rows;
          };
          const result = await work(txQuery);
          await conn.commit();
          return result;
        } catch (error) {
          await conn.rollback();
          throw error;
        } finally {
          conn.release();
        }
      };

      try {
        await seedEligibility(pool);
        let fetchCalls = 0;
        const deps = buildProductionPickupRequestDeps({
          env: fakeEnv(),
          query,
          runTransaction,
          readConfig: () => ({ pickupLocation: FACILITY }),
          pickupExecutionEnabled: true,
          isolatedFakePickup: ISOLATED_FAKE_PICKUP,
          providerTransport: async () => {
            fetchCalls += 1;
            return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: `PU-ISO-${fetchCalls}` }) };
          },
        });

        const heldOrder = await runAdminDelhiveryPickup({
          admin: admin(),
          body: {
            pickupLocation: FACILITY,
            pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
            pickupTime: "12:00:00",
            manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
            shipmentIds: [4],
          },
        }, deps);
        assert.equal(heldOrder.body.code, "PICKUP_HISTORICAL_HOLD");

        const blocked = await runAdminDelhiveryPickup({
          admin: admin(),
          body: futureBody({ shipmentIds: [106] }),
        }, deps);
        assert.equal(blocked.body.code, "ORDER_106_BLOCKED");
        assert.equal(fetchCalls, 0);

        const future = await runAdminDelhiveryPickup({ admin: admin(), body: futureBody() }, deps);
        assert.equal(future.httpStatus, 201, future.body?.code || future.body?.message);
        assert.equal(fetchCalls, 1);

        const sameDay = await runAdminDelhiveryPickup({
          admin: admin(),
          body: futureBody({ pickupTime: "16:00:00" }),
        }, deps);
        assert.equal(sameDay.httpStatus, 409);
        assert.equal(sameDay.body.code, "PICKUP_DUPLICATE");
        assert.equal(fetchCalls, 1);

        const heldRow = client.runDb("SELECT request_reference, request_status, pickup_date FROM delhivery_pickup_requests WHERE id=1");
        assert.match(heldRow.stdout.replace(/\r/g, ""), /PU-1797419946890-1/);
        assert.match(heldRow.stdout.replace(/\r/g, ""), /reconciliation_required/);

        const concurrentDate = NEXT_DATE;
        const [a, b] = await Promise.all([
          runAdminDelhiveryPickup({
            admin: admin(),
            body: futureBody({ pickupDate: concurrentDate, pickupTime: "11:00:00", shipmentIds: [45] }),
          }, deps),
          runAdminDelhiveryPickup({
            admin: admin(),
            body: futureBody({ pickupDate: concurrentDate, pickupTime: "15:00:00", shipmentIds: [45] }),
          }, deps),
        ]);
        const statuses = [a.httpStatus, b.httpStatus].sort((x, y) => x - y);
        assert.deepEqual(statuses, [201, 409]);
        assert.equal(fetchCalls, 2);

        const ambiguousDeps = {
          ...deps,
          providerTransport: async () => {
            fetchCalls += 1;
            return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
          },
        };
        const ambiguous = await runAdminDelhiveryPickup({
          admin: admin(),
          body: futureBody({ pickupDate: addIstCalendarDays(istPickupCalendarDate(), 3), shipmentIds: [46] }),
        }, ambiguousDeps);
        assert.equal(ambiguous.httpStatus, 409);
        assert.equal(ambiguous.body.code, "PICKUP_RESPONSE_AMBIGUOUS");
        assert.equal(ambiguous.body.retried, false);
        const retryAmbiguous = await runAdminDelhiveryPickup({
          admin: admin(),
          body: futureBody({ pickupDate: addIstCalendarDays(istPickupCalendarDate(), 3), pickupTime: "16:00:00", shipmentIds: [46] }),
        }, ambiguousDeps);
        assert.equal(retryAmbiguous.body.code, "PICKUP_DUPLICATE");
        const ambiguousRow = client.runDb(`SELECT request_status, IFNULL(provider_reference,'NULL') FROM delhivery_pickup_requests WHERE pickup_date='${addIstCalendarDays(istPickupCalendarDate(), 3)}'`);
        assert.match(ambiguousRow.stdout.replace(/\r/g, ""), /reconciliation_required/);
        assert.match(ambiguousRow.stdout.replace(/\r/g, ""), /NULL/);
      } finally {
        await pool.end();
      }
    });
  });
}
