import crypto from "crypto";
import db from "../config/db.js";
import { queryMysql } from "./mysql-query.js";

export const CATALOG_WRITE_FREEZE_SETTING_KEY = "catalog_write_freeze";
export const CATALOG_WRITE_FREEZE_MESSAGE =
  "Catalog writes are frozen for maintenance. Public browsing, checkout, payments, and order processing remain available.";
export const CATALOG_MIGRATION_LOCK_MESSAGE =
  "Catalog migration is in progress. Checkout and stock-changing order operations are paused until the migration finishes.";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

let inFlightCatalogMutations = 0;

function dbQuery(sql, values = []) {
  return queryMysql(db, sql, values).then((results) => results || []);
}

function parseState(raw) {
  if (!raw) {
    return {
      frozen: false,
      drained: false,
      migrationLock: false,
      migrationLockId: "",
      updatedAt: null,
      reason: "",
    };
  }
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return {
      frozen: parsed?.frozen === true,
      drained: parsed?.drained === true,
      migrationLock: parsed?.migrationLock === true,
      migrationLockId: parsed?.migrationLock === true ? String(parsed?.migrationLockId || "") : "",
      updatedAt: parsed?.updatedAt || null,
      reason: String(parsed?.reason || ""),
    };
  } catch {
    return {
      frozen: true,
      drained: false,
      migrationLock: true,
      migrationLockId: "",
      updatedAt: null,
      reason: "unreadable freeze state",
    };
  }
}

export function getInFlightCatalogMutationCount() {
  return inFlightCatalogMutations;
}

export function resetInFlightCatalogMutations() {
  inFlightCatalogMutations = 0;
}

export async function readCatalogWriteFreezeState(connection = null) {
  const query = connection
    ? (sql, values = []) => queryMysql(connection, sql, values).then((results) => results || [])
    : dbQuery;

  try {
    const rows = await query(
      "SELECT setting_value FROM store_settings WHERE setting_key = ? LIMIT 1",
      [CATALOG_WRITE_FREEZE_SETTING_KEY]
    );
    return parseState(rows[0]?.setting_value);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return parseState(null);
    }
    throw error;
  }
}

export async function writeCatalogWriteFreezeState(nextState, connection = null) {
  const migrationLock = nextState.migrationLock === true;
  const payload = JSON.stringify({
    frozen: nextState.frozen === true,
    drained: nextState.drained === true,
    migrationLock,
    migrationLockId: migrationLock ? String(nextState.migrationLockId || "") : "",
    updatedAt: new Date().toISOString(),
    reason: String(nextState.reason || ""),
  });
  const query = connection
    ? (sql, values = []) => queryMysql(connection, sql, values)
    : dbQuery;

  await query(
    `INSERT INTO store_settings (setting_key, setting_value, category)
     VALUES (?, ?, 'maintenance')
     ON DUPLICATE KEY UPDATE
       setting_value = VALUES(setting_value),
       category = VALUES(category)`,
    [CATALOG_WRITE_FREEZE_SETTING_KEY, payload]
  );
  return parseState(payload);
}

async function readFreezeRow(connection = null) {
  const query = connection
    ? (sql, values = []) => queryMysql(connection, sql, values).then((results) => results || [])
    : dbQuery;
  const rows = await query(
    "SELECT setting_value FROM store_settings WHERE setting_key = ? LIMIT 1",
    [CATALOG_WRITE_FREEZE_SETTING_KEY]
  );
  return rows[0]?.setting_value ?? null;
}

function serializeFreezeState(nextState) {
  const migrationLock = nextState.migrationLock === true;
  return JSON.stringify({
    frozen: nextState.frozen === true,
    drained: nextState.drained === true,
    migrationLock,
    migrationLockId: migrationLock ? String(nextState.migrationLockId || "") : "",
    updatedAt: nextState.updatedAt || new Date().toISOString(),
    reason: String(nextState.reason || ""),
  });
}

async function compareAndSwapFreezeState(connection, previousValue, nextState) {
  const payload = serializeFreezeState(nextState);
  const query = connection
    ? (sql, values = []) => queryMysql(connection, sql, values)
    : dbQuery;
  const result = await query(
    `UPDATE store_settings
        SET setting_value = ?,
            category = 'maintenance'
      WHERE setting_key = ?
        AND setting_value = ?`,
    [payload, CATALOG_WRITE_FREEZE_SETTING_KEY, previousValue]
  );
  return {
    payload,
    affectedRows: Number(result?.affectedRows || 0),
  };
}

export async function assertCatalogWritesFrozenForMigration(connection) {
  const state = await readCatalogWriteFreezeState(connection);
  if (state.frozen !== true) {
    throw new Error("STOP: catalog writes are not frozen in durable maintenance state");
  }
  if (state.drained !== true) {
    throw new Error("STOP: in-flight catalog mutations have not been drained");
  }
  if (state.migrationLock === true) {
    throw new Error("STOP: catalog migration lock is already active");
  }
  return state;
}

export async function acquireCatalogMigrationLock(connection = null) {
  const previousValue = await readFreezeRow(connection);
  const current = parseState(previousValue);
  if (current.frozen !== true) {
    throw new Error("STOP: catalog writes are not frozen in durable maintenance state");
  }
  if (current.drained !== true) {
    throw new Error("STOP: in-flight catalog mutations have not been drained");
  }
  if (current.migrationLock === true) {
    throw new Error("STOP: catalog migration lock is already active");
  }
  if (previousValue == null) {
    throw new Error("STOP: durable catalog freeze state is missing");
  }

  const nextState = {
    frozen: true,
    drained: true,
    migrationLock: true,
    migrationLockId: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
    reason: "migration lock",
  };
  const swapped = await compareAndSwapFreezeState(connection, previousValue, nextState);
  if (swapped.affectedRows !== 1) {
    const latest = await readCatalogWriteFreezeState(connection);
    if (latest.migrationLock === true) {
      throw new Error("STOP: catalog migration lock is already active");
    }
    throw new Error("STOP: catalog migration lock could not be acquired");
  }
  return parseState(swapped.payload);
}

export async function releaseCatalogMigrationLock(connection = null, lockId = "") {
  const previousValue = await readFreezeRow(connection);
  const current = parseState(previousValue);
  if (current.migrationLock !== true) {
    return current;
  }
  if (!lockId || current.migrationLockId !== String(lockId)) {
    throw new Error("STOP: migration lock is owned by another process");
  }
  const swapped = await compareAndSwapFreezeState(connection, previousValue, {
    frozen: true,
    drained: current.drained === true,
    migrationLock: false,
    migrationLockId: "",
    updatedAt: new Date().toISOString(),
    reason: "migration lock cleared; catalog writes remain frozen",
  });
  if (swapped.affectedRows !== 1) {
    throw new Error("STOP: migration lock could not be released safely");
  }
  return parseState(swapped.payload);
}

function requestPath(req) {
  return String(req.originalUrl || req.url || req.path || "")
    .split("?")[0]
    .toLowerCase();
}

export function isCatalogMutationRequest(req) {
  if (SAFE_METHODS.has(String(req.method || "").toUpperCase())) return false;
  const path = requestPath(req);

  if (path === "/api/products" || path.startsWith("/api/products/")) {
    if (path.endsWith("/reviews")) return false;
    return true;
  }
  if (path === "/api/categories" || path.startsWith("/api/categories/")) return true;
  if (path === "/api/media" || path.startsWith("/api/media/")) return true;

  const catalogAdminPrefixes = [
    "/api/admin/products",
    "/api/admin/categories",
    "/api/admin/brands",
    "/api/admin/tags",
    "/api/admin/collections",
    "/api/admin/homepage",
    "/api/admin/menus",
    "/api/admin/bundles",
    "/api/admin/inventory",
    "/api/admin/catalogs",
    "/api/admin/warehouse",
    "/api/admin/bulk",
    "/api/admin/seo/products",
    "/api/admin/seo/media",
    "/api/admin/sales-catalogs",
    "/api/admin/media",
    "/api/admin/removal-requests",
    "/api/admin/packaging",
    "/api/admin/tax-rules",
  ];
  return catalogAdminPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function isMigrationSensitiveRequest(req) {
  if (SAFE_METHODS.has(String(req.method || "").toUpperCase())) return false;
  const path = requestPath(req);
  if (path.startsWith("/api/checkout")) return true;
  if (path === "/api/orders" || path.startsWith("/api/orders/")) return true;
  if (path.startsWith("/api/admin/orders")) return true;
  return false;
}

export function trackCatalogMutation(req, res) {
  inFlightCatalogMutations += 1;
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    inFlightCatalogMutations = Math.max(0, inFlightCatalogMutations - 1);
  };
  res.on("finish", done);
  res.on("close", done);
}

export async function catalogWriteFreezeGuard(req, res, next) {
  try {
    const state = await readCatalogWriteFreezeState();
    if (state.migrationLock && isMigrationSensitiveRequest(req)) {
      return res.status(503).json({
        message: CATALOG_MIGRATION_LOCK_MESSAGE,
        catalogWritesFrozen: state.frozen === true,
        migrationLock: true,
      });
    }
    if (isCatalogMutationRequest(req)) {
      if (state.frozen) {
        return res.status(503).json({
          message: CATALOG_WRITE_FREEZE_MESSAGE,
          catalogWritesFrozen: true,
          migrationLock: state.migrationLock === true,
        });
      }
      trackCatalogMutation(req, res);
    }
    return next();
  } catch (error) {
    if (isCatalogMutationRequest(req) || isMigrationSensitiveRequest(req)) {
      return res.status(503).json({
        message: "Catalog maintenance state could not be verified. Writes are blocked.",
      });
    }
    return next();
  }
}

export async function getCatalogWriteFreezeStatus(_req, res) {
  try {
    const state = await readCatalogWriteFreezeState();
    res.set("Cache-Control", "no-store");
    res.json({
      frozen: state.frozen === true,
      drained: state.drained === true,
      migrationLock: state.migrationLock === true,
      inFlightCatalogMutations: getInFlightCatalogMutationCount(),
      updatedAt: state.updatedAt,
    });
  } catch {
    res.status(503).json({ message: "Catalog maintenance state could not be verified." });
  }
}
