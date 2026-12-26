import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import mysql from "mysql2/promise";

import { loadConfiguration } from "../config/load-env.js";
import { isolatedTestFailures } from "../config/runtime-safety.js";
import {
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
} from "./d1-catalog-fixture.js";
import {
  isolatedServerEnv,
  listeningPids,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const adminSource = fs.readFileSync(path.join(here, "step41b8e-admin-integration.test.js"), "utf8");
const portSource = fs.readFileSync(path.join(here, "step41b8e-isolated-port.test.js"), "utf8");

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  return name === "gc_ci" || name.endsWith("_itest");
}

test("isolated admin API uses port 5001 and health-checks that same listener", () => {
  assert.match(adminSource, /function isolatedAdminApiPort\(\)/);
  assert.match(adminSource, /if \(isolatedTestEnabled\(\)\) return 5001;/);
  assert.match(adminSource, /PORT: String\(port\)/);
  assert.match(adminSource, /waitForListenPort/);
  assert.match(adminSource, /boundPort !== port/);
  assert.match(adminSource, /http:\/\/127\.0\.0\.1:\$\{boundPort\}/);
  assert.match(adminSource, /stopIsolatedApi/);
  assert.match(adminSource, /waitForOwnedHealth/);
  assert.match(adminSource, /acquireD1CatalogFixtureLock/);
  assert.doesNotMatch(adminSource, /18000 \+ Math\.floor\(Math\.random\(\) \* 1000\);\s*const child = spawn/);
  const lockIndex = portSource.indexOf("    await acquireD1CatalogFixtureLock(connection);");
  const spawnIndex = portSource.indexOf("    child = spawn(process.execPath, [\"server.js\"], {");
  assert.equal(lockIndex > 0 && spawnIndex > lockIndex, true);
  assert.match(adminSource, /await stopIsolatedApi\(apiProcess, isolatedAdminApiPort\(\)\);[\s\S]*await closeD1CatalogFixtureConnection\(connection\);/);
});

test("inherited isolated PORT=5001 overrides a random spawn port", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-b8e-port-"));
  const testFile = path.join(dir, ".env.isolated");
  fs.writeFileSync(
    testFile,
    [
      "GC_ISOLATED_TEST=true",
      "PORT=5001",
      "NODE_ENV=development",
      "DB_HOST=127.0.0.1",
      "DB_USER=gc_ci_user",
      "DB_PASSWORD=test-only",
      "DB_NAME=gc_ci",
      "RUN_STARTUP_JOBS=false",
      "MAILER_CLOUD_ENABLED=false",
      "NIMBUS_SMS_ENABLED=false",
    ].join("\n")
  );
  const env = {
    GC_ISOLATED_TEST: "true",
    DOTENV_CONFIG_PATH: testFile,
    PORT: "18421",
    NODE_ENV: "development",
    DB_HOST: "127.0.0.1",
    DB_USER: "gc_ci_user",
    DB_NAME: "gc_ci",
    RUN_STARTUP_JOBS: "false",
    MAILER_CLOUD_ENABLED: "false",
    NIMBUS_SMS_ENABLED: "false",
  };
  const result = loadConfiguration(env, { cwd: dir });
  assert.equal(result.mode, "isolated");
  assert.equal(env.PORT, "5001");
  assert.deepEqual(isolatedTestFailures(env), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("VPS-style isolated server listens on 5001 and answers health there", { timeout: 45000 }, async (t) => {
  if (String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase() !== "true") {
    t.skip("VPS-style isolated environment is required");
    return;
  }
  if (!isolatedDatabase(process.env.DB_NAME)) {
    t.skip("isolated catalog database is required");
    return;
  }
  if (String(process.env.DB_NAME || "") === "goldencreation_db" || String(process.env.DB_NAME || "") === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }

  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  let child = null;
  let output = "";

  try {
    await acquireD1CatalogFixtureLock(connection);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: isolatedServerEnv({
        PORT: "18421",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });

    const boundPort = await waitForListenPort(child, () => output);
    assert.equal(boundPort, 5001, output);
    const health = await waitForOwnedHealth(child, 5001);
    assert.equal(health.ok, true);
    assert.equal(listeningPids(5001).includes(child.pid), true);
    const wrongPort = await fetch("http://127.0.0.1:18421/api/health").catch(() => null);
    assert.equal(wrongPort?.ok === true, false);
  } finally {
    try {
      if (child) await stopIsolatedApi(child, 5001);
    } finally {
      await closeD1CatalogFixtureConnection(connection);
    }
  }
});
