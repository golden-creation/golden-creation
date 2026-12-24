/**
 * Owner-controlled catalog write freeze.
 * Durable state lives in store_settings so it survives PM2 restarts and code rollback.
 * This script never unfreezes automatically.
 */
import db from "../config/db.js";
import {
  acquireCatalogMigrationLock,
  getInFlightCatalogMutationCount,
  readCatalogWriteFreezeState,
  writeCatalogWriteFreezeState,
} from "../services/catalog-write-freeze.service.js";

function requiredApproval() {
  if (String(process.env.GC_OWNER_APPROVAL || "").trim() !== "STEP41-D5A-FREEZE") {
    throw new Error("STOP: explicit owner approval is required");
  }
}

async function drain(timeoutMs = 30000) {
  const started = Date.now();
  const port = Number(process.env.PORT) || 5000;
  while (true) {
    let inFlight = null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/catalog-write-freeze`);
      if (!response.ok) {
        throw new Error("status unavailable");
      }
      const payload = await response.json();
      inFlight = Number(payload.inFlightCatalogMutations || 0);
    } catch {
      throw new Error("STOP: live API freeze status is required to drain in-flight catalog mutations");
    }
    if (inFlight <= 0) return;
    if (Date.now() - started > timeoutMs) {
      throw new Error("STOP: in-flight catalog mutations did not drain");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function main() {
  const action = String(process.argv[2] || "status").trim().toLowerCase();
  if (action === "status") {
    const state = await readCatalogWriteFreezeState();
    console.log(
      JSON.stringify(
        {
          ...state,
          inFlightCatalogMutations: getInFlightCatalogMutationCount(),
        },
        null,
        2
      )
    );
    return;
  }

  requiredApproval();

  if (action === "freeze") {
    const state = await writeCatalogWriteFreezeState({
      frozen: true,
      drained: false,
      migrationLock: false,
      reason: "owner freeze",
    });
    console.log(JSON.stringify({ action, ...state }, null, 2));
    return;
  }

  if (action === "drain") {
    const current = await readCatalogWriteFreezeState();
    if (current.frozen !== true) {
      throw new Error("STOP: catalog writes must be frozen before drain");
    }
    await drain(Number(process.env.GC_CATALOG_DRAIN_TIMEOUT_MS) || 30000);
    const state = await writeCatalogWriteFreezeState({
      ...current,
      frozen: true,
      drained: true,
      reason: "owner drain",
    });
    console.log(JSON.stringify({ action, ...state, inFlightCatalogMutations: 0 }, null, 2));
    return;
  }

  if (action === "migration-lock") {
    const state = await acquireCatalogMigrationLock();
    console.log(JSON.stringify({ action, ...state }, null, 2));
    return;
  }

  if (action === "migration-unlock") {
    const current = await readCatalogWriteFreezeState();
    const state = await writeCatalogWriteFreezeState({
      ...current,
      frozen: true,
      migrationLock: false,
      reason: "owner migration unlock",
    });
    console.log(JSON.stringify({ action, ...state }, null, 2));
    return;
  }

  if (action === "unfreeze") {
    const current = await readCatalogWriteFreezeState();
    if (current.migrationLock) {
      throw new Error("STOP: clear the migration lock before unfreezing catalog writes");
    }
    const state = await writeCatalogWriteFreezeState({
      frozen: false,
      drained: false,
      migrationLock: false,
      reason: "owner unfreeze",
    });
    console.log(JSON.stringify({ action, ...state }, null, 2));
    return;
  }

  throw new Error("STOP: use status, freeze, drain, migration-lock, migration-unlock, or unfreeze");
}

function closeDb() {
  return new Promise((resolve, reject) => {
    db.end((error) => (error ? reject(error) : resolve()));
  });
}

main()
  .then(async () => {
    await closeDb();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error(error.message);
    try {
      await closeDb();
    } catch {
      // Exit even if the pool cannot be closed cleanly.
    }
    process.exit(1);
  });
