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
  const blocking = preview?.blockingConflicts || (preview?.conflicts || []).filter((row) => row.blocking !== false && row.error === "Duplicate row identity");
  return Boolean(preview?.previewOnly)
    && preview?.applied !== true
    && !(blocking || []).length;
}

export function parseHistoryError(row = {}) {
  const raw = row?.error_json;
  if (!raw) return { informational: true, blockingConflicts: [], quarantinedItems: [], notice: "" };
  const payload = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : raw;
  const blockingConflicts = payload.blockingConflicts || (Array.isArray(payload.conflicts) ? payload.conflicts.filter((item) => item.blocking !== false && item.error === "Duplicate row identity") : []);
  const quarantinedItems = payload.quarantinedItems || payload.quarantinedIdentities || [];
  if (blockingConflicts.length) {
    return {
      informational: false,
      blockingConflicts,
      quarantinedItems,
      notice: "Latest history includes blocking sheet conflicts. Credential values are never stored in this view.",
    };
  }
  if (quarantinedItems.length) {
    return {
      informational: false,
      blockingConflicts,
      quarantinedItems,
      notice: `Latest history records ${quarantinedItems.length} quarantined identities. Unaffected items stay eligible for owner-approved partial population.`,
    };
  }
  return {
    informational: true,
    blockingConflicts: [],
    quarantinedItems: [],
    notice: "",
  };
}

export function lastSyncLabel(foundation = {}) {
  const row = foundation.lastSync;
  if (!row) return "No synchronization yet";
  return `${row.sync_ref || "sync"} · ${row.worksheet_key || "worksheet"} · ${row.status || "preview"}`;
}
