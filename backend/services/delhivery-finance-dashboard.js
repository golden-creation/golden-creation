/**
 * Courier finance dashboard, Partial COD split, bank-credit matching,
 * and discrepancy sweep. Preview/list only. Never posts accounts or marks paid.
 */

import { moneyPaise, moneyText, rupees, clean } from "./delhivery-finance-guards.js";
import { describeFinanceImportGates } from "./delhivery-finance-guards.js";
import { evaluateFinanceImportExecutionGates } from "./delhivery-finance-execution-gate.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "./delhivery-accounts.js";

function moneyOrZero(value) {
  return moneyText(value || "0") || "0.00";
}

export function summarizeCodReceivables(rows = []) {
  const totals = {
    expectedCollection: 0,
    confirmedCollection: 0,
    settledAmount: 0,
    outstanding: 0,
    razorpayAdvance: 0,
  };
  for (const row of rows) {
    const expected = moneyPaise(row.expectedCollection || row.expected_collection || "0");
    const collected = moneyPaise(row.confirmedCollection || row.confirmed_collection || "0");
    const settled = moneyPaise(row.settledAmount || row.settled_amount || "0");
    totals.expectedCollection += expected;
    totals.confirmedCollection += collected;
    totals.settledAmount += settled;
    totals.outstanding += Math.max(0, collected - settled);
    totals.razorpayAdvance += moneyPaise(row.razorpayAdvance || row.amount_paid || row.amountPaid || "0");
  }
  return {
    expectedCollection: rupees(totals.expectedCollection),
    confirmedCollection: rupees(totals.confirmedCollection),
    settledAmount: rupees(totals.settledAmount),
    outstanding: rupees(totals.outstanding),
    razorpayAdvance: rupees(totals.razorpayAdvance),
    receivableCount: rows.length,
  };
}

export function summarizeCourierExpenses(rows = []) {
  const totals = {
    actual: 0,
    estimated: 0,
    forward: 0,
    reverse: 0,
    rto: 0,
    gst: 0,
    unmatchedAwb: 0,
  };
  for (const row of rows) {
    totals.actual += moneyPaise(row.actual || row.actual_amount || "0");
    totals.estimated += moneyPaise(row.estimated || row.estimated_amount || "0");
    totals.reverse += moneyPaise(row.reverse || row.reverse_amount || "0");
    totals.rto += moneyPaise(row.rto || row.rto_amount || "0");
    totals.gst += moneyPaise(row.gst || row.gst_amount || "0");
    const actual = moneyPaise(row.actual || row.actual_amount || "0");
    const reverse = moneyPaise(row.reverse || row.reverse_amount || "0");
    const rto = moneyPaise(row.rto || row.rto_amount || "0");
    totals.forward += Math.max(0, actual - reverse - rto);
    if (!clean(row.awbNumber || row.awb_number)) totals.unmatchedAwb += 1;
  }
  return {
    actual: rupees(totals.actual),
    estimated: rupees(totals.estimated),
    forward: rupees(totals.forward),
    reverse: rupees(totals.reverse),
    rto: rupees(totals.rto),
    gst: rupees(totals.gst),
    unmatchedAwb: totals.unmatchedAwb,
    expenseCount: rows.length,
    estimateIsNotActual: true,
  };
}

export function partialCodSplit(order = {}) {
  const paymentMode = clean(order.paymentMode || order.payment_method).toLowerCase();
  const orderTotal = moneyOrZero(order.orderTotal || order.total_amount || order.totalAmount);
  const razorpayAdvance = moneyOrZero(order.amountPaid || order.amount_paid || order.advance);
  const storedCodDue = moneyOrZero(order.codDue || order.cod_due);
  const isPartial = paymentMode.includes("partial");
  return {
    paymentMode: isPartial ? "partial-cod" : paymentMode || "unknown",
    orderTotal,
    razorpayAdvance: isPartial || paymentMode.includes("online") ? razorpayAdvance : "0.00",
    courierCodReceivable: isPartial || paymentMode.includes("cod") ? storedCodDue : "0.00",
    razorpayAdvanceIsNotCourierReceivable: true,
    marksPaid: false,
    changesRazorpay: false,
  };
}

export function previewBankCreditMatch({ settlements = [], bankCredits = [] } = {}) {
  const credits = (Array.isArray(bankCredits) ? bankCredits : []).map((row, index) => ({
    row: index + 1,
    bankReference: clean(row.bankReference || row.utr || row.utr_reference || row.bank_txn_id),
    amount: moneyText(row.amount || row.bankReceipt || "0"),
    verified: row.bankVerified === true || row.verified === true,
  }));
  const used = new Set();
  const results = (Array.isArray(settlements) ? settlements : []).map((row, index) => {
    const utr = clean(row.utr || row.utrReference || row.utr_reference);
    const remittance = moneyText(row.remittance || row.remittanceAmount || row.remittance_amount || "0");
    const errors = [];
    if (!utr) errors.push("missing_bank_credit_reference");
    if (remittance == null) errors.push("amount");
    const match = credits.find((credit) => credit.bankReference && credit.bankReference === utr);
    let matchStatus = "unmatched_bank_credit";
    if (match) {
      used.add(match.bankReference);
      if (match.amount !== remittance) {
        matchStatus = "amount_mismatch";
        errors.push("bank_amount_mismatch");
      } else if (match.verified !== true) {
        matchStatus = "bank_verification_pending";
        errors.push("bank_credit_unverified");
      } else {
        matchStatus = "matched";
      }
    } else if (utr) {
      errors.push("unmatched_bank_credit");
    }
    return {
      row: index + 1,
      utr,
      remittance,
      matchStatus,
      settled: matchStatus === "matched",
      errors,
      ok: matchStatus === "matched",
    };
  });
  const unmatchedCredits = credits.filter((credit) => credit.bankReference && !used.has(credit.bankReference));
  return {
    results,
    matched: results.filter((item) => item.matchStatus === "matched").length,
    unmatchedSettlements: results.filter((item) => item.matchStatus !== "matched").length,
    unmatchedBankCredits: unmatchedCredits,
    posted: false,
    marksPaid: false,
    marksSettledWithoutEvidence: false,
  };
}

export function sweepFinanceDiscrepancies({
  receivables = [],
  settlements = [],
  wallet = [],
  invoices = [],
  bankCredits = [],
} = {}) {
  const rows = [];
  for (const row of receivables) {
    const collected = moneyPaise(row.confirmedCollection || row.confirmed_collection || "0");
    const settled = moneyPaise(row.settledAmount || row.settled_amount || "0");
    if (collected > 0 && settled === 0) {
      rows.push({
        kind: "missing_settlement",
        awbNumber: clean(row.awbNumber || row.awb_number),
        orderNumber: clean(row.orderNumber || row.order_number),
        code: "COD_COLLECTED_UNSETTLED",
      });
    }
    if (clean(row.settlementStatus || row.settlement_status) === "discrepancy") {
      rows.push({
        kind: "settlement_discrepancy",
        awbNumber: clean(row.awbNumber || row.awb_number),
        orderNumber: clean(row.orderNumber || row.order_number),
        code: "COD_SETTLEMENT_DISCREPANCY",
      });
    }
  }
  const seenSettlements = new Set();
  for (const row of settlements) {
    const key = `${clean(row.settlementReference || row.settlement_reference)}|${clean(row.awb || row.awbNumber || row.awb_number)}`;
    if (seenSettlements.has(key)) {
      rows.push({ kind: "duplicate_settlement", awbNumber: clean(row.awb || row.awbNumber || row.awb_number), code: "DUPLICATE_SETTLEMENT" });
    }
    seenSettlements.add(key);
    if (clean(row.entryStatus || row.entry_status) === "unmatched") {
      rows.push({ kind: "unmatched_settlement", awbNumber: clean(row.awbNumber || row.awb_number), code: "UNKNOWN_AWB" });
    }
    if (!clean(row.utr || row.utrReference || row.utr_reference)) {
      rows.push({
        kind: "missing_bank_credit_reference",
        awbNumber: clean(row.awbNumber || row.awb_number),
        code: "MISSING_UTR",
      });
    }
  }
  for (const row of wallet) {
    if (clean(row.matchStatus || row.match_status) === "unmatched" || row.unmatched === true) {
      rows.push({
        kind: "unmatched_wallet",
        awbNumber: clean(row.awbNumber || row.awb_number),
        code: "UNMATCHED_WALLET",
        walletReference: clean(row.walletReference || row.wallet_reference),
      });
    }
  }
  for (const row of invoices) {
    if (!clean(row.awbNumber || row.awb_number)) {
      rows.push({
        kind: "unmatched_invoice_charge",
        invoiceReference: clean(row.invoiceReference || row.invoice_reference),
        code: "INVOICE_CHARGE_MISSING_AWB",
      });
    }
  }
  if (Array.isArray(bankCredits) && bankCredits.length) {
    const bankMatch = previewBankCreditMatch({ settlements, bankCredits });
    for (const item of bankMatch.results.filter((entry) => entry.matchStatus !== "matched")) {
      rows.push({
        kind: "unmatched_bank_credit",
        utr: item.utr,
        code: item.errors[0] || "UNMATCHED_BANK_CREDIT",
      });
    }
  }
  return {
    rows,
    missingSettlements: rows.filter((row) => row.kind === "missing_settlement").length,
    duplicateSettlements: rows.filter((row) => row.kind === "duplicate_settlement").length,
    unmatchedCharges: rows.filter((row) => row.kind.startsWith("unmatched")).length,
    posted: false,
    marksPaid: false,
  };
}

export function buildFinanceDashboard({
  receivables = [],
  expenses = [],
  wallet = [],
  env = process.env,
} = {}) {
  const gates = {
    ...describeFinanceImportGates(),
    ...evaluateFinanceImportExecutionGates({ env }),
    accountsPostingEnabled: DELHIVERY_ACCOUNTS_POSTING_ENABLED === true,
  };
  return {
    cod: summarizeCodReceivables(receivables),
    expenses: summarizeCourierExpenses(expenses),
    wallet: {
      transactionCount: wallet.length,
      unmatched: wallet.filter((row) => row.unmatched === true || clean(row.matchStatus) === "unmatched").length,
      recharge: rupees(wallet.filter((row) => clean(row.transactionType) === "recharge").reduce((sum, row) => sum + moneyPaise(row.amount || "0", { allowNegative: true }), 0)),
      deduction: rupees(wallet.filter((row) => clean(row.transactionType) === "deduction").reduce((sum, row) => sum + Math.abs(moneyPaise(row.amount || "0", { allowNegative: true })), 0)),
      walletIsNotFinalCourierExpense: true,
    },
    gates,
    posted: false,
    marksPaid: false,
    providerFormatVerified: gates.providerFormatVerified === true,
  };
}
