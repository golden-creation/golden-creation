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

function numericValue(value) {
  const number = Number(value || 0);
  if (!Number.isSafeInteger(number) || number < 1) return 0;
  return number;
}

export async function allocateCustomerOrderNumber(query, env = process.env) {
  if (!orderCounterMigrationAllowed(env)) {
    throw new Error("Order number counter migration is not approved for the production database");
  }
  await query(
    `INSERT INTO order_number_counters (counter_name, next_value)
     VALUES (?, 1)
     ON DUPLICATE KEY UPDATE next_value = next_value`,
    [COUNTER_NAME]
  );
  const locked = await query(
    `SELECT next_value
       FROM order_number_counters
      WHERE counter_name = ?
      FOR UPDATE`,
    [COUNTER_NAME]
  );
  const floorRows = await query(
    `SELECT GREATEST(
        COALESCE((SELECT MAX(id) FROM orders), 0),
        COALESCE((
          SELECT MAX(CAST(order_number AS UNSIGNED))
            FROM orders
           WHERE order_number REGEXP '^[0-9]+$'
        ), 0)
      ) AS floor_value`
  );
  let candidate = Math.max(
    numericValue(locked?.[0]?.next_value),
    numericValue(floorRows?.[0]?.floor_value) + 1,
    1
  );

  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const collision = await query(
      `SELECT id
         FROM orders
        WHERE order_number = ?
           OR (
             order_number REGEXP '^[0-9]+$'
             AND CAST(order_number AS UNSIGNED) = ?
           )
        LIMIT 1`,
      [String(candidate), candidate]
    );
    if (!collision?.length) break;
    candidate += 1;
    if (attempt === 999) {
      throw new Error("Could not allocate a unique order number");
    }
  }

  const updated = await query(
    `UPDATE order_number_counters
        SET next_value = ?
      WHERE counter_name = ?
        AND next_value <= ?`,
    [candidate + 1, COUNTER_NAME, candidate]
  );
  if (Number(updated?.affectedRows || 0) < 1) {
    throw new Error("Could not reserve the next order number");
  }
  return String(candidate);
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
