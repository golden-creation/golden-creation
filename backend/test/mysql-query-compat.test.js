import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { EventEmitter } from "events";
import { fileURLToPath, pathToFileURL } from "url";

import { queryMysql } from "../services/mysql-query.js";
import {
  acquireCatalogMigrationLock,
  assertCatalogWritesFrozenForMigration,
  readCatalogWriteFreezeState,
  releaseCatalogMigrationLock,
  writeCatalogWriteFreezeState,
} from "../services/catalog-write-freeze.service.js";
import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

const PromiseConnection = (
  await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/mysql2/lib/promise/connection.js")).href)
).default;
const Mysql2Query = (
  await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/mysql2/lib/commands/query.js")).href)
).default;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrateSource = fs.readFileSync(
  path.join(__dirname, "../scripts/product-categories-production-migrate.js"),
  "utf8"
);
const freezeCliSource = fs.readFileSync(path.join(__dirname, "../scripts/catalog-write-freeze.js"), "utf8");
const schemaSource = fs.readFileSync(path.join(__dirname, "../scripts/product-categories-b8-schema.js"), "utf8");
const helperSource = fs.readFileSync(path.join(__dirname, "../services/mysql-query.js"), "utf8");

function createCallbackConnection(handler) {
  const calls = [];
  return {
    calls,
    query(sql, values, callback) {
      calls.push({ sql, values });
      queueMicrotask(() => {
        try {
          const results = handler(sql, values);
          callback(null, results);
        } catch (error) {
          callback(error);
        }
      });
      return { sql };
    },
  };
}

function createPromiseConnection(handler) {
  const calls = [];
  return {
    calls,
    query(sql, values) {
      calls.push({ sql, values });
      return Promise.resolve().then(() => {
        const results = handler(sql, values);
        return [results, []];
      });
    },
  };
}

function freezeStore(initial = null) {
  let settingValue = initial;
  return {
    get value() {
      return settingValue;
    },
    handle(sql, values) {
      if (/SELECT setting_value FROM store_settings/i.test(sql)) {
        return settingValue == null ? [] : [{ setting_value: settingValue }];
      }
      if (/INSERT INTO store_settings/i.test(sql)) {
        settingValue = values[1];
        return { affectedRows: 1, insertId: 1 };
      }
      if (/UPDATE store_settings/i.test(sql)) {
        if (settingValue !== values[2]) {
          return { affectedRows: 0 };
        }
        settingValue = values[0];
        return { affectedRows: 1 };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

test("STEP 41-D6C13 query helper executes callback SQL exactly once", async () => {
  const connection = createCallbackConnection(() => [{ id: 1 }, { id: 2 }]);
  const rows = await queryMysql(connection, "SELECT id FROM products", []);
  assert.equal(connection.calls.length, 1);
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
});

test("STEP 41-D6C13 query helper executes Promise SQL exactly once", async () => {
  const connection = createPromiseConnection(() => [{ id: 7 }]);
  const rows = await queryMysql(connection, "SELECT id FROM products", []);
  assert.equal(connection.calls.length, 1);
  assert.deepEqual(rows, [{ id: 7 }]);
});

test("STEP 41-D6C14 helper follows the real mysql2 Promise connection API", async () => {
  class FakeCore extends EventEmitter {
    constructor() {
      super();
      this.config = { trace: false };
      this.calls = 0;
    }
    query(sql, params, cb) {
      this.calls += 1;
      if (typeof params === "function") {
        cb = params;
      }
      queueMicrotask(() => cb(null, [{ ok: 1, sql }], [{ name: "ok" }]));
    }
  }

  const core = new FakeCore();
  const connection = new PromiseConnection(core, Promise);
  let callbackCalled = false;
  const raw = connection.query("SELECT 1", [], () => {
    callbackCalled = true;
  });
  assert.equal(typeof raw.then, "function");
  const tuple = await raw;
  assert.equal(tuple.length, 2);
  assert.deepEqual(tuple[0], [{ ok: 1, sql: "SELECT 1" }]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(callbackCalled, false);

  const rows = await queryMysql(connection, "SELECT 1", []);
  assert.deepEqual(rows, [{ ok: 1, sql: "SELECT 1" }]);
  assert.equal(core.calls, 2);

  await assert.rejects(
    async () => connection.query("SELECT 1", () => {}),
    /Callback function is not available with promise clients/
  );
});

test("STEP 41-D6C14 helper ignores mysql2 callback Query thenables and runs SQL once", async () => {
  const connection = {
    calls: 0,
    query(sql, values, callback) {
      this.calls += 1;
      const command = new Mysql2Query({ sql }, callback);
      queueMicrotask(() => callback(null, [{ id: 9 }], []));
      return command;
    },
  };

  const rows = await queryMysql(connection, "SELECT id FROM products", []);
  assert.equal(connection.calls, 1);
  assert.deepEqual(rows, [{ id: 9 }]);
});

test("STEP 41-D6C13 query helper surfaces callback and Promise errors", async () => {
  const callbackConnection = createCallbackConnection(() => {
    const error = new Error("callback boom");
    error.code = "ER_BAD_FIELD_ERROR";
    throw error;
  });
  await assert.rejects(() => queryMysql(callbackConnection, "SELECT missing FROM products"), /callback boom/);
  assert.equal(callbackConnection.calls.length, 1);

  const promiseConnection = {
    calls: [],
    query(sql, values) {
      this.calls.push({ sql, values });
      const error = new Error("promise boom");
      error.code = "ER_BAD_FIELD_ERROR";
      return Promise.reject(error);
    },
  };
  await assert.rejects(() => queryMysql(promiseConnection, "SELECT missing FROM products"), /promise boom/);
  assert.equal(promiseConnection.calls.length, 1);
});

test("STEP 41-D6C13 freeze read and write work on Promise connections", async () => {
  const store = freezeStore();
  const connection = createPromiseConnection((sql, values) => store.handle(sql, values));

  const written = await writeCatalogWriteFreezeState(
    {
      frozen: true,
      drained: true,
      migrationLock: false,
      reason: "promise freeze",
    },
    connection
  );
  assert.equal(written.frozen, true);
  assert.equal(written.drained, true);
  assert.equal(connection.calls.length, 1);

  const read = await readCatalogWriteFreezeState(connection);
  assert.equal(read.frozen, true);
  assert.equal(read.drained, true);
  assert.equal(read.migrationLock, false);
  assert.equal(connection.calls.length, 2);
});

test("STEP 41-D6C13 freeze read and write work on callback connections", async () => {
  const store = freezeStore();
  const connection = createCallbackConnection((sql, values) => store.handle(sql, values));

  await writeCatalogWriteFreezeState(
    {
      frozen: true,
      drained: false,
      migrationLock: false,
      reason: "callback freeze",
    },
    connection
  );
  const read = await readCatalogWriteFreezeState(connection);
  assert.equal(read.frozen, true);
  assert.equal(read.drained, false);
  assert.equal(connection.calls.length, 2);
});

test("STEP 41-D6C13 migration refuses an already-active lock and can acquire then release", async () => {
  const store = freezeStore(
    JSON.stringify({
      frozen: true,
      drained: true,
      migrationLock: true,
      migrationLockId: "owner-a",
      reason: "already locked",
    })
  );
  const locked = createPromiseConnection((sql, values) => store.handle(sql, values));
  await assert.rejects(
    () => assertCatalogWritesFrozenForMigration(locked),
    /migration lock is already active/
  );
  await assert.rejects(
    () => acquireCatalogMigrationLock(locked),
    /migration lock is already active/
  );
  const stillLocked = await readCatalogWriteFreezeState(locked);
  assert.equal(stillLocked.migrationLockId, "owner-a");

  const openStore = freezeStore(
    JSON.stringify({
      frozen: true,
      drained: true,
      migrationLock: false,
      reason: "drained",
    })
  );
  const connection = createPromiseConnection((sql, values) => openStore.handle(sql, values));
  const ready = await assertCatalogWritesFrozenForMigration(connection);
  assert.equal(ready.migrationLock, false);

  const acquired = await acquireCatalogMigrationLock(connection);
  assert.equal(acquired.migrationLock, true);
  assert.ok(acquired.migrationLockId);

  await assert.rejects(
    () => acquireCatalogMigrationLock(connection),
    /migration lock is already active/
  );
  const held = await readCatalogWriteFreezeState(connection);
  assert.equal(held.migrationLockId, acquired.migrationLockId);

  await assert.rejects(
    () => releaseCatalogMigrationLock(connection, "other-owner"),
    /owned by another process/
  );
  const stillHeld = await readCatalogWriteFreezeState(connection);
  assert.equal(stillHeld.migrationLock, true);
  assert.equal(stillHeld.migrationLockId, acquired.migrationLockId);

  const released = await releaseCatalogMigrationLock(connection, acquired.migrationLockId);
  assert.equal(released.frozen, true);
  assert.equal(released.migrationLock, false);
});

test("STEP 41-D6C13 schema helper executes each callback query exactly once", async () => {
  const connection = createCallbackConnection((sql) => {
    if (/CREATE TABLE IF NOT EXISTS/i.test(sql)) return { affectedRows: 0 };
    if (/LEFT JOIN/i.test(sql)) return [];
    if (/INSERT INTO/i.test(sql)) return { affectedRows: 1 };
    if (/COUNT\(\*\) AS memberships/i.test(sql)) return [{ memberships: 1 }];
    if (/COUNT\(\*\) AS primaries/i.test(sql)) return [{ primaries: 1 }];
    throw new Error(`unexpected SQL: ${sql}`);
  });

  const result = await applyProductCategoriesMigration(connection, {
    productsTable: "products",
    categoriesTable: "categories",
    membershipTable: "product_categories",
    withForeignKeys: false,
  });
  assert.equal(connection.calls.length, 5);
  assert.equal(result.memberships, 1);
  assert.equal(result.primaries, 1);
});

test("STEP 41-D6C13 schema helper completes on a Promise connection", async () => {
  const connection = createPromiseConnection((sql) => {
    if (/CREATE TABLE IF NOT EXISTS/i.test(sql)) return { affectedRows: 0 };
    if (/LEFT JOIN/i.test(sql)) return [];
    if (/INSERT INTO/i.test(sql)) return { affectedRows: 1 };
    if (/COUNT\(\*\) AS memberships/i.test(sql)) return [{ memberships: 2 }];
    if (/COUNT\(\*\) AS primaries/i.test(sql)) return [{ primaries: 2 }];
    throw new Error(`unexpected SQL: ${sql}`);
  });

  const result = await applyProductCategoriesMigration(connection, { withForeignKeys: false });
  assert.equal(connection.calls.length, 5);
  assert.equal(result.memberships, 2);
  assert.equal(result.primaries, 2);
});

test("STEP 41-D6C13 migration logs bounded progress and closes the connection", () => {
  assert.match(helperSource, /connection\.query\(sql, values, \(error, results\)/);
  assert.doesNotMatch(schemaSource, /connection\.query\(sql, values\);\s*if \(result && typeof result\.then/);
  assert.match(schemaSource, /queryMysql/);
  assert.match(migrateSource, /assertCatalogWritesFrozenForMigration/);
  assert.match(migrateSource, /acquireCatalogMigrationLock/);
  assert.match(migrateSource, /releaseCatalogMigrationLock/);
  assert.match(migrateSource, /progress\("connected"\)/);
  assert.match(migrateSource, /progress\("lock_acquired"\)/);
  assert.match(migrateSource, /progress\("lock_released"\)/);
  assert.match(migrateSource, /migration_progress=\$\{step\}/);
  assert.match(migrateSource, /connection\.end\(\)/);
  assert.match(migrateSource, /process\.exit\(0\)/);
  assert.match(migrateSource, /lockId/);
  assert.match(freezeCliSource, /db\.end/);
  assert.match(freezeCliSource, /process\.exit\(0\)/);
});
