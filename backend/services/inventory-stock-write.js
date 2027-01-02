import {
  auditReasonWithRequest,
  planDashboardStockWrite,
  proposedStockBalance,
  requestMarker,
} from "./inventory-dashboard.js";
import {
  historicalStockMovementLedgerReady,
  ledgerMovementKey,
  recordDurableLedgerEntry,
} from "./inventory-ledger.service.js";
import { convertWithVerifiedFactor, loadProductInventoryUom } from "./inventory-unit-config.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadVerifiedUnitFactor } from "./inventory-uom-conversion.service.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function pieceUnit(value) {
  const key = String(value || "").trim().toLowerCase().replace(/\s+/g, "");
  return !key || ["pcs", "pcs.", "pc", "piece", "pieces"].includes(key);
}

export function dashboardPostingIdentity({ requestId, bucket, productId }) {
  if (!requestId) return "";
  return ledgerMovementKey({
    identity: requestId,
    bucket,
    productId,
    variantId: 0,
    kind: "stock_adjustment",
    sequence: 0,
  });
}

async function ledgerReady(query) {
  try {
    return await historicalStockMovementLedgerReady(query);
  } catch {
    return { ok: false, reason: "ledger_probe_failed" };
  }
}

function productionLedgerRequired(reason, env = process.env) {
  const dbName = String(env.DB_NAME || "").trim();
  return dbName === "goldencreation_db" || reason === "ledger_probe_failed";
}

export async function findDuplicateByPostingIdentity(query, { productId, bucket, requestId }) {
  const identity = dashboardPostingIdentity({ requestId, bucket, productId });
  if (!identity) return null;
  const rows = await query(
    `SELECT id, signed_base_quantity, balance_after, posting_identity
       FROM inventory_stock_movements
      WHERE posting_identity = ?
      LIMIT 1`,
    [identity]
  );
  if (!rows[0]) return null;
  const next = number(rows[0].balance_after);
  const previous = next - number(rows[0].signed_base_quantity);
  return {
    previous_stock: previous,
    new_stock: next,
    posting_identity: rows[0].posting_identity,
  };
}

export async function findDuplicateStockRequest(query, { productId, bucket, requestId }) {
  const marker = requestMarker(requestId);
  if (!marker) return null;
  const rows = await query(
    `SELECT id, previous_stock, new_stock, reason, created_at
       FROM product_stock_audit_logs
      WHERE product_id = ? AND bucket = ? AND reason LIKE ?
      ORDER BY id DESC
      LIMIT 1`,
    [productId, bucket, `%${marker}%`]
  );
  return rows[0] || null;
}

export async function convertDashboardQuantity(query, { productId, quantity, uom }) {
  const enteredQuantity = number(quantity, NaN);
  if (!Number.isFinite(enteredQuantity)) throw httpError("Enter a valid stock quantity", 400);
  const productUom = await loadProductInventoryUom(query, productId).catch(() => ({ uom: "", blocked: true }));
  let enteredUnit = String(uom || productUom.uom || "").trim();
  if (!enteredUnit && productUom.config?.main_unit_id) {
    const units = await query("SELECT code FROM inventory_unit_master WHERE id = ? LIMIT 1", [productUom.config.main_unit_id]).catch(() => []);
    enteredUnit = String(units[0]?.code || "").trim();
  }
  enteredUnit = enteredUnit || "Pcs.";
  const factor = await loadVerifiedUnitFactor(query, { productId, unit: enteredUnit }).catch(() => ({
    ok: false,
    reason: "Verified UOM conversion is missing",
  }));
  if (!factor.ok) {
    const detection = await detectInventorySchema(query).catch(() => null);
    const historical = detection?.kind === SCHEMA_KIND.HISTORICAL;
    if (!historical && pieceUnit(enteredUnit) && (productUom.blocked || pieceUnit(productUom.uom) || !uom)) {
      return {
        quantity: enteredQuantity,
        originalQuantity: enteredQuantity,
        originalUnit: enteredUnit,
        factorToBase: 1,
        unitConfigVersionId: productUom.config?.id || null,
        converted: false,
      };
    }
    const reason = factor.reason || "Verified UOM conversion is missing";
    if (historical && reason === "Verified UOM conversion is missing") {
      if (productUom.reason === "missing_configuration_pointer") {
        throw httpError(`${reason}. A Super Admin must confirm this product's stock unit before saving stock.`, 422);
      }
      if (productUom.uom) {
        throw httpError(`${reason} for "${enteredUnit}". Use this product's verified unit (${productUom.uom}) or another configured unit.`, 422);
      }
    }
    throw httpError(reason, 422);
  }
  if (productUom.blocked && productUom.source === "product_unit_config_versions") {
    throw httpError(`Verified UOM conversion is missing. This product's unit configuration needs review (${productUom.reason}).`, 422);
  }
  const converted = convertWithVerifiedFactor({
    quantity: enteredQuantity,
    factorToBase: factor.factor,
    source: factor.source,
  });
  if (!converted.ok) throw httpError(converted.reason || "UOM conversion is blocked", 422);
  const baseQuantity = Number(converted.baseQuantity);
  if (!Number.isFinite(baseQuantity)) throw httpError("Converted inventory quantity is invalid", 422);
  return {
    quantity: baseQuantity,
    originalQuantity: enteredQuantity,
    originalUnit: enteredUnit,
    factorToBase: Number(factor.factor),
    unitConfigVersionId: factor.unitConfigVersionId || productUom.config?.id || null,
    converted: !pieceUnit(enteredUnit) || Number(factor.factor) !== 1,
  };
}

async function assertFractionalAllowed(query, productId, quantity) {
  const rows = await query(
    `SELECT c.allow_fractional
       FROM products p
       INNER JOIN product_unit_config_versions c ON c.id = p.active_unit_config_id
      WHERE p.id = ?
      LIMIT 1`,
    [productId]
  ).catch(() => []);
  if (!rows[0]) return;
  if (Number(rows[0].allow_fractional) === 0 && !Number.isInteger(Number(quantity))) {
    throw httpError("This product does not allow fractional quantities", 422);
  }
}

export async function lockPhysicalStockRow(query, productId, bucket) {
  const products = await query(
    "SELECT id, reorder_level FROM products WHERE id = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE",
    [productId]
  );
  if (!products[0]) throw httpError("Product was not found", 404);
  await query(
    `INSERT IGNORE INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, ?, 0, 0, ?)`,
    [productId, bucket, number(products[0].reorder_level, 0)]
  );
  const rows = await query(
    `SELECT id, stock_on_hand, reorder_level
       FROM product_stock_counts
      WHERE product_id = ? AND bucket = ?
      LIMIT 1
      FOR UPDATE`,
    [productId, bucket]
  );
  if (!rows[0]) throw httpError("Stock row was not found", 404);
  return {
    product: products[0],
    stock: rows[0],
    recorded: true,
  };
}

export async function writePhysicalStock(query, input = {}) {
  if (input.variantId) {
    throw httpError("Variant-level posting is blocked until a compatible stock identity model exists", 409);
  }
  const plan = planDashboardStockWrite(input);
  if (!plan.ok) throw httpError(plan.message, 400);
  const productId = Number(input.productId);
  if (!productId) throw httpError("Valid product is required", 400);

  const converted = await convertDashboardQuantity(query, {
    productId,
    quantity: plan.quantity,
    uom: input.uom || input.unit || input.inventoryUom,
  });
  await assertFractionalAllowed(query, productId, converted.quantity);

  const durable = await ledgerReady(query);
  if (!durable.ok && productionLedgerRequired(durable.reason)) {
    throw httpError(`Stock was not changed because the durable inventory ledger is not available: ${durable.reason}`, 503);
  }
  const locked = await lockPhysicalStockRow(query, productId, plan.bucket);
  const duplicate = durable.ok
    ? await findDuplicateByPostingIdentity(query, {
      productId,
      bucket: plan.bucket,
      requestId: plan.requestId,
    })
    : await findDuplicateStockRequest(query, {
      productId,
      bucket: plan.bucket,
      requestId: plan.requestId,
    });
  if (duplicate) {
    return {
      duplicate: true,
      productId,
      bucket: plan.bucket,
      previousStock: number(duplicate.previous_stock),
      stockOnHand: number(duplicate.new_stock),
      postingIdentity: duplicate.posting_identity || dashboardPostingIdentity({
        requestId: plan.requestId,
        bucket: plan.bucket,
        productId,
      }) || null,
      message: "Duplicate stock posting ignored",
    };
  }

  const current = number(locked.stock.stock_on_hand);
  const expected = input.expectedStockOnHand ?? input.expected_stock_on_hand ?? input.previousStock;
  if (expected !== undefined && expected !== null && String(expected).trim() !== "") {
    if (Number(expected) !== current) {
      throw httpError("Stock changed since this form was opened. Reload and try again.", 409);
    }
  }

  const preview = proposedStockBalance({
    mode: plan.mode,
    current,
    quantity: plan.mode === "set" ? undefined : converted.quantity,
    stockOnHand: plan.mode === "set" ? converted.quantity : undefined,
  });
  if (!preview.ok) throw httpError(preview.message, 400);

  const reorderInput = input.reorderLevel ?? input.reorder_level;
  const nextReorder = reorderInput === undefined || reorderInput === null || String(reorderInput).trim() === ""
    ? number(locked.stock.reorder_level, 0)
    : number(reorderInput, 0);
  if (nextReorder < 0) throw httpError("Low-stock level cannot be negative", 400);

  await query(
    `UPDATE product_stock_counts
        SET stock_on_hand = ?, reorder_level = ?
      WHERE product_id = ? AND bucket = ?`,
    [preview.proposed, nextReorder, productId, plan.bucket]
  );
  const postingIdentity = dashboardPostingIdentity({
    requestId: plan.requestId,
    bucket: plan.bucket,
    productId,
  });
  await query(
    `INSERT INTO product_stock_audit_logs
      (product_id, bucket, previous_stock, new_stock, previous_reorder_level, new_reorder_level,
       adjustment_type, quantity_delta, reason, changed_by, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      productId,
      plan.bucket,
      current,
      preview.proposed,
      locked.stock.reorder_level == null ? null : number(locked.stock.reorder_level),
      nextReorder,
      plan.mode,
      preview.proposed - current,
      durable.ok ? plan.reason : auditReasonWithRequest(plan.reason, plan.requestId),
      input.actorId || null,
      input.actor || "System",
    ]
  );

  if (durable.ok) {
    if (!postingIdentity) throw httpError("Stock request identity is required for durable posting", 400);
    if (!converted.unitConfigVersionId || !converted.factorToBase) {
      throw httpError("Verified UOM conversion is missing", 422);
    }
    try {
      await recordDurableLedgerEntry(query, {
        identity: plan.requestId,
        movementKey: postingIdentity,
        productId,
        bucket: plan.bucket,
        before: current,
        after: preview.proposed,
        kind: "stock_adjustment",
        originalQuantity: converted.originalQuantity,
        originalUnit: converted.originalUnit,
        factorToBase: converted.factorToBase,
        unitConfigVersionId: converted.unitConfigVersionId,
        actorId: input.actorId || null,
        reason: plan.reason,
      });
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062 || /Duplicate ledger entry/.test(error?.message || "")) {
        throw httpError("Duplicate stock posting ignored", 409);
      }
      throw error;
    }
  }

  return {
    duplicate: false,
    productId,
    bucket: plan.bucket,
    mode: plan.mode,
    previousStock: current,
    stockOnHand: preview.proposed,
    reason: plan.reason,
    requestId: plan.requestId || null,
    postingIdentity: postingIdentity || null,
    originalQuantity: converted.originalQuantity,
    originalUnit: converted.originalUnit,
    message: "Stock updated",
  };
}

export function createMemoryStockStore(seed = {}) {
  const products = new Map((seed.products || []).map((row) => [Number(row.id), { ...row }]));
  const stock = new Map();
  for (const row of seed.stock || []) {
    stock.set(`${row.productId}:${row.bucket}`, { ...row });
  }
  const audit = [...(seed.audit || [])];
  let nextAuditId = audit.length + 1;

  async function query(sql, values = []) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    if (text.includes("FROM information_schema.TABLES")) {
      return [{ n: 0 }];
    }
    if (text.includes("FROM information_schema.COLUMNS") || text.includes("FROM information_schema.STATISTICS")) {
      return [];
    }
    if (text.includes("FROM products") && text.includes("FOR UPDATE")) {
      const product = products.get(Number(values[0]));
      return product && !product.deleted_at ? [product] : [];
    }
    if (text.startsWith("INSERT IGNORE INTO product_stock_counts")) {
      const key = `${values[0]}:${values[1]}`;
      if (!stock.has(key)) {
        stock.set(key, {
          id: stock.size + 1,
          productId: Number(values[0]),
          bucket: values[1],
          stock_on_hand: 0,
          reorder_level: number(values[2], 0),
        });
      }
      return { affectedRows: 1 };
    }
    if (text.includes("FROM product_stock_counts") && text.includes("FOR UPDATE")) {
      const row = stock.get(`${values[0]}:${values[1]}`);
      return row ? [row] : [];
    }
    if (text.includes("FROM product_stock_audit_logs") && text.includes("reason LIKE")) {
      const marker = String(values[2] || "").replaceAll("%", "");
      return audit
        .filter((row) => Number(row.product_id) === Number(values[0]) && row.bucket === values[1] && String(row.reason || "").includes(marker))
        .slice(-1);
    }
    if (text.startsWith("UPDATE product_stock_counts")) {
      const key = `${values[2]}:${values[3]}`;
      const row = stock.get(key);
      if (!row) return { affectedRows: 0 };
      row.stock_on_hand = values[0];
      row.reorder_level = values[1];
      return { affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO product_stock_audit_logs")) {
      const row = {
        id: nextAuditId++,
        product_id: values[0],
        bucket: values[1],
        previous_stock: values[2],
        new_stock: values[3],
        previous_reorder_level: values[4],
        new_reorder_level: values[5],
        adjustment_type: values[6],
        quantity_delta: values[7],
        reason: values[8],
        changed_by: values[9],
        actor: values[10],
        created_at: new Date().toISOString(),
      };
      audit.push(row);
      return { insertId: row.id };
    }
    throw new Error(`Unexpected memory query: ${text}`);
  }

  return {
    query,
    products,
    stock,
    audit,
    snapshot(productId, bucket) {
      return stock.get(`${productId}:${bucket}`) || null;
    },
  };
}
