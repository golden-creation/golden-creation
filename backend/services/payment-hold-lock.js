/**
 * One MySQL named lock per expiry run, held and released on the same connection.
 * A session whose lock cannot be cleared is destroyed instead of returned to the pool.
 */

export const PAYMENT_HOLD_LOCK_NAME = "gc_payment_hold_expiry";

function closeOnce(connection, { destroy, closed }) {
  if (closed.value || !connection) return;
  closed.value = true;
  if (destroy) {
    try {
      connection.destroy();
    } catch {
      /* The session is already unusable. */
    }
    return;
  }
  try {
    connection.release();
  } catch {
    try {
      connection.destroy();
    } catch {
      /* The session is already unusable. */
    }
  }
}

/**
 * @param {() => Promise<object>} openConnection
 * @param {() => Promise<unknown>} work
 * @param {(connection: object, sql: string, values?: unknown[]) => Promise<Array<{locked?: unknown, released?: unknown}>>} query
 */
export async function withPaymentHoldLock(openConnection, work, query) {
  const connection = await openConnection();
  const closed = { value: false };
  let acquired = false;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    let destroy = false;
    if (acquired) {
      try {
        const rows = await query(connection, "SELECT RELEASE_LOCK(?) AS released", [PAYMENT_HOLD_LOCK_NAME]);
        if (Number(rows?.[0]?.released) !== 1) destroy = true;
      } catch {
        destroy = true;
      }
    }
    closeOnce(connection, { destroy, closed });
  };

  try {
    let rows;
    try {
      rows = await query(connection, "SELECT GET_LOCK(?, 0) AS locked", [PAYMENT_HOLD_LOCK_NAME]);
    } catch (error) {
      await cleanup();
      throw error;
    }
    acquired = Number(rows?.[0]?.locked) === 1;
    if (!acquired) {
      await cleanup();
      return { locked: false, result: 0 };
    }
    try {
      const result = await work();
      return { locked: true, result };
    } finally {
      await cleanup();
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
}
