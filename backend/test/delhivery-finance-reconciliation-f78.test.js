/**
 * STEP 29-F78 — Courier expense / wallet / COD reconciliation focused tests.
 * Isolated fixtures only. No production DB, provider API, or accounts posting.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  previewFinancePosting,
} from "../services/delhivery-accounts.js";
import {
  courierChargeIdentity,
  normalizeCourierExpense,
} from "../services/courier-expenses.js";
import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
  DELHIVERY_PROTECTED_LIVE_AWB,
  DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER,
  assertFinanceImportPersistAllowed,
  resolveFinanceProviderFormatVerified,
} from "../services/delhivery-finance-guards.js";
import {
  deriveCodLifecycle,
  previewCodSettlementImport,
  persistCodSettlementImport,
} from "../services/delhivery-cod-settlement.js";
import {
  previewWalletImport,
  persistWalletImport,
} from "../services/delhivery-wallet-reconciliation.js";
import {
  invoiceChargeLineIdentity,
  previewInvoiceImport,
  persistInvoiceImport,
} from "../services/delhivery-invoice-import.js";
import {
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
} from "../services/delhivery-notification-integration.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import { DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS } from "../services/delhivery-live-booking-adapter.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = path.join(root, "scripts/delhivery-finance-reconciliation-f78-migration.sql");
const f38aMigrationPath = path.join(root, "scripts/delhivery-invoice-charge-line-awb-unique-f38a-migration.sql");

test("F78 gates stay closed for posting, auto import, pickup, and notifications", () => {
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
});

test("F78 provider format verification is server-owned; client boolean is ignored", () => {
  assert.equal(resolveFinanceProviderFormatVerified({ providerFormatVerified: true }), false);
  assert.equal(resolveFinanceProviderFormatVerified({ body: { providerFormatVerified: true } }), false);
  assert.equal(
    resolveFinanceProviderFormatVerified({ isolatedFake: true, providerFormatVerifiedOverride: true }),
    true
  );
  const blocked = assertFinanceImportPersistAllowed({ providerFormatVerified: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "PROVIDER_FORMAT_UNVERIFIED");
  const stillBlocked = assertFinanceImportPersistAllowed({
    isolatedFake: true,
    providerFormatVerified: true,
  });
  assert.equal(stillBlocked.ok, false);
  assert.equal(stillBlocked.code, "PROVIDER_FORMAT_UNVERIFIED");
});

test("F78 never treats estimate or observed wallet as actual for protected live AWB", () => {
  const estimate = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "89.21",
    orderNumber: DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER,
    awbNumber: DELHIVERY_PROTECTED_LIVE_AWB,
    treatEstimateAsActual: true,
  });
  assert.equal(estimate.ok, false);

  const walletAsActual = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    actual: "114.00",
    orderNumber: "108",
    awbNumber: "48351010003194",
    treatObservedWalletAsActual: true,
  });
  assert.equal(walletAsActual.ok, false);

  const ok = normalizeCourierExpense({
    state: "Delhi",
    mode: "express",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "130.50",
    weightAdjustment: "10.00",
    fuel: "5.00",
    codHandling: "12.00",
    gst: "18.00",
    customerShipping: "99.00",
    awbNumber: "TESTAWB9001",
    orderNumber: "9001",
    invoiceReference: "INV-9001",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.row.estimated, "89.21");
  assert.equal(ok.row.actual, "130.50");
  assert.equal(ok.row.weightAdjustment, "10.00");
  assert.equal(courierChargeIdentity(ok.row), "awb:TESTAWB9001");
});

test("F78 COD lifecycle distinguishes delivered, collected, and settled; delivery alone never collects", () => {
  const deliveredOnly = deriveCodLifecycle({
    deliveryStatus: "Delivered",
    confirmedCollection: "0.00",
    settledAmount: "0.00",
    expectedCollection: "2425.00",
    markCollectedFromDelivery: false,
  });
  assert.equal(deliveredOnly.collectionStatus, "not_collected");
  assert.equal(deliveredOnly.settlementStatus, "unsettled");
  assert.equal(deliveredOnly.deliveredProvesCollection, false);

  const forbidden = deriveCodLifecycle({
    deliveryStatus: "Delivered",
    confirmedCollection: "0.00",
    expectedCollection: "2425.00",
    markCollectedFromDelivery: true,
  });
  assert.equal(forbidden.ok, false);

  const partial = deriveCodLifecycle({
    deliveryStatus: "Delivered",
    confirmedCollection: "1000.00",
    settledAmount: "400.00",
    expectedCollection: "2425.00",
  });
  assert.equal(partial.collectionStatus, "partially_collected");
  assert.equal(partial.settlementStatus, "partially_settled");
  assert.equal(partial.pendingSettlement, "600.00");
});

test("F78 wallet and settlement previews enforce money precision and duplicate protection", () => {
  const wallet = previewWalletImport([
    { walletReference: "W1", transactionType: "deduction", amount: "-12.50", awb: "A1" },
    { walletReference: "W1", transactionType: "credit", amount: "1.00" },
    { walletReference: "W2", transactionType: "recharge", amount: "500.00" },
    { walletReference: "W3", transactionType: "deduction", amount: "1.999" },
  ], { knownAwbs: ["A1"] });
  assert.equal(wallet.results[0].ok, true);
  assert.equal(wallet.results[1].ok, false);
  assert.ok(wallet.results[1].errors.includes("duplicate_wallet_reference"));
  assert.equal(wallet.results[2].matchStatus, "unmatched");
  assert.equal(wallet.results[3].ok, false);
  assert.equal(wallet.automaticImportEnabled, false);
  assert.equal(wallet.inventsProviderApi, false);

  const settlement = previewCodSettlementImport([
    { awb: "A1", settlementReference: "S1", utr: "U1", remittance: "400.00", collected: "400.00", deduction: "0.00" },
    { awb: "A1", settlementReference: "S1", utr: "U2", remittance: "400.00", collected: "400.00", deduction: "0.00" },
    { awb: "A2", settlementReference: "S2", utr: "U3", remittance: "200.00", collected: "200.00", deduction: "0.00" },
  ], {
    knownAwbs: ["A1"],
    ordersByAwb: {
      A1: { id: 11, order_number: "11", payment_method: "Full COD", cod_due: "400.00" },
    },
  });
  assert.equal(settlement.results[0].ok, true);
  assert.equal(settlement.results[1].ok, false);
  assert.ok(settlement.results[1].errors.includes("duplicate_settlement"));
  assert.equal(settlement.results[2].unmatched, true);
  assert.equal(settlement.posted, false);
  assert.equal(settlement.marksPaid, false);
});

test("F78 invoice preview rejects estimate-as-actual and supports concurrent identity fingerprints", () => {
  const preview = previewInvoiceImport([
    {
      invoiceReference: "INV1",
      chargeType: "forward",
      amount: "89.21",
      estimated: "89.21",
      gst: "0.00",
      awbNumber: DELHIVERY_PROTECTED_LIVE_AWB,
      orderNumber: "108",
      treatEstimateAsActual: true,
      expenseDate: "2026-12-16",
      state: "Delhi",
      mode: "surface",
      paymentMode: "cod",
    },
    {
      invoiceReference: "INV2",
      chargeType: "forward",
      amount: "150.00",
      gst: "27.00",
      awbNumber: "AWB-F78-1",
      expenseDate: "2026-12-16",
      state: "Delhi",
      mode: "surface",
      paymentMode: "cod",
    },
  ]);
  assert.equal(preview.results[0].ok, false);
  assert.equal(preview.results[1].ok, true);
  assert.equal(preview.providerFormatVerified, false);
});

test("F78 posting preview blocks duplicates and never enables accounts posting", () => {
  const preview = previewFinancePosting({
    reconciliation: {
      paymentMode: "Full COD",
      orderTotal: "500.00",
      codDue: "500.00",
      collected: "500.00",
      providerRemittance: "500.00",
      bankReceipt: "500.00",
      bankVerified: true,
    },
    expense: { forward: "99.00", gst: "18.00", customerShipping: "99.00" },
    settlementReference: "SET-DUP",
    expenseReference: "EXP-DUP",
  }, { alreadyPostedRefs: ["settlement:SET-DUP"] });
  assert.equal(preview.posted, false);
  assert.equal(preview.postingEnabled, false);
  assert.equal(preview.automaticSettlementImportEnabled, false);
  assert.equal(preview.code, "ACCOUNTS_DUPLICATE_SETTLEMENT");
  assert.equal(preview.busyIntegration, "HOLD");
});

test("F78 in-memory persist fixtures protect duplicates and concurrent import keys", async () => {
  const store = {
    batches: [],
    wallet: new Map(),
    invoices: new Map(),
    lines: new Map(),
    expenses: new Map(),
    settlements: new Map(),
    entries: new Map(),
    receivables: new Map(),
  };
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("INSERT INTO delhivery_finance_import_batches")) {
      const id = store.batches.length + 1;
      store.batches.push({ id, params });
      return { insertId: id };
    }
    if (text.includes("INSERT INTO delhivery_wallet_transactions")) {
      const key = params[0];
      if (store.wallet.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      store.wallet.set(key, params);
      return { insertId: store.wallet.size };
    }
    if (text.includes("INSERT INTO delhivery_courier_invoices")) {
      const key = params[0];
      if (store.invoices.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      const id = store.invoices.size + 1;
      store.invoices.set(key, { id, params });
      return { insertId: id };
    }
    if (text.includes("SELECT id FROM delhivery_courier_invoices")) {
      const row = store.invoices.get(params[0]);
      return row ? [{ id: row.id }] : [];
    }
    if (text.includes("SELECT id FROM delhivery_invoice_charge_lines")) {
      const key = `${params[0]}|${params[1]}|${params[2] || ""}`;
      const row = store.lines.get(key);
      return row ? [{ id: row.id }] : [];
    }
    if (text.includes("INSERT INTO delhivery_invoice_charge_lines")) {
      // Unique identity: invoice_id + charge_type + awb (empty string when missing)
      const key = `${params[0]}|${params[1]}|${params[3] || ""}`;
      if (store.lines.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      const id = store.lines.size + 1;
      store.lines.set(key, { id, params });
      return { insertId: id };
    }
    if (text.includes("INSERT INTO delhivery_courier_expenses")) {
      const key = params.find((value) => String(value || "").startsWith("awb:")) || params.join("|");
      if (store.expenses.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      store.expenses.set(key, params);
      return { insertId: store.expenses.size };
    }
    if (text.includes("INSERT INTO delhivery_settlement_batches")) {
      const key = params[0];
      if (store.settlements.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      const id = store.settlements.size + 1;
      store.settlements.set(key, { id, params });
      return { insertId: id };
    }
    if (text.includes("INSERT INTO delhivery_settlement_entries")) {
      const key = `${params[0]}|${params[1]}`;
      if (store.entries.has(key)) {
        const err = new Error("dup");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      store.entries.set(key, params);
      return { insertId: store.entries.size };
    }
    if (text.includes("INSERT INTO delhivery_cod_receivables")) {
      store.receivables.set(params[0], params);
      return { insertId: store.receivables.size };
    }
    return { affectedRows: 0 };
  };

  const persistDenied = await persistWalletImport(query, [
    { walletReference: "W-GATE", transactionType: "deduction", amount: "-1.00", awb: "AWB-ISO-1" },
  ], { isolatedFake: true, knownAwbs: ["AWB-ISO-1"], providerFormatVerified: true });
  assert.equal(persistDenied.ok, false);
  assert.equal(persistDenied.code, "PROVIDER_FORMAT_UNVERIFIED");

  const fakePersist = { isolatedFake: true, providerFormatVerifiedOverride: true };

  const wallet = await persistWalletImport(query, [
    { walletReference: "W-ISO-1", transactionType: "deduction", amount: "-5.00", awb: "AWB-ISO-1" },
    { walletReference: "W-ISO-1", transactionType: "deduction", amount: "-5.00", awb: "AWB-ISO-1" },
  ], { ...fakePersist, knownAwbs: ["AWB-ISO-1"] });
  assert.equal(wallet.ok, true);
  assert.equal(wallet.inserted, 1);

  const invoice = await persistInvoiceImport(query, [
    {
      invoiceReference: "INV-ISO-1",
      chargeType: "forward",
      amount: "150.00",
      gst: "27.00",
      awbNumber: "AWB-ISO-2",
      expenseDate: "2026-12-16",
      state: "Delhi",
      mode: "surface",
      paymentMode: "cod",
    },
  ], fakePersist);
  assert.equal(invoice.ok, true);
  assert.equal(invoice.insertedLines, 1);
  assert.equal(invoice.insertedExpenses, 1);

  const missingAwbDupPreview = previewInvoiceImport([
    {
      invoiceReference: "INV-NULL-AWB",
      chargeType: "fuel",
      amount: "10.00",
      gst: "0.00",
      expenseDate: "2026-12-16",
      state: "Delhi",
      mode: "surface",
      paymentMode: "prepaid",
    },
    {
      invoiceReference: "INV-NULL-AWB",
      chargeType: "fuel",
      amount: "11.00",
      gst: "0.00",
      expenseDate: "2026-12-16",
      state: "Delhi",
      mode: "surface",
      paymentMode: "prepaid",
    },
  ]);
  assert.equal(missingAwbDupPreview.results[0].ok, true);
  assert.equal(missingAwbDupPreview.results[0].normalized.awbNumber, "");
  assert.equal(missingAwbDupPreview.results[1].ok, false);
  assert.ok(missingAwbDupPreview.results[1].errors.includes("duplicate_invoice_line"));

  const missingAwbRow = {
    invoiceReference: "INV-NULL-AWB-1",
    chargeType: "gst",
    amount: "5.00",
    gst: "0.00",
    expenseDate: "2026-12-16",
    state: "Delhi",
    mode: "surface",
    paymentMode: "prepaid",
  };
  const missingAwbFirst = await persistInvoiceImport(query, [missingAwbRow], fakePersist);
  assert.equal(missingAwbFirst.ok, true);
  assert.equal(missingAwbFirst.insertedLines, 1);
  const missingAwbSecond = await persistInvoiceImport(query, [missingAwbRow], fakePersist);
  assert.equal(missingAwbSecond.ok, true);
  assert.equal(missingAwbSecond.insertedLines, 0);
  assert.equal(missingAwbSecond.duplicates.length, 1);
  assert.equal(invoiceChargeLineIdentity({
    invoiceReference: "INV-NULL-AWB-1",
    chargeType: "gst",
    awbNumber: "",
  }), "INV-NULL-AWB-1|gst|");

  const settlement = await persistCodSettlementImport(query, [
    { awb: "AWB-ISO-3", settlementReference: "SET-ISO-1", utr: "UTR-ISO", remittance: "300.00", collected: "300.00", deduction: "0.00" },
  ], {
    ...fakePersist,
    settlementReference: "SET-ISO-1",
    knownAwbs: ["AWB-ISO-3"],
    ordersByAwb: {
      "AWB-ISO-3": { id: 77, order_number: "77", payment_method: "Partial COD", cod_due: "500.00", order_status: "Delivered" },
    },
  });
  assert.equal(settlement.ok, true);
  assert.equal(settlement.inserted, 1);
  assert.equal(settlement.marksPaid, false);
  assert.equal(settlement.changesAccounts, false);

  const dupSettlement = await persistCodSettlementImport(query, [
    { awb: "AWB-ISO-4", settlementReference: "SET-ISO-1", utr: "UTR-ISO-2", remittance: "100.00", collected: "100.00", deduction: "0.00" },
  ], { ...fakePersist, settlementReference: "SET-ISO-1", knownAwbs: ["AWB-ISO-4"] });
  assert.equal(dupSettlement.ok, false);
  assert.equal(dupSettlement.code, "DUPLICATE_SETTLEMENT_REFERENCE");
});

test("F78 migration SQL is additive and targets finance tables only", () => {
  const sql = fs.readFileSync(migrationPath, "utf8");
  assert.match(sql, /delhivery_invoice_charge_lines/);
  assert.match(sql, /weight_adjustment/);
  assert.match(sql, /delhivery_wallet_transactions/);
  assert.match(sql, /delhivery_cod_receivables/);
  assert.match(sql, /information_schema\.COLUMNS/);
  assert.doesNotMatch(sql, /DROP TABLE/i);
  assert.doesNotMatch(sql, /48351010003194/);
  assert.doesNotMatch(sql, /INSERT\s+INTO\s+orders/i);
  assert.doesNotMatch(sql, /UPDATE\s+orders/i);
});

test("F38-A missing-AWB unique correction migration is prepared and non-destructive", () => {
  const sql = fs.readFileSync(f38aMigrationPath, "utf8");
  const executable = sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n");
  assert.match(sql, /delhivery_invoice_charge_lines/);
  assert.match(sql, /awb_number IS NULL/);
  assert.match(sql, /NOT NULL DEFAULT/);
  assert.match(sql, /SET awb_number = ''/);
  assert.match(sql, /COALESCE\(awb_number, ''\)/);
  assert.match(sql, /F38A_ABORT_CONFLICTING_CHARGE_LINES/);
  assert.match(sql, /@conflict_groups/);
  assert.doesNotMatch(executable, /\bDELETE\b/i);
  assert.doesNotMatch(executable, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(executable, /\bMERGE\b/i);
  assert.doesNotMatch(sql, /delhivery-finance-reconciliation-f78/i);
  assert.doesNotMatch(sql, /DELHIVERY_ACCOUNTS_POSTING/);
  assert.doesNotMatch(sql, /NOTIFICATION_/);
  assert.doesNotMatch(executable, /48351010003194/);
});

test("F78 isolated MariaDB applies finance migration twice when configured", (t) => {
  const defaultBin =
    "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
  const defaultSecret =
    "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  const mysql = process.env.GC_MARIADB_BIN || (fs.existsSync(defaultBin) ? defaultBin : "");
  if (!mysql || !fs.existsSync(mysql)) {
    t.skip("isolated MariaDB 10.11 client is required");
    return;
  }
  const secretPath = process.env.GC_MARIADB_ROOT_SECRET || defaultSecret;
  const password = process.env.GC_MARIADB_PASSWORD
    || (fs.existsSync(secretPath) ? fs.readFileSync(secretPath, "utf8").trim() : "");
  if (!password) {
    t.skip("isolated MariaDB root secret is required");
    return;
  }
  const port = process.env.GC_MARIADB_PORT || "3312";
  const database = "gc_finance_f78_itest";
  const accountsBase = path.join(root, "scripts/delhivery-accounts-migration.sql");
  const expenseBase = path.join(root, "scripts/delhivery-courier-expense-migration.sql");
  const parcel = path.join(root, "scripts/delhivery-parcel-expense-migration.sql");
  const env = { ...process.env, MYSQL_PWD: password };
  const runRoot = (sql) => spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", String(port), "-u", "root", "-e", sql],
    { encoding: "utf8", env }
  );
  const applyFile = (filePath) => spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", String(port), "-u", "root", database],
    { input: fs.readFileSync(filePath, "utf8"), encoding: "utf8", env }
  );
  const reset = runRoot(`DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database};`);
  if (reset.status !== 0) {
    const detail = `${reset.stderr || ""} ${reset.stdout || ""}`;
    if (/can't connect|10061|2002|2003|refused|Access denied/i.test(detail)) {
      t.skip("isolated MariaDB 10.11 server is not reachable");
      return;
    }
    assert.equal(reset.status, 0, detail);
  }
  // Apply ledger first to avoid accounts-migration collision owning delhivery_courier_expenses.
  assert.equal(applyFile(expenseBase).status, 0, "courier expense ledger base");
  // Parcel migration uses non-idempotent ALTER; ignore if already shaped in other envs.
  applyFile(parcel);
  assert.equal(applyFile(accountsBase).status, 0, "accounts base tables");
  assert.equal(applyFile(migrationPath).status, 0, "first F78 apply");
  assert.equal(applyFile(migrationPath).status, 0, "second F78 apply");
  const cols = spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", String(port), "-u", "root", "-N", "-e",
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='${database}' AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME IN ('transaction_type','match_status','awb_number') ORDER BY COLUMN_NAME`],
    { encoding: "utf8", env }
  );
  assert.match(cols.stdout, /awb_number/);
  assert.match(cols.stdout, /match_status/);
  assert.match(cols.stdout, /transaction_type/);
});
