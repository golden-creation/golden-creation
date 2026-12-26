/**
 * STEP 38-B — Isolated MariaDB 10.11 validation for F38-A invoice AWB uniqueness.
 * Read/write only against dedicated test database on 127.0.0.1:3312.
 * Does not touch production, Order 108 data, or open finance gates.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import mysql from "mysql2/promise";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const defaultBin =
  "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const defaultSecret =
  "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
const mysqlBin = process.env.GC_MARIADB_BIN || (fs.existsSync(defaultBin) ? defaultBin : "");
const secretPath = process.env.GC_MARIADB_ROOT_SECRET || defaultSecret;
const port = Number(process.env.GC_MARIADB_PORT || 3312);
const database = "gc_finance_f38a_itest";
const f78 = path.join(root, "scripts/delhivery-finance-reconciliation-f78-migration.sql");
const f38a = path.join(root, "scripts/delhivery-invoice-charge-line-awb-unique-f38a-migration.sql");
const accounts = path.join(root, "scripts/delhivery-accounts-migration.sql");
const expense = path.join(root, "scripts/delhivery-courier-expense-migration.sql");
const parcel = path.join(root, "scripts/delhivery-parcel-expense-migration.sql");

function password() {
  if (process.env.GC_MARIADB_PASSWORD) return process.env.GC_MARIADB_PASSWORD;
  if (fs.existsSync(secretPath)) return fs.readFileSync(secretPath, "utf8").trim();
  return "";
}

function runMysql(args, input) {
  const env = { ...process.env, MYSQL_PWD: password() };
  return spawnSync(mysqlBin, ["-h", "127.0.0.1", "-P", String(port), "-u", "root", ...args], {
    input,
    encoding: "utf8",
    env,
  });
}

function assertOk(result, label) {
  if (result.status !== 0) {
    throw new Error(`${label} failed: ${(result.stderr || result.stdout || "").slice(0, 800)}`);
  }
}

async function main() {
  if (!mysqlBin || !fs.existsSync(mysqlBin)) {
    console.log(JSON.stringify({ ok: false, code: "MARIADB_CLIENT_MISSING" }, null, 2));
    process.exit(2);
  }
  if (!password()) {
    console.log(JSON.stringify({ ok: false, code: "MARIADB_PASSWORD_MISSING" }, null, 2));
    process.exit(2);
  }

  const report = {
    database,
    port,
    steps: [],
  };

  // Fresh isolated DB
  assertOk(
    runMysql(["-e", `DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database};`]),
    "create database"
  );
  report.steps.push({ step: "create_database", ok: true });

  // Prerequisite schema (F78 path) — not re-applying as production change; isolated only.
  assertOk(runMysql([database], fs.readFileSync(expense, "utf8")), "courier expense base");
  runMysql([database], fs.readFileSync(parcel, "utf8")); // best-effort
  assertOk(runMysql([database], fs.readFileSync(accounts, "utf8")), "accounts base");
  assertOk(runMysql([database], fs.readFileSync(f78, "utf8")), "f78 first");
  assertOk(runMysql([database], fs.readFileSync(f78, "utf8")), "f78 second idempotent");
  report.steps.push({ step: "f78_prereq_isolated", ok: true, note: "isolated only; production F78 not repeated" });

  const conn = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: "127.0.0.1",
    port,
    user: "root",
    password: password(),
    database,
    multipleStatements: true,
  });

  // Seed invoice + conflicting NULL AWB lines
  await conn.query(
    `INSERT INTO delhivery_courier_invoices (invoice_reference, gst_amount, total_amount)
     VALUES ('INV-CONFLICT', 0, 10.00)`
  );
  const [inv] = await conn.query(`SELECT id FROM delhivery_courier_invoices WHERE invoice_reference='INV-CONFLICT'`);
  const invoiceId = inv[0].id;
  await conn.query(
    `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
     VALUES (?, 'fuel', 5.00, NULL), (?, 'fuel', 6.00, NULL)`,
    [invoiceId, invoiceId]
  );

  // Preflight must abort (no mutation of conflicting rows beyond script stop)
  const abort = runMysql([database], fs.readFileSync(f38a, "utf8"));
  const abortText = `${abort.stderr || ""}\n${abort.stdout || ""}`;
  if (abort.status === 0 || !/F38A_ABORT_CONFLICTING_CHARGE_LINES/i.test(abortText)) {
    await conn.end();
    throw new Error(`expected conflict abort, got status=${abort.status} body=${abortText.slice(0, 500)}`);
  }
  const [stillNull] = await conn.query(
    `SELECT COUNT(*) AS c FROM delhivery_invoice_charge_lines WHERE invoice_id=? AND awb_number IS NULL`,
    [invoiceId]
  );
  if (Number(stillNull[0].c) !== 2) {
    await conn.end();
    throw new Error("abort path must not delete/merge conflicting NULL rows");
  }
  report.steps.push({ step: "preflight_abort_on_null_collision", ok: true, preservedNullRows: 2 });

  // Resolve conflict manually (operator action simulation — not automatic migration delete)
  await conn.query(`DELETE FROM delhivery_invoice_charge_lines WHERE invoice_id=?`, [invoiceId]);
  await conn.query(
    `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
     VALUES (?, 'fuel', 5.00, NULL), (?, 'forward', 9.00, NULL), (?, 'forward', 12.00, 'AWB-OK-1')`,
    [invoiceId, invoiceId, invoiceId]
  );

  // Empty+NULL collision preflight: one NULL fuel and one '' fuel
  await conn.query(
    `INSERT INTO delhivery_courier_invoices (invoice_reference, gst_amount, total_amount)
     VALUES ('INV-EMPTY-COLLIDE', 0, 1.00)`
  );
  const [inv2] = await conn.query(`SELECT id FROM delhivery_courier_invoices WHERE invoice_reference='INV-EMPTY-COLLIDE'`);
  await conn.query(
    `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
     VALUES (?, 'gst', 1.00, NULL), (?, 'gst', 2.00, '')`,
    [inv2[0].id, inv2[0].id]
  );
  const abort2 = runMysql([database], fs.readFileSync(f38a, "utf8"));
  const abort2Text = `${abort2.stderr || ""}\n${abort2.stdout || ""}`;
  if (abort2.status === 0 || !/F38A_ABORT_CONFLICTING_CHARGE_LINES/i.test(abort2Text)) {
    await conn.end();
    throw new Error("expected NULL+empty collision abort");
  }
  report.steps.push({ step: "preflight_abort_on_null_empty_collision", ok: true });

  // Clean collide invoice so remaining data is safe
  await conn.query(`DELETE FROM delhivery_invoice_charge_lines WHERE invoice_id=?`, [inv2[0].id]);

  // Successful migration (twice for idempotency)
  assertOk(runMysql([database], fs.readFileSync(f38a, "utf8")), "f38a first apply");
  assertOk(runMysql([database], fs.readFileSync(f38a, "utf8")), "f38a second apply");
  report.steps.push({ step: "idempotent_apply", ok: true });

  const [col] = await conn.query(
    `SELECT IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=? AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='awb_number'`,
    [database]
  );
  if (col[0].IS_NULLABLE !== "NO") {
    await conn.end();
    throw new Error("awb_number should be NOT NULL after migration");
  }
  const [nulls] = await conn.query(`SELECT COUNT(*) AS c FROM delhivery_invoice_charge_lines WHERE awb_number IS NULL`);
  if (Number(nulls[0].c) !== 0) {
    await conn.end();
    throw new Error("no NULL awb_number should remain");
  }
  report.steps.push({
    step: "column_not_null_default_empty",
    ok: true,
    isNullable: col[0].IS_NULLABLE,
    defaultValue: col[0].COLUMN_DEFAULT,
  });

  // Valid distinct imports still allowed
  await conn.query(
    `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
     VALUES (?, 'rto', 3.00, ''), (?, 'rto', 4.00, 'AWB-OK-2')`,
    [invoiceId, invoiceId]
  );
  report.steps.push({ step: "legitimate_separate_lines_ok", ok: true });

  // DB unique enforcement for missing AWB
  let dupBlocked = false;
  try {
    await conn.query(
      `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
       VALUES (?, 'fuel', 99.00, '')`,
      [invoiceId]
    );
  } catch (error) {
    dupBlocked = error?.code === "ER_DUP_ENTRY" || /Duplicate/i.test(String(error?.message || ""));
  }
  if (!dupBlocked) {
    await conn.end();
    throw new Error("expected ER_DUP_ENTRY for second missing-AWB fuel line");
  }
  report.steps.push({ step: "db_unique_blocks_missing_awb_duplicate", ok: true });

  // Concurrent duplicate imports
  const connB = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: "127.0.0.1",
    port,
    user: "root",
    password: password(),
    database,
  });
  await conn.query(
    `INSERT INTO delhivery_courier_invoices (invoice_reference, gst_amount, total_amount)
     VALUES ('INV-CONCURRENT', 0, 1.00)`
  );
  const [invC] = await conn.query(`SELECT id FROM delhivery_courier_invoices WHERE invoice_reference='INV-CONCURRENT'`);
  const concurrentId = invC[0].id;
  const sql = `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number) VALUES (?, 'cod', 1.00, '')`;
  const results = await Promise.allSettled([
    conn.query(sql, [concurrentId]),
    connB.query(sql, [concurrentId]),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled").length;
  const rejected = results.filter((r) => r.status === "rejected").length;
  const [count] = await conn.query(
    `SELECT COUNT(*) AS c FROM delhivery_invoice_charge_lines WHERE invoice_id=? AND charge_type='cod' AND awb_number=''`,
    [concurrentId]
  );
  await connB.end();
  if (!(fulfilled === 1 && rejected === 1 && Number(count[0].c) === 1)) {
    await conn.end();
    throw new Error(`concurrent unique failed fulfilled=${fulfilled} rejected=${rejected} rows=${count[0].c}`);
  }
  report.steps.push({ step: "concurrent_duplicate_imports", ok: true, fulfilled, rejected, rows: 1 });

  // Existing AWB charge still insertable
  await conn.query(
    `INSERT INTO delhivery_invoice_charge_lines (invoice_id, charge_type, amount, awb_number)
     VALUES (?, 'cod', 2.00, 'AWB-OK-3')`,
    [concurrentId]
  );
  report.steps.push({ step: "valid_awb_charge_import", ok: true });

  await conn.end();
  report.ok = true;
  report.gates = {
    financePersist: false,
    automaticSettlement: false,
    accountsPosting: false,
    notifications: false,
  };
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error("STEP38B_MARIADB_VALIDATE_FAIL", error.message);
  process.exit(1);
});
