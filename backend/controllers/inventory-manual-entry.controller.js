import db from "../config/db.js";
import {
  loadManualEntryDraft,
  previewManualEntryBatch,
  saveManualEntryDraft,
  searchInventoryEntryCatalog,
  submitManualEntryBatch,
} from "../services/inventory-manual-entry.service.js";
import { MANUAL_ENTRY_GATES } from "../services/inventory-manual-entry.js";

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function sendError(res, error, fallback) {
  const status = error.status || (error.code === "ER_NO_SUCH_TABLE" ? 503 : 500);
  res.status(status).json({ message: error.message || fallback });
}

export async function getManualEntryCatalog(req, res) {
  try {
    res.json(await searchInventoryEntryCatalog(dbQuery, req.query || {}));
  } catch (error) {
    sendError(res, error, "Failed to search inventory catalog");
  }
}

export async function getManualEntryDraft(req, res) {
  try {
    res.json(await loadManualEntryDraft(dbQuery, req.query?.section, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to load inventory draft");
  }
}

export async function saveManualEntryDraftRequest(req, res) {
  try {
    res.json(await saveManualEntryDraft(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save inventory draft");
  }
}

export async function previewManualEntryRequest(req, res) {
  try {
    res.json(await previewManualEntryBatch(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview inventory entry");
  }
}

export async function submitManualEntryRequest(req, res) {
  try {
    res.json(await submitManualEntryBatch(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit inventory entry");
  }
}

export function getManualEntryGates(req, res) {
  res.json({
    ...MANUAL_ENTRY_GATES,
    actualStockPosting: false,
    evidenceOnly: true,
  });
}
