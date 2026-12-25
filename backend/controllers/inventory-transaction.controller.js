import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  approveBusyTransactionBatch,
  inspectBusyTransactions,
  listBusyTransactionHistory,
  loadBusyTransactionBatch,
  previewBusyTransactions,
  reverseBusyTransactionBatch,
  simulateBusyTransactionPosting,
  stageBusyTransactions,
} from "../services/inventory-transaction-workflow.service.js";
import { busyApiIntegrationStatus } from "../services/busy-api-connector.js";
import { buildTransactionReportWorkbook } from "../services/inventory-transaction-report.js";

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

function parseMapping(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

async function writeWorkbook(res, fileName, workbook) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  await workbook.xlsx.write(res);
  res.end();
}

function excelPayload(req) {
  return {
    buffer: req.file?.buffer,
    fileName: req.file?.originalname,
    worksheetName: req.body?.worksheetName,
    headerRow: req.body?.headerRow,
    mapping: parseMapping(req.body?.mapping),
    importType: req.body?.importType,
    source: "excel",
  };
}

function fakeApiPreviewAllowed() {
  return ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase());
}

function rejectFakeApiOutsideIsolatedTest(req, res) {
  if (req.body?.source !== "busy_api_fake") return false;
  if (fakeApiPreviewAllowed()) return false;
  res.status(409).json({ message: "Fake BUSY API preview is available only on the isolated test backend" });
  return true;
}

export async function inspectBusyTransactionsRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await inspectBusyTransactions(req.file.buffer, req.file.originalname));
  } catch (error) {
    sendError(res, error, "Failed to inspect transaction workbook");
  }
}

export async function previewBusyTransactionsRequest(req, res) {
  try {
    if (rejectFakeApiOutsideIsolatedTest(req, res)) return;
    if (req.body?.source === "busy_api_fake") {
      return res.json(await previewBusyTransactions(dbQuery, {
        source: "busy_api_fake",
        importType: req.body.importType,
        fakePages: req.body.fakePages || {},
        checkpoint: req.body.checkpoint,
      }, req.admin));
    }
    if (req.body?.source === "manual") {
      return res.json(await previewBusyTransactions(dbQuery, {
        source: "manual",
        importType: req.body.importType,
        transactions: req.body.transactions || [],
      }, req.admin));
    }
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await previewBusyTransactions(dbQuery, excelPayload(req), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview transactions");
  }
}

export async function stageBusyTransactionsRequest(req, res) {
  try {
    if (rejectFakeApiOutsideIsolatedTest(req, res)) return;
    if (req.body?.source === "busy_api_fake") {
      return res.json(await stageBusyTransactions(dbQuery, {
        source: "busy_api_fake",
        importType: req.body.importType,
        fakePages: req.body.fakePages || {},
      }, req.admin));
    }
    if (req.body?.source === "manual") {
      return res.json(await stageBusyTransactions(dbQuery, {
        source: "manual",
        importType: req.body.importType,
        transactions: req.body.transactions || [],
      }, req.admin));
    }
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    res.json(await stageBusyTransactions(dbQuery, excelPayload(req), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to stage transactions");
  }
}

export async function getBusyTransactionHistory(req, res) {
  try {
    res.json({ history: await listBusyTransactionHistory(dbQuery, req.query?.importType) });
  } catch (error) {
    sendError(res, error, "Failed to load transaction history");
  }
}

export async function getBusyTransactionBatch(req, res) {
  try {
    res.json(await loadBusyTransactionBatch(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load transaction batch");
  }
}

export async function approveBusyTransactionBatchRequest(req, res) {
  try {
    res.json(await approveBusyTransactionBatch(dbQuery, req.admin, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to approve transaction batch");
  }
}

export async function simulateBusyTransactionPostingRequest(req, res) {
  try {
    res.json(await simulateBusyTransactionPosting(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to simulate transaction posting");
  }
}

export async function reverseBusyTransactionBatchRequest(req, res) {
  try {
    res.json(await reverseBusyTransactionBatch(dbQuery, req.admin, Number(req.params.id), req.body?.reason));
  } catch (error) {
    sendError(res, error, "Failed to reverse transaction batch");
  }
}

export async function downloadBusyTransactionReport(req, res) {
  try {
    const loaded = req.params.id
      ? await loadBusyTransactionBatch(dbQuery, Number(req.params.id))
      : await loadBusyTransactionBatch(dbQuery);
    const exceptionsOnly = String(req.query?.exceptions || "") === "1";
    const workbook = await buildTransactionReportWorkbook(loaded, { exceptionsOnly });
    await writeWorkbook(res, exceptionsOnly ? "busy-transaction-exceptions.xlsx" : "busy-transactions.xlsx", workbook);
  } catch (error) {
    sendError(res, error, "Failed to download transaction report");
  }
}

export async function getBusyApiIntegrationStatus(req, res) {
  try {
    res.json({
      ...busyApiIntegrationStatus(),
      postingEnabled: false,
      schedulerEnabled: false,
      itemCodeExample: preserveItemCode(""),
    });
  } catch (error) {
    sendError(res, error, "Failed to load BUSY API status");
  }
}
