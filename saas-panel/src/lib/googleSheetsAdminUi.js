export function sheetsConnectionLabel(foundation = {}) {
  if (foundation.serverConfig?.configured) return "configured";
  return "pending owner setup";
}

export function sheetsLiveLabel() {
  return "off";
}

export function sheetsSchedulerLabel() {
  return "off";
}

export function showSyntheticSheetControls(foundation = {}) {
  return Boolean(foundation.isolatedFakeControls);
}

export function showOwnerSheetControls(foundation = {}) {
  return Boolean(foundation.ownerControls);
}

export function populationApplyEnabled(preview) {
  return Boolean(preview?.previewOnly) && preview?.applied !== true;
}

export function lastSyncLabel(foundation = {}) {
  const row = foundation.lastSync;
  if (!row) return "No synchronization yet";
  return `${row.sync_ref || "sync"} · ${row.worksheet_key || "worksheet"} · ${row.status || "preview"}`;
}
