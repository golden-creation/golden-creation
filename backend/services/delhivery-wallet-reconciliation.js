/**
 * STEP 29-F78 — Delhivery wallet transaction reconciliation.
 * Import/list/match only. No invented provider wallet API.
 */

import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  WALLET_TRANSACTION_TYPES,
  assertFinanceImportPersistAllowed,
  assertNotProtectedLiveBackfill,
  assertSupportedCurrency,
  clean,
  moneyText,
  resolveFinanceProviderFormatVerified,
  toCsv,
  withFinanceImportTransaction,
  describeFinanceImportGates,
} from "./delhivery-finance-guards.js";

export function normalizeWalletTransactionRow(row = {}) {
  const problems = [];
  const walletReference = clean(row.walletReference || row.wallet_reference || row.reference);
  const transactionType = clean(row.transactionType || row.transaction_type || row.type || "adjustment").toLowerCase();
  const amount = moneyText(row.amount, { allowNegative: true });
  if (!walletReference) problems.push("wallet_reference_required");
  if (!WALLET_TRANSACTION_TYPES.includes(transactionType)) problems.push("transaction_type_invalid");
  if (amount == null) problems.push("amount");
  const currency = assertSupportedCurrency(row);
  if (!currency.ok) problems.push(currency.code);
  const awbNumber = clean(row.awb || row.awbNumber || row.awb_number);
  const providerReference = clean(row.providerReference || row.provider_reference || "");
  const orderId = row.orderId || row.order_id ? Number(row.orderId || row.order_id) : null;
  const transactionDate = clean(row.transactionDate || row.transaction_date || "");
  if (transactionDate && !/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) problems.push("transaction_date");
  const protectedCheck = assertNotProtectedLiveBackfill({
    orderNumber: clean(row.orderNumber || row.order_number),
    awb: awbNumber,
    treatObservedWalletAsActual: row.treatObservedWalletAsActual === true,
  });
  if (!protectedCheck.ok) problems.push(protectedCheck.code);
  if (problems.length) return { ok: false, problems };
  const matchStatus = awbNumber || providerReference || orderId
    ? (awbNumber ? "awb_linked" : "provider_linked")
    : "unmatched";
  return {
    ok: true,
    row: {
      walletReference,
      transactionType,
      amount,
      awbNumber: awbNumber || null,
      orderId: Number.isFinite(orderId) ? orderId : null,
      providerReference: providerReference || null,
      matchStatus,
      verified: row.verified === true,
      transactionDate: transactionDate || null,
    },
  };
}

export function previewWalletImport(rows = [], { knownAwbs = [], knownWalletRefs = [] } = {}) {
  const knownAwb = new Set(knownAwbs.map(clean));
  const knownRefs = new Set(knownWalletRefs.map(clean));
  const seen = new Set();
  const results = (Array.isArray(rows) ? rows : []).map((raw, index) => {
    const parsed = normalizeWalletTransactionRow(raw);
    const errors = parsed.ok ? [] : [...parsed.problems];
    if (parsed.ok) {
      if (seen.has(parsed.row.walletReference) || knownRefs.has(parsed.row.walletReference)) {
        errors.push("duplicate_wallet_reference");
      }
      seen.add(parsed.row.walletReference);
      if (parsed.row.awbNumber && knownAwb.size && !knownAwb.has(parsed.row.awbNumber)) {
        errors.push("unknown_awb");
      }
    }
    return {
      row: index + 1,
      ok: errors.length === 0,
      errors,
      matchStatus: parsed.ok ? parsed.row.matchStatus : "rejected",
      normalized: parsed.ok ? parsed.row : null,
    };
  });
  return {
    results,
    accepted: results.filter((item) => item.ok).length,
    rejected: results.filter((item) => !item.ok).length,
    unmatched: results.filter((item) => item.ok && item.matchStatus === "unmatched").length,
    posted: false,
    automaticImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    providerFormatVerified: resolveFinanceProviderFormatVerified({}),
    inventsProviderApi: false,
    gates: describeFinanceImportGates(),
  };
}

export async function persistWalletImport(query, rows = [], deps = {}) {
  const allowed = assertFinanceImportPersistAllowed(deps);
  if (!allowed.ok) {
    return { ok: false, code: allowed.code, inserted: 0, providerFormatVerified: false, message: allowed.message };
  }
  const preview = previewWalletImport(rows, deps);
  if (typeof query !== "function") {
    return { ok: false, code: "QUERY_REQUIRED", preview, inserted: 0 };
  }
  return withFinanceImportTransaction(query, deps, async (txQuery) => {
  const batchResult = await txQuery(
    `INSERT INTO delhivery_finance_import_batches
      (batch_type, source_filename, row_count, accepted_count, rejected_count, provider_format_verified, actor_admin_id)
     VALUES ('wallet', ?, ?, ?, ?, 0, ?)`,
    [
      clean(deps.sourceFilename || "wallet-import"),
      preview.results.length,
      preview.accepted,
      preview.rejected,
      deps.adminId || null,
    ]
  );
  const batchId = Number(batchResult?.insertId || 0);
  let inserted = 0;
  const duplicates = [];
  for (const item of preview.results) {
    if (!item.ok || !item.normalized) continue;
    const row = item.normalized;
    try {
      await txQuery(
        `INSERT INTO delhivery_wallet_transactions
          (wallet_reference, transaction_type, amount, awb_number, order_id, provider_reference, match_status, verified, import_batch_id, transaction_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.walletReference,
          row.transactionType,
          row.amount,
          row.awbNumber,
          row.orderId,
          row.providerReference,
          row.matchStatus,
          row.verified ? 1 : 0,
          batchId || null,
          row.transactionDate,
        ]
      );
      inserted += 1;
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") {
        duplicates.push(row.walletReference);
        continue;
      }
      throw error;
    }
  }
  return {
    ok: true,
    code: "",
    batchId,
    inserted,
    duplicates,
    preview,
    posted: false,
    changesAccounts: false,
    marksPaid: false,
    providerFormatVerified: true,
  };
  });
}

export async function listWalletTransactions(query, filter = {}) {
  const rows = await query(
    `SELECT id, wallet_reference, transaction_type, amount, awb_number, order_id, provider_reference,
            match_status, verified, import_batch_id, transaction_date, created_at
       FROM delhivery_wallet_transactions
      WHERE (? = '' OR match_status = ?)
        AND (? = '' OR transaction_type = ?)
        AND (? = '' OR awb_number = ?)
      ORDER BY id DESC
      LIMIT ?`,
    [
      clean(filter.matchStatus),
      clean(filter.matchStatus),
      clean(filter.transactionType),
      clean(filter.transactionType),
      clean(filter.awb),
      clean(filter.awb),
      Math.min(500, Math.max(1, Number(filter.limit) || 200)),
    ]
  );
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    walletReference: row.wallet_reference,
    transactionType: row.transaction_type,
    amount: row.amount,
    awbNumber: row.awb_number || "",
    orderId: row.order_id || null,
    providerReference: row.provider_reference || "",
    matchStatus: row.match_status,
    verified: Boolean(row.verified),
    importBatchId: row.import_batch_id || null,
    transactionDate: row.transaction_date,
    createdAt: row.created_at,
    unmatched: row.match_status === "unmatched",
  }));
}

export function exportWalletCsv(rows = []) {
  return toCsv(
    ["walletReference", "transactionType", "amount", "awbNumber", "orderId", "providerReference", "matchStatus", "verified", "transactionDate"],
    rows
  );
}
