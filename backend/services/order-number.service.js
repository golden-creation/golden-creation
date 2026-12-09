const COUNTER_NAME = "customer_order";
const PRODUCTION_DATABASE = "goldencreation_db";

const ENSURE_COUNTER_SQL = `
  CREATE TABLE IF NOT EXISTS order_number_counters (
    counter_name VARCHAR(32) NOT NULL,
    next_value BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (counter_name)
  ) ENGINE=InnoDB
`;

export function orderCounterMigrationAllowed(env = process.env) {
  return String(env.DB_NAME || "") !== PRODUCTION_DATABASE;
}

export async function ensureOrderNumberCounter(query, env = process.env) {
  if (!orderCounterMigrationAllowed(env)) {
    throw new Error("Order number counter migration is not approved for the production database");
  }
  await query(ENSURE_COUNTER_SQL);
  await query(
    `INSERT INTO order_number_counters (counter_name, next_value)
     VALUES (?, 1)
     ON DUPLICATE KEY UPDATE next_value = next_value`,
    [COUNTER_NAME]
  );
}

const MAX_ORDER_NUMBER = 18446744073709551615n;

export function parseOrderCounter(value) {
  if (typeof value === "bigint") return value;
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return 0n;
  return BigInt(text);
}

function assertAllocatable(value) {
  if (value < 1n || value > MAX_ORDER_NUMBER) {
    throw new Error("Order number is outside the safe numeric range");
  }
}

export async function allocateCustomerOrderNumber(query) {
  let locked;
  try {
    locked = await query(
      `SELECT CAST(next_value AS CHAR) AS next_value
         FROM order_number_counters
        WHERE counter_name = ?
        FOR UPDATE`,
      [COUNTER_NAME]
    );
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      throw new Error("Order number counter is not initialized");
    }
    throw error;
  }
  if (!locked?.length) {
    throw new Error("Order number counter is not initialized");
  }
  const floorRows = await query(
    `SELECT CAST(GREATEST(
        COALESCE((SELECT MAX(id) FROM orders), 0),
        COALESCE((
          SELECT MAX(CAST(order_number AS UNSIGNED))
            FROM orders
           WHERE order_number REGEXP '^[0-9]+$'
        ), 0)
      ) AS CHAR) AS floor_value`
  );
  const stored = parseOrderCounter(locked[0]?.next_value);
  const floor = parseOrderCounter(floorRows?.[0]?.floor_value);
  if (stored < 1n) {
    throw new Error("Order number counter is not initialized");
  }
  let candidate = stored > floor ? stored : floor + 1n;
  assertAllocatable(candidate);

  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const candidateText = candidate.toString();
    const collision = await query(
      `SELECT id
         FROM orders
        WHERE order_number = ?
           OR (
             order_number REGEXP '^[0-9]+$'
             AND CAST(order_number AS UNSIGNED) = CAST(? AS UNSIGNED)
           )
        LIMIT 1`,
      [candidateText, candidateText]
    );
    if (!collision?.length) break;
    if (candidate === MAX_ORDER_NUMBER || attempt === 999) {
      throw new Error("Could not allocate a unique order number");
    }
    candidate += 1n;
    assertAllocatable(candidate);
  }

  const nextValue = candidate + 1n;
  if (nextValue > MAX_ORDER_NUMBER) {
    throw new Error("Order number is outside the safe numeric range");
  }
  const updated = await query(
    `UPDATE order_number_counters
        SET next_value = CAST(? AS UNSIGNED)
      WHERE counter_name = ?
        AND next_value <= CAST(? AS UNSIGNED)`,
    [nextValue.toString(), COUNTER_NAME, candidate.toString()]
  );
  if (Number(updated?.affectedRows || 0) < 1) {
    throw new Error("Could not reserve the next order number");
  }
  return candidate.toString();
}

export async function withOrderTransaction(work, deps) {
  if (!deps?.connect || !deps.begin || !deps.commit || !deps.rollback || !deps.query) {
    throw new Error("Order transaction helpers are required");
  }
  const connection = await deps.connect();
  let committed = false;
  try {
    await deps.begin(connection);
    const result = await work((sql, values = []) => deps.query(connection, sql, values), connection);
    await deps.commit(connection);
    committed = true;
    return result;
  } catch (error) {
    if (!committed) await deps.rollback(connection);
    throw error;
  } finally {
    connection.release?.();
  }
}
