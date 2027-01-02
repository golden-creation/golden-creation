import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import {
  D1_CATALOG_FIXTURE_LOCK,
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
  releaseD1CatalogFixtureLock,
} from "./d1-catalog-fixture.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogFixtureFiles = [
  "product-delete-membership.test.js",
  "product-import-membership.test.js",
  "public-inactive-category.test.js",
  "product-save-atomic.test.js",
  "step41b8e-admin-integration.test.js",
];

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing catalog fixture lock database ${name}`);
}

async function localConnection() {
  const database = isolatedDatabase(process.env.DB_NAME);
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
}

test("catalog fixture tests hold one advisory lock and close the same session", () => {
  for (const file of catalogFixtureFiles) {
    const source = fs.readFileSync(path.join(here, file), "utf8");
    assert.match(source, /acquireD1CatalogFixtureLock/);
    assert.match(source, /closeD1CatalogFixtureConnection/);
    assert.doesNotMatch(source, /INSERT IGNORE/);
  }
  const atomic = fs.readFileSync(path.join(here, "product-save-atomic.test.js"), "utf8");
  assert.match(atomic, /RELEASE_LOCK/);
  assert.match(atomic, /step41_atomic_save_/);
});

test("catalog fixture GET_LOCK and RELEASE_LOCK use the same database session", { timeout: 30000 }, async (t) => {
  let database;
  try {
    database = isolatedDatabase(process.env.DB_NAME);
  } catch {
    t.skip("isolated catalog fixture database is required");
    return;
  }

  const holder = await localConnection();
  const waiter = await localConnection();
  try {
    await acquireD1CatalogFixtureLock(holder);
    const [blocked] = await waiter.query("SELECT GET_LOCK(?, 1) AS locked", [D1_CATALOG_FIXTURE_LOCK]);
    assert.equal(Number(blocked[0]?.locked), 0);
    await releaseD1CatalogFixtureLock(holder);
    const [acquired] = await waiter.query("SELECT GET_LOCK(?, 1) AS locked", [D1_CATALOG_FIXTURE_LOCK]);
    assert.equal(Number(acquired[0]?.locked), 1);
    await waiter.query("SELECT RELEASE_LOCK(?)", [D1_CATALOG_FIXTURE_LOCK]);
    assert.equal(database, isolatedDatabase(process.env.DB_NAME));
  } finally {
    await closeD1CatalogFixtureConnection(holder);
    await waiter.end().catch(() => {});
  }
});

test("parallel catalog fixture files exit cleanly on an isolated database", { timeout: 180000 }, async (t) => {
  try {
    isolatedDatabase(process.env.DB_NAME);
  } catch {
    t.skip("isolated catalog fixture database is required");
    return;
  }

  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawn(
    process.execPath,
    [
      "--test",
      "test/product-delete-membership.test.js",
      "test/product-import-membership.test.js",
      "test/public-inactive-category.test.js",
      "test/product-save-atomic.test.js",
    ],
    {
      cwd: path.join(here, ".."),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  const code = await new Promise((resolve, reject) => {
    const killer = setTimeout(() => {
      child.kill();
      reject(new Error(`catalog fixture tests hung\n${output}`));
    }, 170000);
    child.on("exit", (status) => {
      clearTimeout(killer);
      resolve(status);
    });
  });

  assert.equal(code, 0, output);
  assert.match(output, /# fail 0/);
  assert.match(output, /STEP 41-D1 Product.delete rolls back memberships when orders protect the product/);
  assert.match(output, /STEP 41-B8E forced membership failure rolls back create and update/);
});
