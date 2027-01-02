/**
 * WalletReport float-artifact normalization.
 * Sanitized fixtures only. Does not commit official workbooks or enable persist.
 */
import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
  moneyText,
} from "../services/delhivery-finance-guards.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED, DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED } from "../services/delhivery-accounts.js";
import {
  moneyFromWalletCell,
  normalizeWalletReportMoney,
  parseDelhiveryWalletReportXlsx,
  persistWalletImport,
  previewOfficialWalletReport,
  previewOfficialWalletReportUpload,
  previewWalletImport,
} from "../services/delhivery-wallet-reconciliation.js";

const DEDUCTION_HEADERS = [
  "Date & Time", "Miles", "AWB", "Txn ID", "Type", "Description", "Status",
  "Client", "Mode", "Zone", "Chargeable weight", "Shipment status", "Closure date",
];
const RECHARGE_HEADERS = [
  "Date & Time", "Miles", "Txn ID", "Bank Txn ID", "Type", "Status", "Wallet ID",
];

function deductionRow({ miles, awb, txnId, status = "Manifested" }) {
  return [
    "2026-12-30 10:00:00",
    miles,
    awb,
    txnId,
    "debit",
    JSON.stringify({ st: status, rs: 1, wbn: awb }),
    "success",
    "sanitized-client",
    "S",
    "A",
    "300",
    status,
    "",
  ];
}

function buildSanitizedDeductionMiles() {
  const miles = ["86.05000000000001"];
  for (let i = 0; i < 28; i += 1) miles.push("50.00");
  miles.push("93.94");
  return miles;
}

async function buildSanitizedThirtyEightTxnReport({ invalidMiles = null } = {}) {
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Total deductions", 1579.9899999999998]);
  summary.addRow(["Total refunds", "977.53"]);
  summary.addRow(["Total recharges", "1000.00"]);
  summary.addRow(["Opening balance", "-27.64"]);

  const deductionMiles = buildSanitizedDeductionMiles();
  if (invalidMiles) deductionMiles[1] = invalidMiles;
  const deductions = deductionMiles.map((miles, index) => deductionRow({
    miles,
    awb: `4835101999${String(index + 1).padStart(4, "0")}`,
    txnId: `MTX-SAN-D${String(index + 1).padStart(3, "0")}`,
  }));

  for (const name of ["Deductions", "AWB Deductions"]) {
    const sheet = wb.addWorksheet(name);
    sheet.addRow(DEDUCTION_HEADERS);
    for (const row of deductions) sheet.addRow(row);
  }

  const refundMiles = ["200.00", "200.00", "200.00", "200.00", "100.00", "77.53"];
  const refunds = refundMiles.map((miles, index) => deductionRow({
    miles,
    awb: `4835101888${String(index + 1).padStart(4, "0")}`,
    txnId: `MTX-SAN-R${String(index + 1).padStart(3, "0")}`,
    status: "DTO",
  }));
  for (const name of ["Refunds", "AWB Refunds"]) {
    const sheet = wb.addWorksheet(name);
    sheet.addRow(DEDUCTION_HEADERS);
    for (const row of refunds) sheet.addRow(row);
  }

  const recharges = wb.addWorksheet("Recharges");
  recharges.addRow(RECHARGE_HEADERS);
  recharges.addRow(["2026-12-30T10:00:00.000000+0000", "500.00", "MRC-SAN-001", "SANITIZED-BANK-1", "", "success", "wallet-sanitized"]);
  recharges.addRow(["2026-12-30T11:00:00.000000+0000", "500.00", "MRC-SAN-002", "SANITIZED-BANK-2", "", "success", "wallet-sanitized"]);
  return wb;
}

test("WalletReport parser gates stay OFF and global moneyText stays strict", () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.equal(moneyText("86.05000000000001", { allowNegative: true }), null);
  assert.equal(moneyText("86.051", { allowNegative: true }), null);
  assert.equal(moneyText("86.05", { allowNegative: true }), "86.05");
});

test("WalletReport parser normalizes only genuine provider float artifacts", () => {
  assert.equal(normalizeWalletReportMoney("86.05000000000001"), "86.05");
  assert.equal(normalizeWalletReportMoney("651.5899999999999"), "651.59");
  assert.equal(normalizeWalletReportMoney("-86.05000000000001"), "-86.05");
  assert.equal(normalizeWalletReportMoney(86.05000000000001), "86.05");
  assert.equal(normalizeWalletReportMoney("86.05"), "86.05");
  assert.equal(normalizeWalletReportMoney("1,000.00"), "1000.00");
  assert.equal(moneyFromWalletCell({ text: "86.05000000000001", value: "86.05000000000001" }), "86.05");

  assert.equal(normalizeWalletReportMoney("86.051"), null);
  assert.equal(normalizeWalletReportMoney("86.055"), null);
  assert.equal(normalizeWalletReportMoney("10.001"), null);
  assert.equal(normalizeWalletReportMoney("86.0501"), null);
  assert.equal(normalizeWalletReportMoney("86.0500001"), null);
  assert.equal(normalizeWalletReportMoney("1.005"), null);
  assert.equal(normalizeWalletReportMoney("abc"), null);
  assert.equal(normalizeWalletReportMoney("86.0500000000000000001"), null);
  assert.equal(normalizeWalletReportMoney(1e12), null);

  const manual = previewWalletImport([
    { walletReference: "W-STRICT-1", transactionType: "deduction", amount: "86.05000000000001" },
    { walletReference: "W-STRICT-2", transactionType: "deduction", amount: "1.999" },
  ]);
  assert.equal(manual.results[0].ok, false);
  assert.ok(manual.results[0].errors.includes("amount"));
  assert.equal(manual.results[1].ok, false);
});

test("sanitized 38-txn WalletReport reconciles expected official totals", async () => {
  const workbook = await buildSanitizedThirtyEightTxnReport();
  const parsed = await parseDelhiveryWalletReportXlsx(workbook);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.reconciliation.uniqueTransactions, 38);
  assert.equal(parsed.discardedDuplicates.length, 36);
  assert.equal(parsed.reconciliation.deductions, "1579.99");
  assert.equal(parsed.reconciliation.refunds, "977.53");
  assert.equal(parsed.reconciliation.recharge, "1000.00");
  assert.equal(parsed.reconciliation.closingBalance, "369.90");
  assert.equal(parsed.reconciliation.reconciliationDifference, "0.00");
  assert.equal(parsed.reconciliation.summarySheetDifference, "0.00");
  assert.equal(parsed.summary.openingBalance, "-27.64");
  assert.equal(parsed.summary.totalDeductions, "1579.99");

  const artifact = parsed.transactions.find((row) => row.walletReference === "MTX-SAN-D001");
  assert.equal(artifact.miles, "86.05");
  assert.equal(artifact.amount, "-86.05");

  const preview = await previewOfficialWalletReport(workbook);
  assert.equal(preview.accepted, 38);
  assert.equal(preview.posted, false);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.isFinalCourierExpense, false);

  const persistDenied = await persistWalletImport(async () => ({}), preview.results.filter((row) => row.ok).map((row) => ({
    walletReference: row.normalized.walletReference,
    transactionType: row.normalized.transactionType,
    amount: row.normalized.amount,
  })), {});
  assert.equal(persistDenied.ok, false);
});

test("sanitized WalletReport upload preview keeps persist and format verification OFF", async () => {
  const workbook = await buildSanitizedThirtyEightTxnReport();
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const preview = await previewOfficialWalletReportUpload({
    originalname: "WalletReport-30_12_2026-20_48_05.xlsx",
    mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: buffer.length,
    buffer,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.uniqueTransactions, 38);
  assert.equal(preview.duplicateCount, 36);
  assert.equal(preview.reconciliation.deductions, "1579.99");
  assert.equal(preview.reconciliation.refunds, "977.53");
  assert.equal(preview.reconciliation.recharge, "1000.00");
  assert.equal(preview.reconciliation.closingBalance, "369.90");
  assert.equal(preview.reconciliation.reconciliationDifference, "0.00");
  assert.equal(preview.reconciliation.summarySheetDifference, "0.00");
  assert.equal(preview.persistEnabled, false);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.posted, false);
});

test("WalletReport parser rejects genuine fractional-paise Miles without relaxing preview", async () => {
  const workbook = await buildSanitizedThirtyEightTxnReport({ invalidMiles: "86.051" });
  const parsed = await parseDelhiveryWalletReportXlsx(workbook);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.parseProblems.some((problem) => (problem.problems || []).includes("miles_invalid")));
  assert.equal(parsed.transactions.some((row) => row.miles === "86.05" && row.walletReference === "MTX-SAN-D002"), false);
});
