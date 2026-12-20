/**
 * Guarded production migration for product_categories.
 * This script never runs from application startup.
 * Do not execute without explicit owner approval, a verified backup, and a catalog write freeze.
 */
import fs from "fs";
import crypto from "crypto";
import mysql from "mysql2/promise";
import { applyProductCategoriesMigration } from "./product-categories-b8-schema.js";
import {
  assertCatalogWritesFrozenForMigration,
  readCatalogWriteFreezeState,
  writeCatalogWriteFreezeState,
} from "../services/catalog-write-freeze.service.js";

function required(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) {
    throw new Error(`STOP: ${name} is required`);
  }
  return value;
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

async function main() {
  if (required("GC_OWNER_APPROVAL") !== "STEP41-D1-APPROVED") {
    throw new Error("STOP: explicit owner approval is required");
  }
  const targetDb = required("GC_TARGET_DB");
  if (targetDb !== "goldencreation_db") {
    throw new Error("STOP: GC_TARGET_DB must be goldencreation_db");
  }
  if (String(process.env.DB_NAME || "").trim() !== targetDb) {
    throw new Error("STOP: DB_NAME does not match the approved target database");
  }
  if (String(process.env.GC_CATALOG_WRITES_FROZEN || "").trim() !== "yes") {
    throw new Error("STOP: catalog writes must be frozen before migration");
  }

  const backupFile = required("GC_BACKUP_FILE");
  const expectedChecksum = required("GC_BACKUP_SHA256").toLowerCase();
  if (!fs.existsSync(backupFile) || !fs.statSync(backupFile).size) {
    throw new Error("STOP: verified database backup file is missing");
  }
  const actualChecksum = sha256File(backupFile);
  if (actualChecksum !== expectedChecksum) {
    throw new Error("STOP: backup SHA-256 checksum mismatch");
  }

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: targetDb,
  });

  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@hostname AS host_name");
    if (identity.db_name !== "goldencreation_db") {
      throw new Error("STOP: connected database is not goldencreation_db");
    }

    await assertCatalogWritesFrozenForMigration(connection);
    const freezeState = await readCatalogWriteFreezeState(connection);
    await writeCatalogWriteFreezeState(
      {
        ...freezeState,
        frozen: true,
        drained: true,
        migrationLock: true,
        reason: "migration lock",
      },
      connection
    );

    const [tables] = await connection.query(
      `SELECT TABLE_NAME
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('products', 'categories', 'product_categories')`
    );
    const tableNames = new Set(tables.map((row) => row.TABLE_NAME));
    if (!tableNames.has("products") || !tableNames.has("categories")) {
      throw new Error("STOP: products and categories tables are required");
    }

    const [fkRows] = await connection.query(
      `SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'product_categories'
          AND REFERENCED_TABLE_NAME IS NOT NULL`
    );

    const beforeAdditional = tableNames.has("product_categories")
      ? (
          await connection.query(
            "SELECT product_id, category_id FROM product_categories WHERE is_primary = 0 ORDER BY product_id, category_id"
          )
        )[0]
      : [];

    const first = await applyProductCategoriesMigration(connection);
    const second = await applyProductCategoriesMigration(connection);

    const [[counts]] = await connection.query(
      `SELECT
          (SELECT COUNT(*) FROM products WHERE category_id IS NOT NULL) AS assigned_products,
          (SELECT COUNT(*) FROM product_categories) AS memberships,
          (SELECT COUNT(*) FROM product_categories WHERE is_primary = 1) AS primaries,
          (SELECT COUNT(*) FROM product_categories WHERE is_primary = 0) AS additional`
    );
    const [duplicatePrimaries] = await connection.query(
      `SELECT product_id, COUNT(*) AS n
         FROM product_categories
        WHERE is_primary = 1
        GROUP BY product_id
       HAVING n > 1`
    );
    const [primaryMismatches] = await connection.query(
      `SELECT p.id
         FROM products p
         LEFT JOIN product_categories pc
           ON pc.product_id = p.id
          AND pc.category_id = p.category_id
          AND pc.is_primary = 1
        WHERE p.category_id IS NOT NULL
          AND pc.product_id IS NULL
          AND EXISTS (SELECT 1 FROM categories c WHERE c.id = p.category_id)`
    );
    const afterAdditional = (
      await connection.query(
        "SELECT product_id, category_id FROM product_categories WHERE is_primary = 0 ORDER BY product_id, category_id"
      )
    )[0];
    const preserved = beforeAdditional.every((row) =>
      afterAdditional.some(
        (item) => Number(item.product_id) === Number(row.product_id) && Number(item.category_id) === Number(row.category_id)
      )
    );

    if (duplicatePrimaries.length || primaryMismatches.length || !preserved) {
      throw new Error("STOP: post-migration membership verification failed");
    }
    if (Number(counts.primaries) < 1 && Number(counts.assigned_products) > 0) {
      throw new Error("STOP: primary membership backfill did not persist");
    }

    console.log(
      JSON.stringify(
        {
          database: identity.db_name,
          backup_sha256_verified: true,
          preexisting_foreign_keys: fkRows.length,
          first,
          second,
          counts,
          additional_memberships_preserved: preserved,
          catalog_writes_frozen: true,
          next_steps: [
            "Clear the migration lock",
            "Restart PM2 for goldencreation-api",
            "Confirm membership readiness after restart",
            "Check /api/health, storefront, and admin",
            "Unfreeze catalog writes only after those checks pass",
          ],
        },
        null,
        2
      )
    );
  } finally {
    try {
      const freezeState = await readCatalogWriteFreezeState(connection);
      if (freezeState.migrationLock) {
        await writeCatalogWriteFreezeState(
          {
            ...freezeState,
            frozen: true,
            migrationLock: false,
            reason: "migration lock cleared; catalog writes remain frozen",
          },
          connection
        );
      }
    } catch {
      // Leave durable freeze state unchanged if lock cleanup cannot be verified.
    }
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
