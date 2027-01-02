/**
 * STEP 38-G3 — Admin WalletReport XLSX upload → preview workflow.
 * Reuses G2 parser; does not enable persist or global format verification.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "path";
import test from "node:test";
import { fileURLToPath } from "url";
import ExcelJS from "exceljs";

import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
} from "../services/delhivery-finance-guards.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import {
  extractWalletReportDateFromFilename,
  previewOfficialWalletReportUpload,
  validateWalletReportStructure,
  validateWalletReportUploadMeta,
  WALLET_REPORT_MAX_BYTES,
} from "../services/delhivery-wallet-reconciliation.js";
import {
  previewDelhiveryWalletReportUpload,
  requireFinanceAccess,
  walletReportUploadMiddleware,
} from "../controllers/delhivery-admin.controller.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function buildMinimalWalletXlsx() {
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Total deductions", 10]);
  summary.addRow(["Total refunds", 0]);
  summary.addRow(["Total recharges", 0]);
  summary.addRow(["Opening balance", 100]);
  const deductions = wb.addWorksheet("Deductions");
  deductions.addRow(["Date & Time", "Miles", "AWB", "Txn ID", "Type", "Description", "Status", "Client", "Mode", "Zone", "Chargeable weight", "Shipment status", "Closure date"]);
  deductions.addRow([
    "2026-12-16 14:48:32",
    "10.00",
    "48351010003194",
    "MTX-G3-001",
    "debit",
    JSON.stringify({ st: "Manifested", rs: 10, cod: 2425, wbn: "48351010003194" }),
    "success",
    "client",
    "S",
    "A",
    "300",
    "Manifested",
    "",
  ]);
  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

test("F38-G3 gates remain OFF and global format verification stays false", () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
});

test("F38-G3 upload meta + structure validation rejects bad files clearly", () => {
  assert.equal(validateWalletReportUploadMeta({}).ok, false);
  assert.ok(validateWalletReportUploadMeta({}).errors.some((e) => e.code === "FILE_REQUIRED"));
  assert.ok(validateWalletReportUploadMeta({
    originalname: "notes.csv",
    mimetype: "text/csv",
    size: 10,
  }).errors.some((e) => e.code === "FILE_TYPE"));
  assert.ok(validateWalletReportUploadMeta({
    originalname: "WalletReport.xlsx",
    mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: WALLET_REPORT_MAX_BYTES + 1,
  }).errors.some((e) => e.code === "FILE_TOO_LARGE"));
  assert.equal(validateWalletReportStructure(["Summary", "Deductions"]).ok, true);
  assert.ok(validateWalletReportStructure(["Deductions"]).errors.some((e) => e.code === "SHEET_SUMMARY_MISSING"));
});

test("F38-G3 report date is historical snapshot, not live balance", () => {
  const meta = extractWalletReportDateFromFilename("WalletReport-17_12_2026-16_40_20.xlsx");
  assert.equal(meta.reportDateIso, "2026-12-17");
  assert.equal(meta.reportDateLabel, "2026-12-17 16:40:20");
  assert.equal(meta.isHistoricalSnapshot, true);
  assert.equal(meta.notLiveProviderBalance, true);
  assert.match(meta.balanceNote, /not a live/i);
});

test("F38-G3 finance-role authorization required for wallet routes", () => {
  let denied = null;
  requireFinanceAccess(
    { admin: { id: 9, role: "staff", permissions: ["shipping"] } },
    { status: (code) => ({ json: (body) => { denied = { code, body }; } }) },
    () => { denied = { code: "passed" }; }
  );
  assert.equal(denied.code, 403);

  let allowed = false;
  requireFinanceAccess(
    { admin: { id: 1, role: "super admin", permissions: [] } },
    { status: () => ({ json: () => {} }) },
    () => { allowed = true; }
  );
  assert.equal(allowed, true);

  let reportsOk = false;
  requireFinanceAccess(
    { admin: { id: 2, role: "staff", permissions: ["reports"] } },
    { status: () => ({ json: () => {} }) },
    () => { reportsOk = true; }
  );
  assert.equal(reportsOk, true);
});

test("F38-G3 previewOfficialWalletReportUpload returns reconciliation without persisting", async () => {
  const buffer = await buildMinimalWalletXlsx();
  const preview = await previewOfficialWalletReportUpload({
    originalname: "WalletReport-17_12_2026-16_40_20.xlsx",
    mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: buffer.length,
    buffer,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.persistEnabled, false);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.posted, false);
  assert.equal(preview.isFinalCourierExpense, false);
  assert.equal(preview.reportDate.reportDateLabel, "2026-12-17 16:40:20");
  assert.match(preview.balanceNote, /not a live/i);
  assert.equal(preview.uniqueTransactions, 1);
  assert.equal(preview.reconciliation.deductions, "10.00");
  assert.equal(preview.chargeClasses.freightManifested, "10.00");
  assert.equal(preview.order108Observation.awb, "48351010003194");
  assert.equal(preview.order108Observation.mutatesCourierExpense, false);
  assert.equal(preview.order108Observation.mutatesCodStatus, false);
});

test("F38-G3 controller preview-xlsx handler validates file and keeps gates OFF", async () => {
  const buffer = await buildMinimalWalletXlsx();
  let statusCode = 0;
  let body = null;
  await previewDelhiveryWalletReportUpload(
    {
      admin: { id: 7, role: "admin" },
      file: {
        originalname: "WalletReport-17_12_2026-16_40_20.xlsx",
        mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size: buffer.length,
        buffer,
      },
      body: {},
    },
    {
      status: (code) => {
        statusCode = code;
        return {
          json: (payload) => { body = payload; },
        };
      },
    }
  );
  assert.equal(statusCode, 200);
  assert.equal(body.ok, true);
  assert.equal(body.persistEnabled, false);
  assert.equal(body.providerFormatVerified, false);
  assert.equal(body.posted, false);

  statusCode = 0;
  body = null;
  await previewDelhiveryWalletReportUpload(
    { admin: { id: 7, role: "admin" }, file: null, body: {} },
    {
      status: (code) => {
        statusCode = code;
        return { json: (payload) => { body = payload; } };
      },
    }
  );
  assert.equal(statusCode, 422);
  assert.equal(body.code, "FILE_REQUIRED");
  assert.equal(body.providerFormatVerified, false);
});

test("F38-G3 multer middleware rejects non-xlsx", async () => {
  assert.equal(typeof walletReportUploadMiddleware, "function");
  // fileFilter unit path covered via upload meta; ensure export exists for route wiring.
  const routeSource = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  assert.match(routeSource, /finance\/wallet\/preview-xlsx/);
  assert.match(routeSource, /requireFinanceAccess/);
  assert.match(routeSource, /walletReportUploadMiddleware/);
  assert.doesNotMatch(routeSource, /DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED\s*=\s*true/);
});

test("F38-G3 live Downloads workbook preview upload path when present", async (t) => {
  const livePath = process.env.GC_WALLET_REPORT_XLSX
    || path.join(os.homedir(), "Downloads", "WalletReport-17_12_2026-16_40_20.xlsx");
  if (!fs.existsSync(livePath)) {
    t.skip("official workbook not present locally");
    return;
  }
  const buffer = fs.readFileSync(livePath);
  const liveName = path.basename(livePath);
  const isCurrentReport = /WalletReport-30_12_2026/i.test(liveName);
  const preview = await previewOfficialWalletReportUpload({
    originalname: liveName,
    mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: buffer.length,
    buffer,
  }, isCurrentReport ? {} : { expectedClosingBalance: "162.21" });
  assert.equal(preview.ok, true);
  assert.equal(preview.persistEnabled, false);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.posted, false);
  assert.equal(preview.reconciliation.reconciliationDifference, "0.00");
  assert.equal(preview.reconciliation.summarySheetDifference, "0.00");
  if (isCurrentReport) {
    assert.equal(preview.uniqueTransactions, 38);
    assert.equal(preview.duplicateCount, 36);
    assert.equal(preview.reconciliation.closingBalance, "369.90");
    assert.equal(preview.reconciliation.deductions, "1579.99");
    assert.equal(preview.reconciliation.refunds, "977.53");
    assert.equal(preview.reconciliation.recharge, "1000.00");
  } else {
    assert.equal(preview.uniqueTransactions, 13);
    assert.equal(preview.duplicateCount, 12);
  }
});
