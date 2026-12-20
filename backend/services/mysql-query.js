/**
 * Exactly-once MySQL query helper for callback and Promise connections/pools.
 * Connection type is inferred from the return value of a single query() call.
 * mysql2 callback Query objects expose throwing then/catch methods and are not Promises.
 */

function unwrapMysqlResult(result) {
  if (!Array.isArray(result) || result.length !== 2) {
    return result;
  }
  const [rows, fields] = result;
  const fieldsLookLikePackets = fields == null || Array.isArray(fields);
  if (!fieldsLookLikePackets) {
    return result;
  }
  if (Array.isArray(rows)) {
    return rows;
  }
  if (rows && typeof rows === "object" && ("affectedRows" in rows || "insertId" in rows)) {
    return rows;
  }
  return result;
}

function isMysql2CallbackQuery(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.sql === "string" &&
      Object.prototype.hasOwnProperty.call(value, "onResult")
  );
}

function isPromiseResult(value) {
  if (value instanceof Promise) return true;
  if (value == null || typeof value.then !== "function") return false;
  if (isMysql2CallbackQuery(value)) return false;
  return typeof value.catch === "function";
}

export function queryMysql(connection, sql, values = []) {
  if (!connection || typeof connection.query !== "function") {
    return Promise.reject(new Error("MySQL connection is required"));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (error, results) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(results);
    };

    let returned;
    try {
      returned = connection.query(sql, values, (error, results) => {
        settle(error, results);
      });
    } catch (error) {
      settle(error);
      return;
    }

    if (isPromiseResult(returned)) {
      Promise.resolve(returned).then(
        (result) => settle(null, unwrapMysqlResult(result)),
        (error) => settle(error)
      );
    }
  });
}

export { unwrapMysqlResult, isPromiseResult };
