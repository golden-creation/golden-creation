/**
 * STEP 38-G2 — Official Delhivery WalletReport XLSX format verification.
 * Synthetic fixtures mirror provider layout. Optional live file from Downloads
 * (path only; workbook contents are never committed).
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
  DELHIVERY_PROTECTED_LIVE_AWB,
} from "../services/delhivery-finance-guards.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
} from "../services/delhivery-accounts.js";
import {
  cellAsProviderString,
  classifyWalletCharge,
  isShipmentAwbCandidate,
  parseDelhiveryWalletReportXlsx,
  parseWalletDescriptionJson,
  parseWalletTimestamp,
  persistWalletImport,
  previewOfficialWalletReport,
  previewWalletImport,
} from "../services/delhivery-wallet-reconciliation.js";
import {
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
} from "../services/delhivery-notification-integration.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultLivePath = path.join(
  os.homedir(),
  "Downloads",
  "WalletReport-17_12_2026-16_40_20.xlsx"
);
const livePath = process.env.GC_WALLET_REPORT_XLSX || defaultLivePath;

function liveWalletReportExpectations(filePath) {
  const name = path.basename(filePath || "");
  if (/WalletReport-30_12_2026/i.test(name)) {
    return {
      uniqueTransactions: 38,
      duplicateCount: 36,
      openingBalance: "-27.64",
      recharge: "1000.00",
      refunds: "977.53",
      deductions: "1579.99",
      closingBalance: "369.90",
      requireOrder108: false,
    };
  }
  return {
    uniqueTransactions: 13,
    duplicateCount: 12,
    openingBalance: "142.82",
    recharge: "500.00",
    refunds: "170.98",
    deductions: "651.59",
    closingBalance: "162.21",
    requireOrder108: true,
    expectedClosingBalance: "162.21",
  };
}

const DEDUCTION_HEADERS = [
  "Date & Time", "Miles", "AWB", "Txn ID", "Type", "Description", "Status",
  "Client", "Mode", "Zone", "Chargeable weight", "Shipment status", "Closure date",
];
const RECHARGE_HEADERS = [
  "Date & Time", "Miles", "Txn ID", "Bank Txn ID", "Type", "Status", "Wallet ID",
];

async function buildSyntheticWalletReport() {
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Total deductions", 651.59]);
  summary.addRow(["Total refunds", 170.98]);
  summary.addRow(["Total recharges", 500]);
  summary.addRow(["Opening balance", 142.82]);

  const deductions = [
    ["2026-12-16 14:48:32", "99.25", "48351010003194", "MTX-SYN-001", "debit",
      JSON.stringify({ zn: "A", cgm: 300, md: "S", pt: "COD", rs: 99.25, st: "Manifested", cod: 2425, wbn: "48351010003194" }),
      "success", "client", "S", "A", "300", "Manifested", ""],
    ["2026-12-16 14:10:20", "14.75", "EPVASL26262078-ndr", "MTX-SYN-002", "debit",
      JSON.stringify({ serial_number: "EPVASL26262078", description: { service_type: "VAS Services:NDR", remarks: "VAS: NDR Whatsapp Verification" }, user: "BIRD-Tech" }),
      "success", "client", "", "", "", "", ""],
    ["2026-12-15 14:42:52", "2.89", "48351010003183", "MTX-SYN-003", "debit",
      JSON.stringify({ description: { vas_type: "protect", vas_plan: "1" }, notes: "Protect VAS Deduction" }),
      "success", "client", "", "", "", "", ""],
    ["2026-12-15 14:42:52", "4.55", "48351010003172", "MTX-SYN-004", "debit",
      JSON.stringify({ description: { vas_type: "protect" }, notes: "Protect VAS Deduction" }),
      "success", "client", "", "", "", "", ""],
    ["2026-12-15 12:05:39", "42.01", "48351010003183", "MTX-SYN-005", "debit",
      JSON.stringify({ zn: "A", rs: 42.01, st: "Manifested", wbn: "48351010003183" }),
      "success", "client", "S", "A", "320", "Manifested", ""],
    ["2026-12-15 12:05:39", "59.14", "48351010003172", "MTX-SYN-006", "debit",
      JSON.stringify({ zn: "C2", rs: 59.14, st: "Manifested", wbn: "48351010003172" }),
      "success", "client", "S", "C2", "200", "Manifested", ""],
    ["2026-12-12 15:17:10", "0.82", "48351010003161", "MTX-SYN-007", "debit",
      JSON.stringify({ description: { vas_type: "protect" }, notes: "Protect VAS Deduction" }),
      "success", "client", "", "", "", "", ""],
    ["2026-12-12 15:17:10", "1.66", "48351010003150", "MTX-SYN-008", "debit",
      JSON.stringify({ description: { vas_type: "protect" }, notes: "Protect VAS Deduction" }),
      "success", "client", "", "", "", "", ""],
    ["2026-12-12 12:50:18", "65.98", "48351010003161", "MTX-SYN-009", "debit",
      JSON.stringify({ zn: "D1", rs: 65.98, st: "Manifested", wbn: "48351010003161" }),
      "success", "client", "S", "D1", "100", "Manifested", ""],
    ["2026-12-12 12:50:18", "65.98", "48351010003150", "MTX-SYN-010", "debit",
      JSON.stringify({ zn: "D2", rs: 65.98, st: "Manifested", wbn: "48351010003150" }),
      "success", "client", "S", "D2", "100", "Manifested", ""],
    // Miles 294.56 must win over Description.rs 1375
    ["2026-12-11 10:40:12", "294.56", "48351010003135", "MTX-SYN-011", "debit",
      JSON.stringify({ zn: "D1", cgm: 1157.0, sot: "D", md: "S", pt: "Pickup", rs: 1375.0, st: "DTO", wbn: "48351010003135" }),
      "success", "client", "S", "D1", "1157.0", "DTO", ""],
  ];

  for (const name of ["Deductions", "AWB Deductions"]) {
    const sheet = wb.addWorksheet(name);
    sheet.addRow(DEDUCTION_HEADERS);
    for (const row of deductions) sheet.addRow(row);
  }

  const refund = [
    "2026-12-11 23:51:33", "170.98", "48351010003135", "MTX-SYN-012", "credit",
    JSON.stringify({ zn: "D1", rs: 1375.0, st: "DTO", wbn: "48351010003135" }),
    "success", "client", "S", "D1", "1157.0", "DTO", "",
  ];
  for (const name of ["Refunds", "AWB Refunds"]) {
    const sheet = wb.addWorksheet(name);
    sheet.addRow(DEDUCTION_HEADERS);
    sheet.addRow(refund);
  }

  const recharges = wb.addWorksheet("Recharges");
  recharges.addRow(RECHARGE_HEADERS);
  recharges.addRow([
    "2026-12-12T12:47:57.878053+0000",
    "500.0",
    "MRC-SYN-013",
    "20261212010960000338491654172130799",
    "",
    "success",
    "ffd2dabe-ee12-11f0-b264-6ea47bd5d1de",
  ]);

  return wb;
}

test("F38-G2 gates stay OFF for persist, posting, and notifications", () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
});

test("F38-G2 helpers: Miles authority, safe JSON, AWB vs service ref, timestamps", () => {
  assert.equal(isShipmentAwbCandidate("48351010003194"), true);
  assert.equal(isShipmentAwbCandidate("EPVASL26262078-ndr"), false);
  assert.equal(isShipmentAwbCandidate("EPVASL26262078"), false);

  const okJson = parseWalletDescriptionJson("{\"rs\": 1375.0, \"st\": \"DTO\", \"cod\": 2425}");
  assert.equal(okJson.ok, true);
  assert.equal(okJson.descriptionRs, "1375.00");
  assert.equal(parseWalletDescriptionJson("{not-json").ok, false);

  assert.equal(classifyWalletCharge({
    sheetName: "Deductions",
    providerType: "debit",
    shipmentStatus: "Manifested",
    description: { st: "Manifested" },
  }), "manifested_shipment");
  assert.equal(classifyWalletCharge({
    sheetName: "Deductions",
    providerType: "debit",
    awbOrRef: "EPVASL1-ndr",
    description: { description: { remarks: "VAS: NDR Whatsapp Verification" } },
  }), "ndr_whatsapp");
  assert.equal(classifyWalletCharge({
    sheetName: "Deductions",
    description: { description: { vas_type: "protect" }, notes: "Protect VAS Deduction" },
  }), "protect_vas");
  assert.equal(classifyWalletCharge({
    sheetName: "Deductions",
    shipmentStatus: "DTO",
    description: { st: "DTO", rs: 1375 },
  }), "dto_deduction");
  assert.equal(classifyWalletCharge({ sheetName: "Refunds", providerType: "credit" }), "refund");
  assert.equal(classifyWalletCharge({ sheetName: "Recharges" }), "recharge");

  const naive = parseWalletTimestamp("2026-12-16 14:48:32");
  assert.equal(naive.timezoneSemantics, "unspecified");
  assert.equal(naive.hasExplicitOffset, false);
  assert.equal(naive.transactionDate, "2026-12-16");
  const aware = parseWalletTimestamp("2026-12-12T12:47:57.878053+0000");
  assert.equal(aware.timezoneSemantics, "explicit_offset");
  assert.equal(aware.hasExplicitOffset, true);
  assert.equal(aware.transactionDate, "2026-12-12");
  assert.notEqual(naive.timezoneSemantics, aware.timezoneSemantics);

  assert.equal(cellAsProviderString({ text: "48351010003194", value: 4.8351010003194e13 }), "48351010003194");
});

test("F38-G2 synthetic WalletReport reconciles to expected totals with sheet dedupe", async () => {
  const workbook = await buildSyntheticWalletReport();
  const parsed = await parseDelhiveryWalletReportXlsx(workbook, { expectedClosingBalance: "162.21" });
  assert.equal(parsed.reconciliation.openingBalance, "142.82");
  assert.equal(parsed.reconciliation.recharge, "500.00");
  assert.equal(parsed.reconciliation.refunds, "170.98");
  assert.equal(parsed.reconciliation.deductions, "651.59");
  assert.equal(parsed.reconciliation.closingBalance, "162.21");
  assert.equal(parsed.reconciliation.uniqueTransactions, 13);
  assert.equal(parsed.reconciliation.reconciliationDifference, "0.00");
  assert.ok(parsed.discardedDuplicates.length >= 12, "AWB duplicate sheets must be skipped by Txn ID");

  const dto = parsed.transactions.find((row) => row.walletReference === "MTX-SYN-011");
  assert.equal(dto.miles, "294.56");
  assert.equal(dto.descriptionRs, "1375.00");
  assert.equal(dto.usedDescriptionRsForAmount, false);
  assert.equal(dto.chargeClass, "dto_deduction");
  assert.equal(dto.amount, "-294.56");

  const ndr = parsed.transactions.find((row) => row.walletReference === "MTX-SYN-002");
  assert.equal(ndr.awbNumber, null);
  assert.equal(ndr.serviceReference, "EPVASL26262078-ndr");
  assert.equal(ndr.chargeClass, "ndr_whatsapp");
  assert.equal(ndr.matchStatus, "unmatched");

  const order108 = parsed.transactions.find((row) => row.awbNumber === DELHIVERY_PROTECTED_LIVE_AWB);
  assert.equal(order108.miles, "99.25");
  assert.equal(order108.observedCod, "2425.00");
  assert.equal(order108.isFinalCourierExpense, false);
  assert.equal(order108.chargeClass, "manifested_shipment");

  assert.equal(parsed.reconciliation.byChargeClass.manifested_shipment, "332.36");
  assert.equal(parsed.reconciliation.byChargeClass.protect_vas, "9.92");
  assert.equal(parsed.reconciliation.byChargeClass.ndr_whatsapp, "14.75");
  assert.equal(parsed.reconciliation.byChargeClass.dto_deduction, "294.56");
  assert.equal(parsed.reconciliation.byChargeClass.refund, "170.98");
  assert.equal(parsed.reconciliation.byChargeClass.recharge, "500.00");
});

test("F38-G2 preview + repeated import safety via provider Txn ID; never final expense", async () => {
  const workbook = await buildSyntheticWalletReport();
  const preview = await previewOfficialWalletReport(workbook, {
    expectedClosingBalance: "162.21",
    knownAwbs: [DELHIVERY_PROTECTED_LIVE_AWB, "48351010003183", "48351010003172", "48351010003161", "48351010003150", "48351010003135"],
  });
  assert.equal(preview.report.reconciliation.reconciliationDifference, "0.00");
  assert.equal(preview.report.uniqueTransactions, 13);
  assert.equal(preview.accepted, 13);
  assert.equal(preview.posted, false);
  assert.equal(preview.isFinalCourierExpense, false);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.order108Observation.walletDeduction, "99.25");
  assert.equal(preview.order108Observation.observedCod, "2425.00");
  assert.equal(preview.order108Observation.mutatesCourierExpense, false);
  assert.equal(preview.order108Observation.mutatesCodStatus, false);
  assert.ok(preview.unmatched >= 1);

  const blockedFinal = previewWalletImport([
    {
      walletReference: "MTX-SYN-001",
      transactionType: "deduction",
      amount: "-99.25",
      awb: DELHIVERY_PROTECTED_LIVE_AWB,
      isFinalCourierExpense: true,
    },
  ]);
  assert.equal(blockedFinal.results[0].ok, false);
  assert.ok(blockedFinal.results[0].errors.includes("wallet_not_final_courier_expense"));

  const first = previewWalletImport(preview.results.filter((r) => r.ok).map((r) => ({
    walletReference: r.normalized.walletReference,
    transactionType: r.normalized.transactionType,
    amount: r.normalized.amount,
    awb: r.normalized.awbNumber || "",
    providerReference: r.normalized.providerReference || "",
    serviceReference: r.normalized.serviceReference || "",
    chargeClass: r.normalized.chargeClass || "",
    transactionDate: r.normalized.transactionDate || "",
  })));
  assert.equal(first.accepted, 13);

  const repeated = previewWalletImport(
    first.results.filter((r) => r.ok).map((r) => ({
      walletReference: r.normalized.walletReference,
      transactionType: r.normalized.transactionType,
      amount: r.normalized.amount,
    })),
    { knownWalletRefs: first.results.filter((r) => r.ok).map((r) => r.normalized.walletReference) }
  );
  assert.equal(repeated.accepted, 0);
  assert.equal(repeated.rejected, 13);
  assert.ok(repeated.results.every((row) => row.errors.includes("duplicate_wallet_reference")));

  const persistDenied = await persistWalletImport(async () => ({}), [
    { walletReference: "MTX-SYN-001", transactionType: "deduction", amount: "-99.25" },
  ], {});
  assert.equal(persistDenied.ok, false);
  assert.ok(["PROVIDER_FORMAT_UNVERIFIED", "FINANCE_IMPORT_PERSIST_DISABLED"].includes(persistDenied.code));
});

test("F38-G2 live official WalletReport file reconciles when present locally", async (t) => {
  if (!fs.existsSync(livePath)) {
    t.skip(`official workbook not found at ${livePath}`);
    return;
  }
  const expected = liveWalletReportExpectations(livePath);
  const parseOptions = expected.expectedClosingBalance
    ? { expectedClosingBalance: expected.expectedClosingBalance }
    : {};
  const parsed = await parseDelhiveryWalletReportXlsx(livePath, parseOptions);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.openingBalance, expected.openingBalance);
  assert.equal(parsed.reconciliation.recharge, expected.recharge);
  assert.equal(parsed.reconciliation.refunds, expected.refunds);
  assert.equal(parsed.reconciliation.deductions, expected.deductions);
  assert.equal(parsed.reconciliation.closingBalance, expected.closingBalance);
  assert.equal(parsed.reconciliation.uniqueTransactions, expected.uniqueTransactions);
  assert.equal(parsed.discardedDuplicates.length, expected.duplicateCount);
  assert.equal(parsed.reconciliation.reconciliationDifference, "0.00");
  assert.equal(parsed.reconciliation.summarySheetDifference, "0.00");

  if (expected.requireOrder108) {
    const order108 = parsed.transactions.find((row) => row.awbNumber === DELHIVERY_PROTECTED_LIVE_AWB);
    assert.ok(order108);
    assert.equal(order108.miles, "99.25");
    assert.equal(order108.observedCod, "2425.00");
    assert.equal(order108.isFinalCourierExpense, false);

    const dto = parsed.transactions.find((row) => row.chargeClass === "dto_deduction");
    assert.ok(dto);
    assert.equal(dto.miles, "294.56");
    assert.notEqual(dto.miles, dto.descriptionRs);
  }

  const preview = await previewOfficialWalletReport(livePath, parseOptions);
  assert.equal(preview.accepted, expected.uniqueTransactions);
  assert.equal(preview.providerFormatVerified, false);
  assert.equal(preview.gates.financeImportPersistEnabled, false);

  // Sanitized artifact only — no raw workbook copy, no bank txn dump, no AWB/COD rows.
  const outDir = path.join(root, "..", "outputs", "step38g2-wallet-format");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "reconciliation-summary.json"), `${JSON.stringify({
    sourceFilename: path.basename(livePath),
    uniqueTransactions: parsed.reconciliation.uniqueTransactions,
    discardedDuplicateCount: parsed.discardedDuplicates.length,
    deductions: parsed.reconciliation.deductions,
    refunds: parsed.reconciliation.refunds,
    recharge: parsed.reconciliation.recharge,
    openingBalance: parsed.reconciliation.openingBalance,
    closingBalance: parsed.reconciliation.closingBalance,
    reconciliationDifference: parsed.reconciliation.reconciliationDifference,
    summarySheetDifference: parsed.reconciliation.summarySheetDifference,
    persistEnabled: false,
    providerFormatVerified: false,
  }, null, 2)}\n`);
});
