/**
 * Courier finance and COD settlement operational completion.
 * Isolated fixtures only. No production DB, persist, posting, or settlement writes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
} from "../services/delhivery-accounts.js";
import { normalizeCourierExpense } from "../services/courier-expenses.js";
import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
  assertFinanceImportPersistAllowed,
} from "../services/delhivery-finance-guards.js";
import {
  evaluateFinanceImportExecutionGates,
  isFinanceImportExecutionEnabled,
} from "../services/delhivery-finance-execution-gate.js";
import {
  buildCodReceivableRecord,
  deriveCodLifecycle,
  persistCodSettlementImport,
  previewCodSettlementImport,
} from "../services/delhivery-cod-settlement.js";
import { previewInvoiceImport } from "../services/delhivery-invoice-import.js";
import { persistWalletImport } from "../services/delhivery-wallet-reconciliation.js";
import {
  buildFinanceDashboard,
  partialCodSplit,
  previewBankCreditMatch,
  summarizeCodReceivables,
  summarizeCourierExpenses,
  sweepFinanceDiscrepancies,
} from "../services/delhivery-finance-dashboard.js";
import { auditModule, isCriticalAudit } from "../services/admin-audit.js";
import { isPickupRuntimeEnabled } from "../services/delhivery-pickup.js";
import { isNdrRuntimeEnabled } from "../services/delhivery-returns-operations-f80.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("finance persist, posting, and automatic settlement stay independently gated", () => {
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.equal(isFinanceImportExecutionEnabled({}), false);
  assert.equal(evaluateFinanceImportExecutionGates({
    env: { DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED: "true" },
  }).financeImportPersistEnabled, false);
  assert.equal(evaluateFinanceImportExecutionGates({
    sourceEnabled: true,
    env: {
      DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED: "true",
      DELHIVERY_FINANCE_IMPORT_GATE_CLOSED: "true",
    },
  }).financeImportPersistEnabled, false);
  const blocked = assertFinanceImportPersistAllowed({});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "PROVIDER_FORMAT_UNVERIFIED");
  assert.equal(isPickupRuntimeEnabled({}), false);
  assert.equal(isNdrRuntimeEnabled({}), false);
});

test("verified actual expenses stay shipment-wise and never copy estimates", () => {
  const missingInvoice = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "114.00",
    awbNumber: "TESTAWB1",
    orderNumber: "901",
  });
  assert.equal(missingInvoice.ok, false);
  const reverseRto = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "140.00",
    reverse: "40.00",
    rto: "25.00",
    gst: "18.00",
    invoiceReference: "INV-901",
    awbNumber: "TESTAWB1",
    orderNumber: "901",
  });
  assert.equal(reverseRto.ok, true);
  const summary = summarizeCourierExpenses([reverseRto.row]);
  assert.equal(summary.actual, "140.00");
  assert.equal(summary.reverse, "40.00");
  assert.equal(summary.rto, "25.00");
  assert.equal(summary.forward, "75.00");
  assert.equal(summary.estimateIsNotActual, true);
});

test("invoice preview validates GST breakdown and duplicate charge lines", () => {
  const preview = previewInvoiceImport([
    {
      invoiceReference: "INV-GST-1",
      chargeType: "forward",
      amount: "120.00",
      gst: "18.00",
      cgst: "9.00",
      sgst: "9.00",
      igst: "0.00",
      awbNumber: "TESTAWB1",
      expenseDate: "2026-12-16",
      state: "Delhi",
    },
    {
      invoiceReference: "INV-GST-1",
      chargeType: "forward",
      amount: "120.00",
      gst: "18.00",
      cgst: "9.00",
      sgst: "9.00",
      awbNumber: "TESTAWB1",
      expenseDate: "2026-12-16",
      state: "Delhi",
    },
    {
      invoiceReference: "INV-GST-2",
      chargeType: "rto",
      amount: "40.00",
      gst: "18.00",
      cgst: "9.00",
      sgst: "8.00",
      awbNumber: "TESTAWB2",
      expenseDate: "2026-12-16",
      state: "Delhi",
    },
  ]);
  assert.equal(preview.results[0].ok, true);
  assert.equal(preview.results[0].normalized.gstBreakdownVerified, true);
  assert.equal(preview.results[1].ok, false);
  assert.ok(preview.results[1].errors.includes("duplicate_invoice_line"));
  assert.equal(preview.results[2].ok, false);
  assert.ok(preview.results[2].errors.includes("gst_breakdown_mismatch"));
  assert.equal(preview.posted, false);
});

test("COD is not settled without verified bank evidence and Partial COD keeps Razorpay separate", () => {
  const lifecycle = deriveCodLifecycle({
    deliveryStatus: "Delivered",
    confirmedCollection: "400.00",
    settledAmount: "0.00",
    expectedCollection: "400.00",
  });
  assert.equal(lifecycle.collectionStatus, "collected");
  assert.equal(lifecycle.settlementStatus, "unsettled");
  assert.equal(lifecycle.outstanding, "400.00");

  const record = buildCodReceivableRecord({
    id: 901,
    order_number: "901",
    payment_method: "Partial COD",
    amount_paid: "100.00",
    total_amount: "500.00",
    cod_due: "400.00",
  }, {
    confirmedCollection: "400.00",
    settledAmount: "400.00",
    bankVerified: false,
  });
  assert.equal(record.settledAmount, "0.00");
  assert.equal(record.outstanding, "400.00");
  assert.equal(record.settlementStatus, "unsettled");
  assert.equal(record.razorpayAdvance, "100.00");

  const split = partialCodSplit({
    paymentMode: "Partial COD",
    orderTotal: "500.00",
    amountPaid: "100.00",
    codDue: "400.00",
  });
  assert.equal(split.razorpayAdvance, "100.00");
  assert.equal(split.courierCodReceivable, "400.00");
  assert.equal(split.razorpayAdvanceIsNotCourierReceivable, true);

  const missingUtr = previewCodSettlementImport([
    { awb: "TESTAWB1", settlementReference: "SET-1", remittance: "400.00", collected: "400.00", deduction: "0.00" },
  ], {
    knownAwbs: ["TESTAWB1"],
    ordersByAwb: { TESTAWB1: { id: 901, order_number: "901", payment_method: "Full COD", cod_due: "400.00" } },
  });
  assert.equal(missingUtr.results[0].ok, false);
  assert.ok(missingUtr.results[0].errors.includes("missing_utr"));

  const pendingBank = previewCodSettlementImport([
    { awb: "TESTAWB1", settlementReference: "SET-1", utr: "UTR1", remittance: "400.00", collected: "400.00", deduction: "0.00" },
  ], {
    knownAwbs: ["TESTAWB1"],
    ordersByAwb: { TESTAWB1: { id: 901, order_number: "901", payment_method: "Full COD", cod_due: "400.00" } },
  });
  assert.equal(pendingBank.results[0].ok, true);
  assert.equal(pendingBank.results[0].entry.bankVerified, false);
  assert.equal(pendingBank.results[0].entry.entryStatus, "bank_verification_pending");
  assert.equal(pendingBank.marksPaid, false);
});

test("bank credit matching requires verified reference and amount", () => {
  const unmatched = previewBankCreditMatch({
    settlements: [{ utr: "UTR1", remittance: "400.00" }],
    bankCredits: [{ bankReference: "UTR2", amount: "400.00", bankVerified: true }],
  });
  assert.equal(unmatched.results[0].matchStatus, "unmatched_bank_credit");
  assert.equal(unmatched.results[0].settled, false);

  const pending = previewBankCreditMatch({
    settlements: [{ utr: "UTR1", remittance: "400.00" }],
    bankCredits: [{ bankReference: "UTR1", amount: "400.00", bankVerified: false }],
  });
  assert.equal(pending.results[0].matchStatus, "bank_verification_pending");
  assert.equal(pending.marksSettledWithoutEvidence, false);

  const matched = previewBankCreditMatch({
    settlements: [{ utr: "UTR1", remittance: "400.00" }],
    bankCredits: [{ bankReference: "UTR1", amount: "400.00", bankVerified: true }],
  });
  assert.equal(matched.results[0].matchStatus, "matched");
  assert.equal(matched.posted, false);
  assert.equal(matched.marksPaid, false);
});

test("discrepancy sweep detects missing, duplicate, and unmatched finance rows", () => {
  const sweep = sweepFinanceDiscrepancies({
    receivables: [{
      awbNumber: "TESTAWB1",
      orderNumber: "901",
      confirmedCollection: "400.00",
      settledAmount: "0.00",
    }],
    settlements: [
      { settlementReference: "SET-1", awbNumber: "TESTAWB1", utr: "UTR1", remittanceAmount: "400.00" },
      { settlementReference: "SET-1", awbNumber: "TESTAWB1", utr: "UTR1", remittanceAmount: "400.00" },
      { settlementReference: "SET-2", awbNumber: "UNKNOWN", entryStatus: "unmatched" },
    ],
    wallet: [{ walletReference: "W1", matchStatus: "unmatched", unmatched: true, awbNumber: "" }],
    invoices: [{ invoiceReference: "INV-1", awbNumber: "" }],
  });
  assert.equal(sweep.missingSettlements, 1);
  assert.equal(sweep.duplicateSettlements, 1);
  assert.ok(sweep.rows.some((row) => row.kind === "unmatched_wallet"));
  assert.ok(sweep.rows.some((row) => row.kind === "unmatched_invoice_charge"));
  assert.ok(sweep.rows.some((row) => row.kind === "missing_bank_credit_reference"));
  assert.equal(sweep.posted, false);
});

test("finance dashboard summarizes COD, expenses, wallet, and closed gates", () => {
  const dashboard = buildFinanceDashboard({
    receivables: [{
      expectedCollection: "400.00",
      confirmedCollection: "400.00",
      settledAmount: "0.00",
      razorpayAdvance: "100.00",
    }],
    expenses: [{ actual: "140.00", estimated: "89.21", reverse: "40.00", rto: "25.00", gst: "18.00", awbNumber: "TESTAWB1" }],
    wallet: [
      { transactionType: "recharge", amount: "500.00", matchStatus: "matched" },
      { transactionType: "deduction", amount: "-114.00", matchStatus: "unmatched", unmatched: true },
    ],
    env: {},
  });
  assert.equal(dashboard.cod.outstanding, "400.00");
  assert.equal(dashboard.cod.razorpayAdvance, "100.00");
  assert.equal(dashboard.expenses.actual, "140.00");
  assert.equal(dashboard.wallet.recharge, "500.00");
  assert.equal(dashboard.wallet.deduction, "114.00");
  assert.equal(dashboard.wallet.unmatched, 1);
  assert.equal(dashboard.gates.financeImportPersistEnabled, false);
  assert.equal(dashboard.providerFormatVerified, false);
  assert.equal(dashboard.posted, false);
  const totals = summarizeCodReceivables([{ expectedCollection: "400.00", confirmedCollection: "400.00", settledAmount: "0.00" }]);
  assert.equal(totals.outstanding, "400.00");
});

test("persist paths refuse production writes while format and runtime gates stay closed", async () => {
  const wallet = await persistWalletImport(async () => {
    throw new Error("persist must not query");
  }, [{ walletReference: "W1", transactionType: "recharge", amount: "10.00" }]);
  assert.equal(wallet.ok, false);
  assert.equal(wallet.inserted, 0);
  const settlement = await persistCodSettlementImport(async () => {
    throw new Error("persist must not query");
  }, [{ awb: "TESTAWB1", settlementReference: "SET-1", utr: "UTR1", remittance: "400.00" }]);
  assert.equal(settlement.ok, false);
  assert.equal(settlement.inserted, 0);
});

test("finance routes, dashboard export, and audit mapping stay permissioned", () => {
  const routes = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  assert.match(routes, /router.get\("\/delhivery\/finance\/dashboard", requireFinanceAccess/);
  assert.match(routes, /router.get\("\/delhivery\/finance\/dashboard\/export", requireFinanceAccess/);
  assert.match(routes, /router.post\("\/delhivery\/finance\/bank-credits\/preview", requireFinanceAccess/);
  assert.match(routes, /finance\/wallet\/preview-xlsx/);
  assert.equal(auditModule("/delhivery/finance/dashboard"), "Reports");
  assert.equal(auditModule("/delhivery/expenses"), "Reports");
  assert.equal(auditModule("/delhivery/status"), "Shipping");
  assert.equal(isCriticalAudit("POST", "/delhivery/finance/wallet/import"), true);
  assert.equal(isCriticalAudit("POST", "/delhivery/expenses"), true);
});
