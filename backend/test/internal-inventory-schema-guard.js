const APPROVED_SCHEMA = /^gc_internal_[0-9]+_[0-9]+_itest$/;

export function refuseProductionInventorySchema(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local" || name === "gc_ci") {
    throw new Error(`Refusing inventory schema target ${name || "(missing)"}`);
  }
  if (!APPROVED_SCHEMA.test(name)) {
    throw new Error(`Refusing inventory schema target ${name}`);
  }
  return name;
}

export function createIsolatedInventorySchemaName(now = Date.now(), pid = process.pid) {
  return refuseProductionInventorySchema(`gc_internal_${Number(pid)}_${Number(now)}_itest`);
}
