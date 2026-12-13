/**
 * Local-only Packaging Master store.
 * Uses an injectable in-memory/file repository — does not write to production MySQL.
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { normalizePackagingDefinition } from "./packaging-master.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOCAL_PACKAGING_PATH = path.resolve(
  __dirname,
  "../data/packaging-master.local.json"
);

export function createMemoryPackagingStore(seed = []) {
  const rows = new Map();
  for (const item of seed) {
    const normalized = normalizePackagingDefinition(item);
    if (normalized.ok) rows.set(normalized.packaging.id, normalized.packaging);
  }

  return {
    async list() {
      return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
    },
    async get(id) {
      return rows.get(String(id || "").trim().toUpperCase()) || null;
    },
    async save(input) {
      const previous = rows.get(String(input.id || "").trim().toUpperCase()) || null;
      const normalized = normalizePackagingDefinition(input, { previous });
      if (!normalized.ok) return normalized;
      rows.set(normalized.packaging.id, normalized.packaging);
      return { ok: true, packaging: normalized.packaging, problems: [] };
    },
    async remove(id) {
      const key = String(id || "").trim().toUpperCase();
      const existed = rows.delete(key);
      return { ok: existed, id: key };
    },
  };
}

export async function readLocalPackagingFile(filePath = DEFAULT_LOCAL_PACKAGING_PATH) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

export async function writeLocalPackagingFile(items, filePath = DEFAULT_LOCAL_PACKAGING_PATH) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const payload = {
    source: "local-packaging-master",
    updatedAt: new Date().toISOString(),
    items: items || [],
  };
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

let sharedFileStore = null;

/**
 * Process-wide Packaging Master store (local JSON). Injectable for tests via setSharedPackagingStore.
 */
export function getSharedPackagingStore() {
  if (!sharedFileStore) sharedFileStore = createFilePackagingStore();
  return sharedFileStore;
}

export function setSharedPackagingStore(store) {
  sharedFileStore = store || null;
}

export async function loadTrustedPackagingCatalog() {
  return getSharedPackagingStore().list();
}

export function createFilePackagingStore(filePath = DEFAULT_LOCAL_PACKAGING_PATH) {
  const memory = createMemoryPackagingStore([]);
  let loaded = false;

  async function ensureLoaded() {
    if (loaded) return;
    const items = await readLocalPackagingFile(filePath);
    for (const item of items) {
      await memory.save(item);
    }
    loaded = true;
  }

  async function persist() {
    const items = await memory.list();
    await writeLocalPackagingFile(items, filePath);
  }

  return {
    async list() {
      await ensureLoaded();
      return memory.list();
    },
    async get(id) {
      await ensureLoaded();
      return memory.get(id);
    },
    async save(input) {
      await ensureLoaded();
      const result = await memory.save(input);
      if (result.ok) await persist();
      return result;
    },
    async remove(id) {
      await ensureLoaded();
      const result = await memory.remove(id);
      if (result.ok) await persist();
      return result;
    },
  };
}
