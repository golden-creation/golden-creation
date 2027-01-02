/**
 * Isolated MySQL/MariaDB checks for dynamic homepage product lists.
 * Uses disposable schemas only. Never assigns production products.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";

import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";
import {
  isolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ASSIGNED_COUNT = 12;
const PRESERVED_COUNT = 5;
const SECTION_KEYS = ["bestsellers", "writing", "desk", "art"];
const SECTION_SLUGS = {
  bestsellers: "our-bestsellers",
  writing: "homepage-writing-essentials",
  desk: "homepage-desk-supplies",
  art: "homepage-art-craft-picks",
};
const SECTION_CATEGORY = {
  bestsellers: 440,
  writing: 440,
  desk: 16,
  art: 429,
};

function isolatedEngineConfigs() {
  const mariaSecretDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  return [
    {
      name: "MariaDB",
      port: Number(process.env.GC_MARIADB_PORT || 3312),
      password: process.env.GC_MARIADB_PASSWORD
        || (fs.existsSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault)
          ? fs.readFileSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault, "utf8").trim()
          : ""),
      database: "gc_homepage_maria_itest",
    },
    {
      name: "MySQL",
      port: Number(process.env.GC_MYSQL_PORT || 3308),
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_homepage_mysql_itest",
    },
  ];
}

function refuseUnsafeDatabase(name) {
  const database = String(name || "").trim();
  if (!database.endsWith("_itest") || database === "goldencreation_db" || database === "goldencreation_local") {
    throw new Error(`Refusing homepage fixture database ${database}`);
  }
  return database;
}

async function connectRoot(engine) {
  return mysql.createConnection({
    host: "127.0.0.1",
    port: engine.port,
    user: "root",
    password: engine.password || undefined,
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });
}

function spawnLogged(command, args, options) {
  const child = spawn(command, args, options);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  return {
    child,
    readOutput: () => output,
    wait: (timeoutMs, label) =>
      new Promise((resolve, reject) => {
        const killer = setTimeout(() => {
          child.kill();
          reject(new Error(`${label} hung\n${output}`));
        }, timeoutMs);
        child.on("exit", (code) => {
          clearTimeout(killer);
          resolve(code);
        });
      }),
  };
}

async function initSchema(engine) {
  const spawned = spawnLogged(process.execPath, [path.join(here, "../scripts/ensure-admin-modules-schema.js")], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      ALLOW_DATA_SEED: "no",
      SCHEMA_INIT_TIMEOUT_MS: "180000",
      GC_ISOLATED_TEST: "false",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(engine.port),
      DB_USER: "root",
      DB_PASSWORD: engine.password || "",
      DB_NAME: engine.database,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const status = await spawned.wait(190000, `${engine.name} schema initialization`);
  if (status !== 0) {
    throw new Error(`${engine.name} schema initialization failed\n${spawned.readOutput()}`);
  }
}

async function seedCategoriesAndProducts(connection) {
  await connection.query(
    `INSERT INTO categories (id, name, slug, status)
     VALUES
       (3, 'Mechanical Pencil', 'mechanical-pencil', 'Active'),
       (16, 'Table Accessories for Office', 'table-accessories-for-office', 'Active'),
       (71, 'Pencil', 'pencil', 'Active'),
       (429, 'Art & Craft', 'art-craft', 'Active'),
       (440, 'Branded Pen', 'branded-pen', 'Active')
     ON DUPLICATE KEY UPDATE status = 'Active'`
  );

  const productIds = {};
  for (const key of SECTION_KEYS) {
    productIds[key] = [];
    for (let index = 1; index <= ASSIGNED_COUNT + 2; index += 1) {
      const sku = `HP-${key.toUpperCase()}-${String(index).padStart(2, "0")}`;
      const name = `${key} fixture ${String(index).padStart(2, "0")}`;
      const [result] = await connection.query(
        `INSERT INTO products (name, sku, slug, price, image, category_id, stock_quantity, status)
         VALUES (?, ?, ?, 199, '', ?, 25, 'Active')`,
        [name, sku, sku.toLowerCase(), SECTION_CATEGORY[key]]
      );
      productIds[key].push(Number(result.insertId));
    }
  }
  return productIds;
}

async function seedPreservedMembership(connection, productIds) {
  for (const key of SECTION_KEYS) {
    const slug = SECTION_SLUGS[key];
    const [existing] = await connection.query("SELECT id FROM collections WHERE slug = ? LIMIT 1", [slug]);
    let collectionId = existing[0]?.id;
    if (!collectionId) {
      const [inserted] = await connection.query(
        `INSERT INTO collections (name, slug, type, description, status)
         VALUES (?, ?, 'manual', 'Homepage fixture', 'Active')`,
        [key, slug]
      );
      collectionId = inserted.insertId;
    }
    await connection.query("DELETE FROM collection_products WHERE collection_id = ?", [collectionId]);
    const preserved = productIds[key].slice(0, PRESERVED_COUNT);
    await connection.query(
      "INSERT INTO collection_products (collection_id, product_id, sort_order, pinned) VALUES ?",
      [preserved.map((id, index) => [collectionId, id, index + 1, 0])]
    );
  }
}

function writeIsolatedEnv(engine) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-homepage-itest-"));
  const file = path.join(dir, ".env.gc-homepage-isolated");
  fs.writeFileSync(
    file,
    [
      "GC_ISOLATED_TEST=true",
      "PORT=5001",
      "NODE_ENV=development",
      "DB_HOST=127.0.0.1",
      `DB_PORT=${engine.port}`,
      "DB_USER=root",
      `DB_PASSWORD=${engine.password || ""}`,
      `DB_NAME=${engine.database}`,
      "RUN_STARTUP_JOBS=false",
      "ALLOW_DATA_SEED=no",
      "MAILER_CLOUD_ENABLED=false",
      "NIMBUS_SMS_ENABLED=false",
      "RAZORPAY_KEY_ID=",
      "RAZORPAY_KEY_SECRET=",
      "RAZORPAY_WEBHOOK_SECRET=",
      "JWT_SECRET=gc-homepage-isolated-jwt",
      "HOMEPAGE_SECTION_AUTO_SEED=",
    ].join("\n") + "\n"
  );
  return file;
}

async function runServiceWorkflow(engine, envFile) {
  const script = `
    import assert from "node:assert/strict";
    import {
      getAllHomepageSectionsAdminConfig,
      getAllHomepageSectionsPublicConfig,
      saveHomepageSectionAdminConfig,
    } from "./services/homepage-sections.service.js";

    const assigned = ${JSON.stringify({})};
    const connection = await (await import("mysql2/promise")).default.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      allowPublicKeyRetrieval: true,
    });
    for (const key of ${JSON.stringify(SECTION_KEYS)}) {
      const [rows] = await connection.query(
        "SELECT id FROM products WHERE sku LIKE ? ORDER BY sku ASC",
        ["HP-" + key.toUpperCase() + "-%"]
      );
      assigned[key] = rows.map((row) => Number(row.id));
    }
    await connection.end();

    const before = await getAllHomepageSectionsAdminConfig();
    for (const key of ${JSON.stringify(SECTION_KEYS)}) {
      assert.deepEqual(before.sections[key].productIds, assigned[key].slice(0, ${PRESERVED_COUNT}));
      assert.equal(before.sections[key].slots.length, ${PRESERVED_COUNT});
    }

    for (const key of ${JSON.stringify(SECTION_KEYS)}) {
      const saved = await saveHomepageSectionAdminConfig(key, {
        visible: true,
        productIds: assigned[key].slice(0, ${ASSIGNED_COUNT}),
        browseCategoryIds: key === "bestsellers" ? [] : key === "writing" ? [440, 71, 3] : key === "desk" ? [16] : [429],
        browseCollectionSlug: key === "bestsellers" ? "our-bestsellers" : null,
      });
      assert.deepEqual(saved.productIds, assigned[key].slice(0, ${ASSIGNED_COUNT}));
      assert.equal(saved.slots.length, ${ASSIGNED_COUNT});
      assert.equal(saved.slotCount, ${ASSIGNED_COUNT});
    }

    const afterAdmin = await getAllHomepageSectionsAdminConfig();
    const afterPublic = await getAllHomepageSectionsPublicConfig();
    for (const key of ${JSON.stringify(SECTION_KEYS)}) {
      assert.deepEqual(afterAdmin.sections[key].productIds, assigned[key].slice(0, ${ASSIGNED_COUNT}));
      assert.equal(afterPublic.sections[key].visible, true);
      assert.deepEqual(
        afterPublic.sections[key].products.map((product) => Number(product.id)),
        assigned[key].slice(0, ${ASSIGNED_COUNT})
      );
    }
    assert.equal(afterPublic.sections.bestsellers.browseUrl.includes("our-bestsellers") || afterPublic.sections.bestsellers.browseCollectionSlug === "our-bestsellers", true);
    console.log("homepage_isolated_service_ok");
    process.exit(0);
  `;
  const spawned = spawnLogged(process.execPath, ["--input-type=module", "-e", script], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      NODE_TEST_CONTEXT: "1",
      GC_ISOLATED_TEST: "true",
      DOTENV_CONFIG_PATH: envFile,
      PORT: "5001",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(engine.port),
      DB_USER: "root",
      DB_PASSWORD: engine.password || "",
      DB_NAME: engine.database,
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
      JWT_SECRET: "gc-homepage-isolated-jwt",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const status = await spawned.wait(60000, `${engine.name} homepage service workflow`);
  if (status !== 0 || !spawned.readOutput().includes("homepage_isolated_service_ok")) {
    throw new Error(`${engine.name} homepage service workflow failed\n${spawned.readOutput()}`);
  }
}

async function assertPublicHttp(engine, envFile) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(here, ".."),
    env: isolatedServerEnv({
      NODE_ENV: "development",
      GC_ISOLATED_TEST: "false",
      PORT: "5001",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(engine.port),
      DB_USER: "root",
      DB_PASSWORD: engine.password || "",
      DB_NAME: engine.database,
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
      JWT_SECRET: "gc-homepage-isolated-jwt",
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  try {
    const boundPort = await waitForListenPort(child, () => output);
    assert.equal(boundPort, 5001);
    await waitForOwnedHealth(child, boundPort);
    const response = await fetch("http://127.0.0.1:5001/api/homepage/sections");
    const payload = await response.json();
    assert.equal(response.status, 200, payload.message || "homepage sections failed");
    for (const key of SECTION_KEYS) {
      assert.equal(payload.sections[key].products.length, ASSIGNED_COUNT);
      assert.equal(payload.sections[key].visible, true);
    }
    assert.match(String(payload.sections.bestsellers.browseCollectionSlug || payload.sections.bestsellers.browseUrl || ""), /our-bestsellers/);
  } finally {
    await stopIsolatedApi(child, 5001);
  }
  void envFile;
}

async function withIsolatedEngine(t, engine, work) {
  refuseUnsafeDatabase(engine.database);
  let root;
  try {
    root = await connectRoot(engine);
  } catch {
    t.skip(`isolated ${engine.name} server is not reachable`);
    return;
  }
  await root.query(`DROP DATABASE IF EXISTS \`${engine.database}\``);
  await root.query(`CREATE DATABASE \`${engine.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.end();

  const connection = await mysql.createConnection({
    host: "127.0.0.1",
    port: engine.port,
    user: "root",
    password: engine.password || undefined,
    database: engine.database,
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });
  const envFile = writeIsolatedEnv(engine);
  try {
    await initSchema(engine);
    await applyProductCategoriesMigration(connection);
    const productIds = await seedCategoriesAndProducts(connection);
    await seedPreservedMembership(connection, productIds);
    await work({ connection, productIds, envFile });
  } finally {
    await connection.end().catch(() => {});
    const cleanup = await connectRoot(engine);
    await cleanup.query(`DROP DATABASE IF EXISTS \`${engine.database}\``);
    await cleanup.end();
    fs.rmSync(path.dirname(envFile), { recursive: true, force: true });
  }
}

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name} homepage sections keep existing products and save 12 per section`, { timeout: 240000 }, async (t) => {
    await withIsolatedEngine(t, engine, async ({ envFile }) => {
      await runServiceWorkflow(engine, envFile);
      await assertPublicHttp(engine, envFile);
    });
  });
}
