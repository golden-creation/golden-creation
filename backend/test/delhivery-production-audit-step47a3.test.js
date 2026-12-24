/**
 * STEP47-A3 — Production audit SQL wrapper terminators and fail-closed schema reads.
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const sourceScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "step47a2-production-readonly-audit.js");
const isolatedDir = mkdtempSync(path.join(tmpdir(), "step47a3-audit-"));
const isolatedScript = path.join(isolatedDir, "step47a2-production-readonly-audit.js");
copyFileSync(sourceScript, isolatedScript);
const audit = require(isolatedScript);

test.after(() => {
  audit.setSqlExecutorForTests(null);
  rmSync(isolatedDir, { recursive: true, force: true });
});

test("STEP47-A3 audit wrapper terminates unterminated SQL before ROLLBACK", () => {
  const batch = audit.wrapReadOnlySql("SELECT DATABASE()");
  const statements = audit.splitSqlStatements(batch);
  assert.deepEqual(statements, [
    "SET SESSION TRANSACTION READ ONLY",
    "START TRANSACTION READ ONLY",
    "SELECT DATABASE()",
    "ROLLBACK",
  ]);
  assert.match(batch, /SELECT DATABASE\(\);/);
  assert.doesNotMatch(batch, /SELECT DATABASE\(\)\s+ROLLBACK/);
});

test("STEP47-A3 already terminated SQL is not double-terminated", () => {
  assert.equal(audit.terminateSql("SELECT DATABASE();"), "SELECT DATABASE();");
  assert.equal(audit.terminateSql("SELECT DATABASE();;"), "SELECT DATABASE();");
  const statements = audit.splitSqlStatements(audit.wrapReadOnlySql("SELECT DATABASE();"));
  assert.equal(statements[2], "SELECT DATABASE()");
});

test("STEP47-A3 fallback read-only wrap still keeps query and ROLLBACK separate", () => {
  const statements = audit.splitSqlStatements(
    audit.wrapReadOnlySql("SELECT COUNT(*) FROM information_schema.TABLES", { sessionReadOnly: false })
  );
  assert.deepEqual(statements, [
    "START TRANSACTION READ ONLY",
    "SELECT COUNT(*) FROM information_schema.TABLES",
    "ROLLBACK",
  ]);
});

test("STEP47-A3 unterminated concatenated batch is rejected", () => {
  assert.throws(
    () => audit.assertTerminatedReadOnlyBatch([
      "SET SESSION TRANSACTION READ ONLY;",
      "START TRANSACTION READ ONLY;",
      "SELECT DATABASE()",
      "ROLLBACK;",
    ].join("\n")),
    /concatenated|ROLLBACK|unterminated|separate/i
  );
  assert.throws(() => audit.terminateSql("   "), /empty/i);
});

test("STEP47-A3 schema query failure aborts instead of returning empty tables", () => {
  audit.setSqlExecutorForTests(() => {
    throw new Error("You have an error in your SQL syntax near ROLLBACK");
  });
  try {
    assert.throws(
      () => audit.readRequiredSchema(),
      /Audit schema could not be read: You have an error in your SQL syntax near ROLLBACK/
    );
  } finally {
    audit.setSqlExecutorForTests(null);
  }
});

test("STEP47-A3 empty information_schema counts are not treated as missing tables", () => {
  audit.setSqlExecutorForTests(() => "");
  try {
    assert.throws(
      () => audit.readRequiredSchema(),
      /returned no result|could not be read/
    );
    assert.throws(
      () => audit.schemaReport(),
      /returned no result/
    );
  } finally {
    audit.setSqlExecutorForTests(null);
  }
});

test("STEP47-A3 missing optional tables stay readable when information_schema returns zero", () => {
  audit.setSqlExecutorForTests((sql) => {
    if (/information_schema\.TABLES/i.test(sql)) return "0\n";
    if (/information_schema\.COLUMNS/i.test(sql)) return "";
    throw new Error(`Unexpected audit SQL in schema test: ${sql}`);
  });
  try {
    const schema = audit.readRequiredSchema();
    assert.equal(schema.readable, true);
    assert.equal(schema.failed, false);
    assert.equal(schema.tables.orders, false);
    assert.equal(schema.tables.delhivery_shipments, false);
    assert.deepEqual(schema.orderColumns, []);
  } finally {
    audit.setSqlExecutorForTests(null);
  }
});
