import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const atomicTest = path.join(here, "product-save-atomic.test.js");
const source = fs.readFileSync(atomicTest, "utf8");

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing atomic save setup database ${name}`);
}

test("atomic save setup closes the connection when fixture preparation fails", () => {
  assert.match(source, /ensureAtomicSaveFixtureSchema/);
  assert.match(source, /weight DECIMAL\(10, 3\) NULL/);
  assert.match(source, /GET_LOCK/);
  assert.match(source, /RELEASE_LOCK/);
  assert.match(source, /acquireD1CatalogFixtureLock/);
  assert.match(source, /closeD1CatalogFixtureConnection/);
  assert.match(source, /catch \(error\) \{\s*await releaseAtomicSaveLock\(connection, database\);\s*await closeD1CatalogFixtureConnection\(connection\);\s*throw error;/);
  assert.doesNotMatch(source, /process\.exit\(/);
});

test("atomic save tests exit cleanly on an isolated database", { timeout: 180000 }, async (t) => {
  let database;
  try {
    database = isolatedDatabase(process.env.DB_NAME);
  } catch {
    t.skip("isolated atomic-save database is required");
    return;
  }

  const childEnv = {
    ...process.env,
    DB_NAME: database,
    STEP41_B8E_FIXTURE_PREFIX: `C1ATOMICEXIT-${Date.now()}-`,
  };
  delete childEnv.NODE_TEST_CONTEXT;

  const child = spawn(process.execPath, ["--test", atomicTest], {
    cwd: path.join(here, ".."),
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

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
      reject(new Error(`atomic save tests hung\n${output}`));
    }, 170000);
    child.on("exit", (status) => {
      clearTimeout(killer);
      resolve(status);
    });
  });

  assert.equal(code, 0, output);
  assert.match(output, /# fail 0/);
  assert.match(output, /STEP 41-B8E purchase cost zero persists and omitted cost is preserved/);
});
