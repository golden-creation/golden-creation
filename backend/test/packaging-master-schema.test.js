/**
 * Step 348 source-only Packaging Master schema contract tests.
 * Reads migration SQL from disk. Does not connect to MySQL/MariaDB.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PACKAGING_PERMISSION_MANAGE,
  PACKAGING_PERMISSION_VERIFY,
  canManagePackaging,
  canVerifyPackaging,
} from "../services/packaging-master-permissions.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const forward = fs.readFileSync(path.join(root, "../scripts/packaging-master-migration.sql"), "utf8");
const rollback = fs.readFileSync(path.join(root, "../scripts/packaging-master-rollback.sql"), "utf8");
const draft = fs.readFileSync(path.join(root, "../scripts/packaging-master-schema.sql"), "utf8");

function assertNoMySql8Only(sql) {
  assert.doesNotMatch(sql, /\bINVISIBLE\b/i);
  assert.doesNotMatch(sql, /\bWITH\s+RECURSIVE\b/i);
  assert.doesNotMatch(sql, /\bWINDOW\s+/i);
  assert.doesNotMatch(sql, /\bDESCENDING\b/i);
}

test("forward migration creates the four Packaging Master tables", () => {
  assert.match(forward, /CREATE TABLE IF NOT EXISTS packaging_master\b/);
  assert.match(forward, /CREATE TABLE IF NOT EXISTS packaging_measurement_history\b/);
  assert.match(forward, /CREATE TABLE IF NOT EXISTS packaging_sku_eligibility\b/);
  assert.match(forward, /CREATE TABLE IF NOT EXISTS packaging_audit_log\b/);
});

test("packaging_master carries versioned measurements and optimistic concurrency", () => {
  assert.match(forward, /measurement_version INT UNSIGNED NOT NULL DEFAULT 1/);
  assert.match(forward, /row_version INT UNSIGNED NOT NULL DEFAULT 1/);
  assert.match(forward, /measurement_status ENUM\('verified', 'unverified', 'incomplete'\)/);
  assert.match(forward, /status ENUM\('active', 'inactive'\)/);
  assert.match(forward, /verified_by INT NULL/);
  assert.match(forward, /verified_at DATETIME NULL/);
  assert.match(forward, /inner_length DECIMAL\(10, 3\) NULL/);
  assert.match(forward, /outer_length DECIMAL\(10, 3\) NULL/);
  assert.match(forward, /empty_weight DECIMAL\(10, 3\) NULL/);
  assert.match(forward, /ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci/);
});

test("measurement history is immutable-versioned and references packaging_master", () => {
  assert.match(forward, /UNIQUE KEY uq_packaging_measurement_version \(packaging_id, measurement_version\)/);
  assert.match(forward, /FOREIGN KEY \(packaging_id\) REFERENCES packaging_master \(id\)/);
  assert.match(forward, /previous_outer_length DECIMAL\(10, 3\) NULL/);
  assert.match(forward, /actor_admin_id INT NULL/);
  assert.match(forward, /action ENUM\([\s\S]*'verified'[\s\S]*'unverified'/);
});

test("SKU eligibility enforces uniqueness, default scope, and referential integrity", () => {
  assert.match(forward, /UNIQUE KEY uq_packaging_sku_eligibility \(product_id, variant_key, packaging_id\)/);
  assert.match(forward, /UNIQUE KEY uq_packaging_sku_default \(default_scope_key\)/);
  assert.match(forward, /FOREIGN KEY \(packaging_id\) REFERENCES packaging_master \(id\)/);
  assert.match(forward, /FOREIGN KEY \(product_id\) REFERENCES products \(id\)/);
  assert.match(forward, /FOREIGN KEY \(variant_id\) REFERENCES product_variants \(id\)/);
  assert.match(forward, /GENERATED ALWAYS AS \(IFNULL\(variant_id, 0\)\) STORED/);
  assert.match(forward, /is_default TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(forward, /approved_by INT NULL/);
  assert.match(forward, /approved_at DATETIME NULL/);
});

test("packaging audit log is append-only via triggers", () => {
  assert.match(forward, /CREATE TABLE IF NOT EXISTS packaging_audit_log/);
  assert.match(forward, /before_summary JSON NULL/);
  assert.match(forward, /after_summary JSON NULL/);
  assert.match(forward, /packaging_audit_log_no_update/);
  assert.match(forward, /packaging_audit_log_no_delete/);
  assert.match(forward, /Packaging audit records are append-only/);
});

test("forward migration is additive and does not mutate commerce or Busy tables", () => {
  const statements = forward
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n");
  assert.doesNotMatch(statements, /\bALTER TABLE\b/i);
  // Ban DML UPDATE/DELETE; allow "ON UPDATE CURRENT_TIMESTAMP" / "ON UPDATE CASCADE".
  assert.doesNotMatch(statements, /(?:^|;)\s*UPDATE\b/im);
  assert.doesNotMatch(statements, /(?:^|;)\s*DELETE\b/im);
  assert.doesNotMatch(statements, /\bTRUNCATE\b/i);
  assert.doesNotMatch(statements, /\bINSERT INTO packaging_master\b/i);
  assert.doesNotMatch(statements, /\bINSERT INTO packaging_sku_eligibility\b/i);
  assert.doesNotMatch(statements, /\bbtc_busy_stock\b|\bsku_registry\b|\bdelhivery_shipments\b/i);
  assertNoMySql8Only(statements);
});

test("migration documents do-not-execute and isolated-test-only approval", () => {
  assert.match(forward, /DO NOT EXECUTE/i);
  assert.match(forward, /isolated/i);
  assert.match(forward, /goldencreation_db|lekhanmart/i);
  assert.match(forward, /MariaDB 10\.11/);
  assert.match(forward, /packaging_verify/);
  assert.match(forward, /does NOT seed verified packaging/i);
});

test("rollback drops only packaging tables in safe order", () => {
  assert.match(rollback, /DO NOT EXECUTE/i);
  assert.match(rollback, /DROP TRIGGER IF EXISTS packaging_audit_log_no_update/);
  assert.match(rollback, /DROP TABLE IF EXISTS packaging_audit_log/);
  assert.match(rollback, /DROP TABLE IF EXISTS packaging_sku_eligibility/);
  assert.match(rollback, /DROP TABLE IF EXISTS packaging_measurement_history/);
  assert.match(rollback, /DROP TABLE IF EXISTS packaging_master/);
  assert.doesNotMatch(rollback, /\bDROP TABLE IF EXISTS products\b/i);
  assert.doesNotMatch(rollback, /\bDROP TABLE IF EXISTS orders\b/i);
  assert.doesNotMatch(rollback, /\bALTER TABLE\b/i);
  const auditPos = rollback.indexOf("DROP TABLE IF EXISTS packaging_audit_log");
  const masterPos = rollback.indexOf("DROP TABLE IF EXISTS packaging_master");
  assert.ok(auditPos >= 0 && masterPos > auditPos);
});

test("draft schema file points at the canonical migration", () => {
  assert.match(draft, /SUPERSEDED by packaging-master-migration\.sql/);
  assert.doesNotMatch(draft, /CREATE TABLE IF NOT EXISTS packaging_master/);
});

test("verify permission is separate from manage permission", () => {
  assert.equal(PACKAGING_PERMISSION_MANAGE, "shipping");
  assert.equal(PACKAGING_PERMISSION_VERIFY, "packaging_verify");
  assert.equal(canManagePackaging({ role: "staff", permissions: ["shipping"] }), true);
  assert.equal(canVerifyPackaging({ role: "staff", permissions: ["shipping"] }), false);
  assert.equal(canVerifyPackaging({ role: "staff", permissions: ["packaging_verify"] }), true);
  // Role alone never grants verification (Step 352B-1).
  assert.equal(canVerifyPackaging({ role: "Super Admin", permissions: [] }), false);
  assert.equal(canVerifyPackaging({ role: "Technical Developer", permissions: [] }), false);
  assert.equal(
    canVerifyPackaging({ role: "Super Admin", permissions: ["packaging_verify"] }),
    true
  );
});

test("SQL statement shapes are parse-friendly (balanced parentheses, terminated statements)", () => {
  for (const [label, sql] of [
    ["forward", forward],
    ["rollback", rollback],
  ]) {
    const opens = (sql.match(/\(/g) || []).length;
    const closes = (sql.match(/\)/g) || []).length;
    assert.equal(opens, closes, `${label} SQL parentheses must balance`);
    assert.match(sql, /;\s*$/m);
  }
});
