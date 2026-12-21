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

const here = path.dirname(fileURLToPath(import.meta.url));
const adminSource = fs.readFileSync(path.join(here, "step41b8e-admin-integration.test.js"), "utf8");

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
  assert.doesNotMatch(adminSource, /18000 \+ Math\.floor\(Math\.random\(\) \* 1000\);\s*const child = spawn/);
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

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: "18421",
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
    },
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
    await acquireD1CatalogFixtureLock(connection);
    const deadline = Date.now() + 30000;
    let boundPort = 0;
    while (Date.now() < deadline) {
      const match = output.match(/Server running on 127\.0\.0\.1:(\d+)/);
      if (match) {
        boundPort = Number(match[1]);
        break;
      }
      if (child.exitCode !== null) {
        throw new Error(`isolated server exited before listening\n${output}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(boundPort, 5001, output);
    const health = await fetch("http://127.0.0.1:5001/api/health");
    assert.equal(health.ok, true);
    const wrongPort = await fetch("http://127.0.0.1:18421/api/health").catch(() => null);
    assert.equal(wrongPort?.ok === true, false);
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await closeD1CatalogFixtureConnection(connection);
  }
});
