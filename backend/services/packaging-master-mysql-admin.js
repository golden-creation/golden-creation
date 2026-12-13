/**
 * MySQL Packaging Master admin service resolver (Step 352A).
 * Does not open connections on import. Commerce-backed wiring is lazy and only
 * used when PACKAGING_MASTER_MYSQL_ADMIN_ENABLED is ON and no test deps are set.
 */

import { createMysqlPackagingRepository } from "./packaging-master-repository.js";
import { createPackagingMasterWriteService } from "./packaging-master-write.js";
import { packagingMasterMysqlAdminEnabled } from "./packaging-master-admin-flag.js";

let injectedServices = null;
let lazyCommercePromise = null;

export function setPackagingMysqlAdminServicesForTests(services) {
  injectedServices = services || null;
  lazyCommercePromise = null;
}

export function resetPackagingMysqlAdminServicesForTests() {
  injectedServices = null;
  lazyCommercePromise = null;
}

export function createPackagingMysqlAdminServices({
  query,
  withTransaction,
  env = process.env,
  policy = { allowSelfVerify: false },
} = {}) {
  if (typeof query !== "function" || typeof withTransaction !== "function") {
    const error = new Error("Packaging MySQL admin requires injectable query and withTransaction");
    error.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
    throw error;
  }
  const write = createPackagingMasterWriteService({
    query,
    withTransaction,
    env,
    policy,
  });
  const reads = createMysqlPackagingRepository({ query });
  return { write, reads, query, backend: "mysql" };
}

async function createCommerceBackedServices(env = process.env) {
  const {
    dbQuery,
    getConnection,
    beginTransaction,
    commit,
    rollback,
    connectionQuery,
  } = await import("./commerce.service.js");

  const query = (sql, params = []) => dbQuery(sql, params);
  const withTransaction = async (work) => {
    const connection = await getConnection();
    try {
      await beginTransaction(connection);
      const txQuery = async (sql, params = []) => connectionQuery(connection, sql, params);
      try {
        const result = await work({ query: txQuery });
        await commit(connection);
        return result;
      } catch (error) {
        await rollback(connection);
        throw error;
      }
    } finally {
      connection.release();
    }
  };

  return createPackagingMysqlAdminServices({
    query,
    withTransaction,
    env,
    policy: { allowSelfVerify: false },
  });
}

/**
 * Resolve MySQL admin services. Never falls back to JSON.
 * When flag is OFF, throws DISABLED (callers must use JSON path instead).
 * Commerce pool wiring requires PACKAGING_MASTER_MYSQL_ADMIN_WIRE_COMMERCE=1
 * in addition to the admin flag (keeps source-only / default-off safe).
 */
export async function resolvePackagingMysqlAdminServices(env = process.env) {
  if (!packagingMasterMysqlAdminEnabled(env)) {
    const error = new Error("Packaging Master MySQL admin is disabled");
    error.code = "PACKAGING_MYSQL_ADMIN_DISABLED";
    throw error;
  }
  if (injectedServices) return injectedServices;

  const wireCommerce = ["1", "true", "yes", "on"].includes(
    String(env.PACKAGING_MASTER_MYSQL_ADMIN_WIRE_COMMERCE || "").trim().toLowerCase()
  );
  if (!wireCommerce) {
    const error = new Error("Packaging Master MySQL admin is unavailable");
    error.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
    throw error;
  }

  if (!lazyCommercePromise) {
    lazyCommercePromise = createCommerceBackedServices(env).catch((error) => {
      lazyCommercePromise = null;
      const wrapped = new Error("Packaging Master MySQL admin unavailable");
      wrapped.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
      wrapped.cause = error;
      throw wrapped;
    });
  }
  return lazyCommercePromise;
}
