import db from "../config/db.js";
import {
  postApprovedCounts,
  postBtcResolution,
  postInventoryAdjustment,
  postingGates,
  postManualTransactions,
  postStockTransfer,
  reverseIsolatedPosting,
} from "../services/inventory-posting.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";
import { listDurableInventoryLedger } from "../services/inventory-ledger.service.js";
import { SELLABLE_STOCK_POLICY } from "../services/inventory-sellable-stock-policy.js";
import {
  approveAndPostWorkflow,
  getPostingWorkflowRecord,
  listPostingHistory,
  postingWorkflowGates,
  previewPostingWorkflow,
  rejectPostingWorkflow,
  reversePostedWorkflow,
  submitPostingWorkflow,
} from "../services/inventory-posting-workflow.service.js";
import { canApproveCounts } from "../services/physical-count.service.js";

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

export async function getInventoryPostingGates(req, res) {
  try {
    res.json(await postingGates(dbQuery));
  } catch (error) {
    sendError(res, error, "Failed to load posting gates");
  }
}

export async function getInventoryLedger(req, res) {
  try {
    res.json(await listDurableInventoryLedger(dbQuery, req.query || {}));
  } catch (error) {
    sendError(res, error, "Failed to load inventory ledger");
  }
}

export async function getSellableStockPolicyRequest(req, res) {
  try {
    res.json({ ...SELLABLE_STOCK_POLICY, websiteStockChanged: false });
  } catch (error) {
    sendError(res, error, "Failed to load sellable-stock policy");
  }
}

export async function getPostedStock(req, res) {
  try {
    res.json(await readCombinedStock(dbQuery, {
      productId: Number(req.query.productId),
      variantId: req.query.variantId ? Number(req.query.variantId) : null,
    }));
  } catch (error) {
    sendError(res, error, "Failed to load physical stock");
  }
}

export async function postCountsRequest(req, res) {
  try {
    res.json(await postApprovedCounts(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to post approved counts");
  }
}

export async function postTransactionsRequest(req, res) {
  try {
    res.json(await postManualTransactions(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to post manual transactions");
  }
}

export async function postTransferRequest(req, res) {
  try {
    res.json(await postStockTransfer(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to post stock transfer");
  }
}

export async function postAdjustmentRequest(req, res) {
  try {
    res.json(await postInventoryAdjustment(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to post inventory adjustment");
  }
}

export async function postBtcRequest(req, res) {
  try {
    res.json(await postBtcResolution(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to post BTC resolution");
  }
}

export async function reversePostingRequest(req, res) {
  try {
    res.json(await reverseIsolatedPosting(dbQuery, req.body?.identity, req.admin, req.body?.reason));
  } catch (error) {
    sendError(res, error, "Failed to reverse inventory posting");
  }
}

function sendWorkflowError(res, error, fallback) {
  const status = error.status || 500;
  return res.status(status).json({
    message: error.message || fallback,
    validationErrors: error.validationErrors || [],
    confirmation: error.confirmation || [],
  });
}

export async function getPostingWorkflowGates(req, res) {
  try {
    const gates = await postingGates(dbQuery);
    res.json({
      ...postingWorkflowGates(),
      ...gates,
      canApprove: canApproveCounts(req.admin),
      productionPostingEnabled: false,
    });
  } catch (error) {
    sendError(res, error, "Failed to load posting workflow gates");
  }
}

export async function previewPostingWorkflowRequest(req, res) {
  try {
    res.json(await previewPostingWorkflow(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to review inventory posting");
  }
}

export async function submitPostingWorkflowRequest(req, res) {
  try {
    res.json(await submitPostingWorkflow(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to submit inventory for approval");
  }
}

export async function approvePostingWorkflowRequest(req, res) {
  try {
    res.json(await approveAndPostWorkflow(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to approve and post inventory");
  }
}

export async function rejectPostingWorkflowRequest(req, res) {
  try {
    res.json(await rejectPostingWorkflow(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to reject inventory entry");
  }
}

export async function reversePostingWorkflowRequest(req, res) {
  try {
    res.json(await reversePostedWorkflow(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to reverse posted inventory");
  }
}

export async function listPostingHistoryRequest(req, res) {
  try {
    res.json(await listPostingHistory(dbQuery, req.query || {}, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to load posting history");
  }
}

export async function getPostingWorkflowRecordRequest(req, res) {
  try {
    res.json(await getPostingWorkflowRecord(dbQuery, req.params.ref, req.admin));
  } catch (error) {
    sendWorkflowError(res, error, "Failed to load posted transaction");
  }
}
