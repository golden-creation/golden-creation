import crypto from "node:crypto";
import { canApproveCounts } from "./physical-count.service.js";
import { withInventoryWorkflowLock } from "./busy-correction-approval.service.js";
import { getConnection, connectionQuery } from "./commerce.service.js";
import { ADJUSTMENT_REASONS } from "./inventory-movement-engine.js";
import {
  applyPhysicalDelta,
  hydratePostingLine,
  isolatedPostingEnabled,
  postingIdentityExists,
  postingSchemaReady,
  readCombinedStock,
  recordPostingIdentity,
  requireIsolatedPosting,
  requireInternalOrIsolatedTransferPosting,
  websiteOrderAlreadyDeducted,
  POSTING_GATES,
} from "./inventory-posting-engine.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function postingRef(kind, identity) {
  return `POST-${sha256(`${kind}|${identity}`).slice(0, 35)}`;
}

async function withPostingTransaction(work) {
  const connection = await getConnection();
  const query = (sql, values = []) => connectionQuery(connection, sql, values);
  try {
    await connectionQuery(connection, "START TRANSACTION");
    const result = await work(query);
    await connectionQuery(connection, "COMMIT");
    return result;
  } catch (error) {
    await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

function requireApprover(admin) {
  if (!canApproveCounts(admin)) throw httpError("Inventory posting requires approval permission", 403);
}

export async function postingGates(query, env = process.env) {
  const isolated = isolatedPostingEnabled(env);
  const ready = isolated ? await postingSchemaReady(query).catch(() => ({ ok: false })) : { ok: false };
  return {
    ...POSTING_GATES,
    isolatedPostingEnabled: Boolean(isolated && ready.ok),
    productionPostingEnabled: false,
    schemaCompatible: Boolean(ready.ok),
  };
}

export async function postApprovedCounts(query, { bucket, lines = [], sessionRef, expected = {} } = {}, admin = null) {
  requireApprover(admin);
  await requireIsolatedPosting(query);
  if (!["shop", "warehouse"].includes(bucket)) throw httpError("Approved counts are limited to Shop and Warehouse", 422);
  return withInventoryWorkflowLock(query, "POST-COUNT-LOCK", () => withPostingTransaction(async (tx) => {
    const identity = postingRef("count", sessionRef || JSON.stringify(lines));
    const existing = await postingIdentityExists(tx, identity);
    if (existing) return { idempotentReplay: true, posted: false, identity };
    const hydrated = [];
    for (const line of lines) {
      if (line.newCount === "" || line.newCount == null) continue;
      hydrated.push(await hydratePostingLine(tx, { ...line, quantity: line.newCount }));
    }
    if (!hydrated.length) throw httpError("At least one counted quantity is required", 422);
    const posted = [];
    for (const [index, line] of hydrated.entries()) {
      posted.push(await applyPhysicalDelta(tx, {
        ...line,
        bucket,
        setQuantity: Number(line.conversion.quantity),
        requireRecorded: false,
        expectedBefore: expected[`${line.productId}:${line.variantId || 0}:${bucket}`],
        adjustmentType: "count_approval",
        reason: `Approved ${bucket} count ${sessionRef || ""}`.trim(),
        reference: sessionRef,
        ledgerIdentity: identity,
        ledgerSequence: index + 1,
        itemCode: line.itemCode || line.sku,
      }, admin));
    }
    await recordPostingIdentity(tx, {
      identity,
      status: "posted",
      actorId: admin?.id,
      payload: { kind: "count", bucket, sessionRef, lines: posted, websiteStockChanged: false, busyBookStockChanged: false },
    });
    return { posted: true, identity, lines: posted, websiteStockChanged: false, busyBookStockChanged: false };
  }));
}

export async function postManualTransactions(query, { importType, lines = [], clientRequestId } = {}, admin = null) {
  requireApprover(admin);
  await requireIsolatedPosting(query);
  if (!["purchase", "sales"].includes(importType)) throw httpError("Manual posting supports purchase and sales", 422);
  return withInventoryWorkflowLock(query, "POST-TXN-LOCK", () => withPostingTransaction(async (tx) => {
    if (!lines.length) throw httpError("At least one transaction line is required", 422);
    const identity = postingRef(importType, clientRequestId || JSON.stringify(lines.map((line) => line.stableVoucherLineIdentity || line)));
    const existing = await postingIdentityExists(tx, identity);
    if (existing) return { idempotentReplay: true, posted: false, identity };
    const prepared = [];
    for (const line of lines) {
      const hydrated = await hydratePostingLine(tx, line);
      const stable = line.stableVoucherLineIdentity || `${importType}|${line.voucherNo}|${line.voucherLineId}|${line.itemCode}`;
      prepared.push({ line, hydrated, stable, lineIdentity: postingRef("voucher", stable) });
    }
    const posted = [];
    for (const item of prepared) {
      if (await postingIdentityExists(tx, item.lineIdentity)) {
        throw httpError("Duplicate voucher line already posted", 409);
      }
      if (importType === "sales" && await websiteOrderAlreadyDeducted(tx, item.line.websiteOrderRef, item.hydrated.productId)) {
        posted.push({ skipped: true, reason: "website_order_already_deducted", stable: item.stable });
        continue;
      }
      const bucket = item.line.bucket || (importType === "purchase" ? "warehouse" : "shop");
      const delta = importType === "purchase" ? item.hydrated.conversion.quantity : -item.hydrated.conversion.quantity;
      const result = await applyPhysicalDelta(tx, {
        ...item.hydrated,
        bucket,
        delta,
        adjustmentType: importType === "purchase" ? "manual_purchase" : "manual_sale",
        reason: `${importType} ${item.line.voucherNo || ""}`.trim(),
        reference: item.stable,
        ledgerIdentity: item.lineIdentity,
        itemCode: item.line.itemCode,
      }, admin);
      await recordPostingIdentity(tx, {
        identity: item.lineIdentity,
        status: "posted",
        actorId: admin?.id,
        payload: { kind: importType, stable: item.stable, lines: [result] },
      });
      posted.push(result);
    }
    await recordPostingIdentity(tx, {
      identity,
      status: "posted",
      actorId: admin?.id,
      payload: { kind: importType, lines: posted, websiteStockChanged: false, busyBookStockChanged: false },
    });
    return { posted: true, identity, lines: posted, websiteStockChanged: false, busyBookStockChanged: false };
  }));
}

export async function postStockTransfer(query, payload = {}, admin = null) {
  requireApprover(admin);
  await requireInternalOrIsolatedTransferPosting(query, {
    sourceBucket: payload.sourceBucket,
    destinationBucket: payload.destinationBucket,
    approvedWorkflow: payload.approvedWorkflow === true,
  });
  return withInventoryWorkflowLock(query, "POST-XFER-LOCK", () => withPostingTransaction(async (tx) => {
    const source = payload.sourceBucket;
    const destination = payload.destinationBucket;
    if (!["shop", "warehouse"].includes(source) || !["shop", "warehouse"].includes(destination) || source === destination) {
      throw httpError("Transfers are limited to Shop and Warehouse", 422);
    }
    const identity = postingRef("transfer", payload.clientRequestId || JSON.stringify(payload));
    if (await postingIdentityExists(tx, identity)) return { idempotentReplay: true, posted: false, identity };
    const lines = payload.lines || [];
    if (!lines.length) throw httpError("At least one transfer line is required", 422);
    const hydrated = [];
    for (const line of lines) hydrated.push({ line, hydrated: await hydratePostingLine(tx, line) });
    const posted = [];
    for (const item of hydrated) {
      const before = await readCombinedStock(tx, item.hydrated);
      const sourceAfter = await applyPhysicalDelta(tx, {
        ...item.hydrated,
        bucket: source,
        delta: -item.hydrated.conversion.quantity,
        expectedBefore: item.line.expectedSource,
        adjustmentType: "transfer_out",
        reason: `Transfer ${source} to ${destination}`,
        ledgerIdentity: identity,
        ledgerSequence: 1,
        itemCode: item.line.itemCode,
      }, admin);
      const destAfter = await applyPhysicalDelta(tx, {
        ...item.hydrated,
        bucket: destination,
        delta: item.hydrated.conversion.quantity,
        requireRecorded: false,
        expectedBefore: item.line.expectedDestination,
        adjustmentType: "transfer_in",
        reason: `Transfer ${source} to ${destination}`,
        ledgerIdentity: identity,
        ledgerSequence: 2,
        itemCode: item.line.itemCode,
      }, admin);
      const after = await readCombinedStock(tx, item.hydrated);
      if (before.combined !== after.combined) throw httpError("Transfer changed combined physical stock", 409);
      posted.push({ sourceAfter, destAfter, combinedBefore: before.combined, combinedAfter: after.combined });
    }
    await recordPostingIdentity(tx, {
      identity,
      status: "posted",
      actorId: admin?.id,
      payload: { kind: "transfer", source, destination, lines: posted, websiteStockChanged: false },
    });
    return { posted: true, identity, lines: posted, companyStockConserved: true };
  }));
}

function adjustmentDelta(line, quantity) {
  const reason = String(line.reason || "").trim();
  if (reason && !ADJUSTMENT_REASONS.includes(reason) && reason !== "btc_resolution") {
    throw httpError("Adjustment reason is required", 422);
  }
  if (!reason) throw httpError("Adjustment reason is required", 422);
  const decrease = ["damaged", "missing", "supplier_return", "write_off"].includes(reason)
    || line.direction === "decrease"
    || line.operation === "remove";
  const increase = ["excess", "counting_correction"].includes(reason)
    || line.direction === "increase"
    || line.operation === "add"
    || reason === "btc_resolution";
  if (decrease) return -quantity;
  if (increase) return quantity;
  throw httpError("Adjustment direction is required", 422);
}

export async function postInventoryAdjustment(query, payload = {}, admin = null) {
  requireApprover(admin);
  await requireIsolatedPosting(query);
  return withInventoryWorkflowLock(query, "POST-ADJ-LOCK", () => withPostingTransaction(async (tx) => {
    const lines = payload.lines || [payload];
    if (!lines.length) throw httpError("At least one adjustment line is required", 422);
    const identity = postingRef("adjustment", payload.clientRequestId || JSON.stringify(lines));
    if (await postingIdentityExists(tx, identity)) return { idempotentReplay: true, posted: false, identity };
    const hydrated = [];
    for (const line of lines) {
      if (!line.reason) throw httpError("Adjustment reason is required", 422);
      hydrated.push({ line, hydrated: await hydratePostingLine(tx, line) });
    }
    const posted = [];
    for (const [index, item] of hydrated.entries()) {
      posted.push(await applyPhysicalDelta(tx, {
        ...item.hydrated,
        bucket: item.line.bucket || "shop",
        delta: adjustmentDelta(item.line, item.hydrated.conversion.quantity),
        expectedBefore: item.line.expectedBefore,
        adjustmentType: item.line.direction === "increase" || ["excess", "counting_correction"].includes(item.line.reason) ? "stock_addition" : "stock_removal",
        reason: item.line.reason,
        ledgerIdentity: identity,
        ledgerSequence: index + 1,
        itemCode: item.line.itemCode,
      }, admin));
    }
    await recordPostingIdentity(tx, {
      identity,
      status: "posted",
      actorId: admin?.id,
      payload: { kind: payload.kind || "adjustment", lines: posted, websiteStockChanged: false },
    });
    return { posted: true, identity, lines: posted };
  }));
}

export async function postBtcResolution(query, payload = {}, admin = null) {
  return postInventoryAdjustment(query, {
    ...payload,
    kind: "btc",
    clientRequestId: payload.clientRequestId,
    lines: (payload.lines || [payload]).map((line) => ({
      ...line,
      reason: line.reason || "btc_resolution",
      direction: line.direction || "decrease",
      operation: line.operation || "remove",
    })),
  }, admin);
}

export async function reverseIsolatedPosting(query, identity, admin = null, reason = "") {
  requireApprover(admin);
  if (!String(reason || "").trim()) throw httpError("Reversal reason is required", 422);
  await requireIsolatedPosting(query);
  return withInventoryWorkflowLock(query, "POST-REV-LOCK", () => withPostingTransaction(async (tx) => {
    const existing = await postingIdentityExists(tx, identity);
    if (!existing) throw httpError("Posted inventory record was not found", 404);
    if (existing.status === "reversed") throw httpError("This posting was already reversed", 409);
    const payload = existing.payload || {};
    const lines = payload.lines || [];
    const restored = [];
    for (const [index, line] of lines.entries()) {
      if (line.skipped) continue;
      if (line.sourceAfter && line.destAfter) {
        restored.push(await applyPhysicalDelta(tx, {
          productId: line.sourceAfter.productId,
          variantId: line.sourceAfter.variantId,
          bucket: line.sourceAfter.bucket,
          quantity: Math.abs(line.sourceAfter.after - line.sourceAfter.before),
          uom: "Pcs.",
          verifiedUom: "Pcs.",
          setQuantity: line.sourceAfter.before,
          adjustmentType: "reversal",
          reason,
          ledgerIdentity: `${identity}:rev`,
          ledgerSequence: 1,
          itemCode: line.sourceAfter.itemCode || line.itemCode,
        }, admin));
        restored.push(await applyPhysicalDelta(tx, {
          productId: line.destAfter.productId,
          variantId: line.destAfter.variantId,
          itemCode: line.destAfter.itemCode || line.itemCode,
          bucket: line.destAfter.bucket,
          quantity: Math.abs(line.destAfter.after - line.destAfter.before),
          uom: "Pcs.",
          verifiedUom: "Pcs.",
          setQuantity: line.destAfter.before,
          adjustmentType: "reversal",
          reason,
          ledgerIdentity: `${identity}:rev`,
          ledgerSequence: 2,
        }, admin));
        continue;
      }
      restored.push(await applyPhysicalDelta(tx, {
        productId: line.productId,
        variantId: line.variantId,
        bucket: line.bucket,
        quantity: Math.abs((line.after ?? 0) - (line.before ?? 0)),
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        setQuantity: line.before,
        adjustmentType: "reversal",
        reason,
        ledgerIdentity: `${identity}:rev`,
        ledgerSequence: index + 1,
        itemCode: line.itemCode,
      }, admin));
    }
    const updated = await tx(
      "UPDATE inventory_sheet_sync_history SET status = 'reversed', error_json = ? WHERE id = ? AND status = 'posted'",
      [JSON.stringify({ ...payload, reversed: true, reversalReason: reason, restored }), existing.id]
    );
    if (Number(updated?.affectedRows || 0) !== 1) throw httpError("Posting changed during reversal", 409);
    return { reversed: true, identity, lines: restored };
  }));
}

export { readCombinedStock, isolatedPostingEnabled };
