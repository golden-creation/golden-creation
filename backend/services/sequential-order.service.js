import { CONFIRMED_PAYMENT_STATUSES } from "./payment-policy.js";

const COUNTER_NAME = "confirmed_order";
const MAX_VALUE = 18446744073709551615n;

export function formatSequentialOrderNo(value) {
  if (value === null || value === undefined || value === "") return "";
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return "";
  return text.length >= 2 ? text : text.padStart(2, "0");
}

export function confirmedPaymentSql(alias = "") {
  const column = `${alias ? `${alias}.` : ""}payment_status`;
  const values = CONFIRMED_PAYMENT_STATUSES.map((status) => `'${status}'`).join(", ");
  return `${column} IN (${values})`;
}

async function columnExists(query, table, column) {
  const rows = await query(
    `SELECT COLUMN_NAME
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?
      LIMIT 1`,
    [table, column]
  );
  return rows.length > 0;
}

export async function ensureSequentialOrderSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS sequential_order_counters (
      counter_name VARCHAR(32) NOT NULL,
      next_value BIGINT UNSIGNED NOT NULL,
      PRIMARY KEY (counter_name)
    ) ENGINE=InnoDB
  `);
  await query(
    `INSERT INTO sequential_order_counters (counter_name, next_value)
     VALUES (?, 1)
     ON DUPLICATE KEY UPDATE next_value = next_value`,
    [COUNTER_NAME]
  );
  if (!(await columnExists(query, "orders", "sequential_order_no"))) {
    await query(
      "ALTER TABLE orders ADD COLUMN sequential_order_no BIGINT UNSIGNED NULL"
    );
  }
  const indexes = await query(
    `SELECT INDEX_NAME
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'orders'
        AND INDEX_NAME = 'uq_orders_sequential_order_no'
      LIMIT 1`
  );
  if (!indexes.length) {
    await query(
      "ALTER TABLE orders ADD UNIQUE KEY uq_orders_sequential_order_no (sequential_order_no)"
    );
  }
}

function parseCounter(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text) || text === "0") {
    throw new Error("Sequential order counter is not initialized");
  }
  return BigInt(text);
}

export async function assignSequentialOrderNo(query, orderId) {
  const rows = await query(
    `SELECT id, payment_status, order_status, CAST(sequential_order_no AS CHAR) AS sequential_order_no
       FROM orders
      WHERE id = ?
      FOR UPDATE`,
    [orderId]
  );
  const order = rows[0];
  if (!order) return null;
  if (order.sequential_order_no != null && order.sequential_order_no !== "") {
    return formatSequentialOrderNo(order.sequential_order_no);
  }
  if (!CONFIRMED_PAYMENT_STATUSES.includes(order.payment_status)) return null;
  if (["Cancelled", "Failed", "Payment Failed"].includes(order.order_status)) return null;

  const locked = await query(
    `SELECT CAST(next_value AS CHAR) AS next_value
       FROM sequential_order_counters
      WHERE counter_name = ?
      FOR UPDATE`,
    [COUNTER_NAME]
  );
  if (!locked.length) throw new Error("Sequential order counter is not initialized");
  let candidate = parseCounter(locked[0].next_value);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (candidate > MAX_VALUE) throw new Error("Sequential order number is outside the safe range");
    const collision = await query(
      `SELECT id FROM orders WHERE sequential_order_no = ? AND id <> ? LIMIT 1`,
      [candidate.toString(), orderId]
    );
    if (!collision.length) break;
    candidate += 1n;
  }
  const updated = await query(
    `UPDATE orders
        SET sequential_order_no = ?
      WHERE id = ?
        AND sequential_order_no IS NULL`,
    [candidate.toString(), orderId]
  );
  if (Number(updated?.affectedRows || 0) < 1) {
    const current = await query(
      "SELECT CAST(sequential_order_no AS CHAR) AS sequential_order_no FROM orders WHERE id = ?",
      [orderId]
    );
    return formatSequentialOrderNo(current[0]?.sequential_order_no);
  }
  const reserved = await query(
    `UPDATE sequential_order_counters
        SET next_value = ?
      WHERE counter_name = ?
        AND next_value <= ?`,
    [ (candidate + 1n).toString(), COUNTER_NAME, candidate.toString() ]
  );
  if (Number(reserved?.affectedRows || 0) < 1) {
    throw new Error("Could not reserve the next sequential order number");
  }
  return formatSequentialOrderNo(candidate);
}

export async function backfillSequentialOrderNumbers(query) {
  const rows = await query(
    `SELECT id
       FROM orders
      WHERE sequential_order_no IS NULL
        AND ${confirmedPaymentSql()}
        AND order_status NOT IN ('Cancelled', 'Failed', 'Payment Failed')
      ORDER BY created_at ASC, id ASC`
  );
  const assigned = [];
  for (const row of rows) {
    assigned.push(await assignSequentialOrderNo(query, row.id));
  }
  return assigned;
}
