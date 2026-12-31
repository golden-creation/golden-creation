import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  OFFICIAL_FINANCE_CONTROLS,
  buildPreviewCsv,
  buildSessionCsv,
  filterPreviewRows,
  filterSessionPreviews,
  previewCell,
  previewExportName,
  previewRowsWithIssues,
  sessionDocumentRows,
  canPreviewOfficial,
  collectSessionPreviews,
  combineFinanceReports,
  describeFinanceWarning,
  describeDuplicates,
  describeFilenames,
  describeFinanceErrors,
  describeRounding,
  financeLabel,
  financeReportGroups,
  invoiceTotalRows,
  previewColumns,
  remittanceFromPreview,
  describeOfficialFinancePilotReadiness,
} from "./delhiveryOfficialFinanceUi.js";

const report = (freight = "0.00", extra = {}) => ({
  expenses: { freight, rto: "0.00", reverse: "0.00", otherCharges: "0.00", communicationVas: "0.00", protectVas: "0.00", vas: "0.00", taxable: freight, gst: "0.10", roundingDifference: "-0.01" },
  credits: { shortExcessAdjustment: "0.00", lostShipmentCommercial: "0.00", unclassified: "0.00", total: "0.00", walletCreditsExcluded: true },
  walletMovements: { available: false, deductions: "0.00", credits: "0.00", recharge: "0.00", includedInExpenses: false },
  codSettlements: { providerRemitted: "0.00", bankVerified: "0.00", pendingReconciliation: "0.00" },
  ...extra,
});

test("all official finance controls exist and require their main file", () => {
  assert.deepEqual(OFFICIAL_FINANCE_CONTROLS.map((c) => c.label), [
    "Official Domestic Invoice", "Official Communication VAS", "Official Protect VAS",
    "Credit / Debit Notes", "Official COD Remittance ZIP/CSV", "Official WalletReport", "Bank Credit Reconciliation",
  ]);
  assert.equal(canPreviewOfficial(OFFICIAL_FINANCE_CONTROLS[0], { pdf: {} }), false);
  assert.equal(canPreviewOfficial(OFFICIAL_FINANCE_CONTROLS[0], { csv: {} }), true);
  assert.equal(canPreviewOfficial(OFFICIAL_FINANCE_CONTROLS[5], {}), false);
  assert.equal(canPreviewOfficial(OFFICIAL_FINANCE_CONTROLS[5], { file: {} }), true);
  assert.equal(canPreviewOfficial(OFFICIAL_FINANCE_CONTROLS[6]), true);
  assert.equal(describeFilenames({ csv: { name: "a.csv" }, pdf: null }), "a.csv");
  for (const c of OFFICIAL_FINANCE_CONTROLS) assert.ok(previewColumns(c.kind).length);
});

test("errors, rounding and duplicates are readable", () => {
  assert.deepEqual(describeFinanceErrors({ validationErrors: [{ code: "X", message: "Bad" }, "Plain"] }), ["Bad", "Plain"]);
  assert.deepEqual(describeFinanceErrors(new Error("Offline")), ["Offline"]);
  assert.deepEqual(describeFinanceErrors({ validationErrors: [] }), []);
  assert.equal(describeRounding({ scope: "invoice", field: "total", expected: "6.50", actual: "6.49", difference: "0.01" }), "Invoice TOTAL: PDF 6.50, CSV 6.49, difference 0.01");
  assert.match(describeDuplicates({ count: 0, storageChecked: true }), /No duplicates/);
  assert.match(describeDuplicates({ count: 2 }), /2 duplicates/);
  assert.equal(invoiceTotalRows({ totals: { csv: { total: "1.00" }, pdf: null } }).at(-1).pdf, null);
  assert.equal(financeLabel("pending_reconciliation"), "Pending reconciliation");
});

test("reports keep categories separate and count each document once", () => {
  assert.deepEqual(financeReportGroups(report()).map((g) => g.title), ["Expenses", "Credits", "Wallet movements", "COD settlements"]);
  const a = { valid: true, kind: "domestic_invoice", document: { reference: "A" }, report: report("0.10") };
  const b = { valid: true, kind: "protect_vas", document: { reference: "B" }, report: report("0.20") };
  const combined = combineFinanceReports([a, a, b, { ...b, valid: false }, { ...b, kind: "bank_reconciliation" }, undefined]);
  assert.equal(combined.documents, 2);
  assert.equal(combined.expenses.freight, "0.30");
  assert.equal(combined.expenses.roundingDifference, "-0.02");
  assert.equal(combineFinanceReports([]), null);
  const note = (reference) => ({ valid: true, kind: "credit_debit_note", document: { reference } });
  assert.equal([note("N1"), note("N2"), note("N1"), a, a].reduce(collectSessionPreviews, []).length, 3);
  assert.equal(describeFinanceWarning({ code: "METADATA_MISSING", message: "not supplied: remittanceId, amount." }), "not supplied: remittance id, remittance amount.");
});

test("remittance carry-over leaves missing metadata blank", () => {
  const carried = remittanceFromPreview({ kind: "cod_remittance", valid: true, metadata: { remittanceId: "R1", transactionId: null } });
  assert.equal(carried.remittanceId, "R1");
  assert.equal(carried.transactionId, "");
  assert.equal(remittanceFromPreview({ kind: "cod_remittance", valid: false }), null);
});

test("admin page keeps the WalletReport preview beside the new controls", () => {
  const page = fs.readFileSync(new URL("../pages/DelhiveryManagement.jsx", import.meta.url), "utf8");
  assert.match(page, /Official WalletReport preview/);
  assert.match(page, /<DelhiveryOfficialFinance enabled=\{financeAccess\} status=\{status\} \/>/);
  assert.match(page, /Official finance import/);
  assert.match(page, /approved document manifest/);
});

const vas = {
  valid: true, kind: "communication_vas", validationErrors: [], validationErrorCount: 0, warnings: [],
  document: { reference: "EPVAS1", date: "2026-01-15", pdf: { gstRates: { cgst: 9 } } },
  totals: { csv: { cgst: "0.51", total: "6.49" }, pdf: { cgst: "0.50", total: "6.50" } },
  reconciliation: { status: "reconciled_with_rounding", totalDifference: "0.01", differences: { cgst: "-0.01", total: "0.01" } },
  roundingDiscrepancies: [{ scope: "row", field: "total", row: 1, expected: "1.77", actual: "1.78", difference: "-0.01" }],
  awbMatch: { unmatchedCount: 1 }, duplicates: { items: [] },
  rows: [{ row: 1, awb: "111", matchStatus: "matched", orderNumber: "901" }, { row: 2, awb: "222", matchStatus: "unmatched", messageId: "=cmd()" }],
  report: report("5.50"),
};

test("GST rates, differences and row issues are visible and filterable", () => {
  const cgst = invoiceTotalRows(vas).find((r) => r.label === "CGST");
  assert.deepEqual([cgst.rate, cgst.csv, cgst.pdf, cgst.difference], ["9%", "0.51", "0.50", "-0.01"]);
  for (const key of ["cgst", "sgst", "igst", "rowRounding"]) assert.ok(previewColumns("protect_vas").some(([, k]) => k === key));
  const rows = previewRowsWithIssues(vas);
  assert.equal(filterPreviewRows(rows, { issuesOnly: true }).length, 1);
  assert.equal(filterPreviewRows(rows, { match: "unmatched" })[0].awb, "222");
  assert.equal(filterPreviewRows(rows, { search: "901" })[0].awb, "111");
  const [cod] = previewRowsWithIssues({ rows: [{ row: 1, discrepancyCode: "partial_settlement" }], validationErrors: [{ row: 1, message: "Bad" }] });
  assert.equal(cod.issues, "Bad; Less than COD due");
  assert.equal(previewCell(cod, "discrepancyCode"), "Less than COD due");
  const bank = previewRowsWithIssues({ rows: [{ row: 1, bankReference: "X" }], unmatchedBankCredits: [{ bankReference: "X" }] });
  assert.equal(bank[0].issues, "Unmatched bank credit");
});

test("session documents filter and export with provider amounts intact", () => {
  const other = { ...vas, document: { reference: "EPVAS2", date: null }, roundingDiscrepancies: [], awbMatch: { unmatchedCount: 0 } };
  assert.equal([vas, other, vas].reduce(collectSessionPreviews, []).length, 2);
  assert.equal(filterSessionPreviews([vas, other], { from: "2026-01-01" }).length, 1);
  assert.equal(filterSessionPreviews([vas, other], { to: "2026-01-01" }).length, 0);
  assert.equal(filterSessionPreviews([vas, other], { issuesOnly: true }).length, 1);
  assert.equal(filterSessionPreviews([vas], { kind: "protect_vas" }).length, 0);
  const [doc] = sessionDocumentRows([vas]);
  assert.deepEqual([doc.basis, doc.total, doc.csvTotal, doc.difference], ["PDF", "6.50", "6.49", "0.01"]);
  assert.match(buildSessionCsv([vas]), /6\.50,6\.49,0\.01/);
  const csv = buildPreviewCsv(vas);
  assert.match(csv, /CGST,9%,0\.51,0\.50,-0\.01/);
  assert.match(csv, /row,total,1,1\.77,1\.78,-0\.01/);
  assert.match(csv, /'=cmd\(\)/);
  assert.match(buildPreviewCsv(vas, []), /Rows exported: 0 of 2/);
  assert.equal(previewExportName({ kind: "credit_debit_note", document: { reference: "A&B/1" } }), "delhivery-credit-debit-note-A-B-1.csv");
});

test("repeated remittance previews do not inflate combined totals", () => {
  const remittance = {
    valid: true,
    kind: "cod_remittance",
    document: { reference: "R99999999990001", date: "2026-01-10" },
    report: report("0.00", { codSettlements: { providerRemitted: "500.00", bankVerified: "0.00", pendingReconciliation: "500.00" } }),
  };
  const session = [remittance, remittance].reduce(collectSessionPreviews, []);
  assert.equal(session.length, 1);
  assert.equal(combineFinanceReports([remittance, remittance]).codSettlements.providerRemitted, "500.00");
  assert.equal(combineFinanceReports(session).codSettlements.pendingReconciliation, "500.00");
});

test("official finance pilot readiness stays closed until runtime and original files match", () => {
  const closed = describeOfficialFinancePilotReadiness({}, { kind: "domestic_invoice", document: { reference: "EPL26522705" }, files: { csvSha256: "a", pdfSha256: "b" } });
  assert.equal(closed.executionEnabled, false);
  assert.equal(closed.confirmAllowed, false);
  assert.match(closed.summary, /import OFF/);
  assert.match(closed.summary, /Admin allowlist missing/);
  assert.match(closed.summary, /Global persist remains OFF/);
  assert.match(closed.summary, /approved document manifest/);
  const ready = describeOfficialFinancePilotReadiness({
    officialFinancePilotRuntimeEnabled: true,
    officialFinancePilotGateClosed: false,
    officialFinancePilotExecutionEnabled: true,
    officialFinancePilotAdminAllowlistConfigured: true,
    officialFinancePilotInvoice: "EPL26522705",
    officialFinancePilotCsvSha256: "csvhash",
    officialFinancePilotPdfSha256: "pdfhash",
    officialFinancePilotManifest: [
      { kind: "domestic_invoice", identity: "EPL26522705", csvSha256: "csvhash", pdfSha256: "pdfhash" },
      { kind: "communication_vas", identity: "EPVASL26262078", csvSha256: "vascsv", pdfSha256: "vaspdf" },
    ],
  }, {
    kind: "domestic_invoice",
    document: { reference: "EPL26522705" },
    files: { csvSha256: "csvhash", pdfSha256: "pdfhash" },
  });
  assert.equal(ready.confirmAllowed, true);
  const vasReady = describeOfficialFinancePilotReadiness({
    officialFinancePilotRuntimeEnabled: true,
    officialFinancePilotExecutionEnabled: true,
    officialFinancePilotAdminAllowlistConfigured: true,
    officialFinancePilotManifest: [
      { kind: "communication_vas", identity: "EPVASL26262078", csvSha256: "vascsv", pdfSha256: "vaspdf" },
    ],
  }, {
    kind: "communication_vas",
    document: { reference: "EPVASL26262078" },
    files: { csvSha256: "vascsv", pdfSha256: "vaspdf" },
  });
  assert.equal(vasReady.confirmAllowed, true);
  const other = describeOfficialFinancePilotReadiness({
    officialFinancePilotRuntimeEnabled: true,
    officialFinancePilotExecutionEnabled: true,
    officialFinancePilotAdminAllowlistConfigured: true,
    officialFinancePilotInvoice: "EPL26522705",
    officialFinancePilotCsvSha256: "csvhash",
    officialFinancePilotPdfSha256: "pdfhash",
    officialFinancePilotManifest: [
      { kind: "domestic_invoice", identity: "EPL26522705", csvSha256: "csvhash", pdfSha256: "pdfhash" },
    ],
  }, {
    kind: "communication_vas",
    document: { reference: "EPVASLTEST01" },
    files: { csvSha256: "csvhash", pdfSha256: "pdfhash" },
  });
  assert.equal(other.confirmAllowed, false);
});
