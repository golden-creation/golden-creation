import db from "../config/db.js";
import {
  allocateBtcResolution,
  approveInventoryAdjustment,
  approveStockTransfer,
  cancelStockTransfer,
  confirmBtcResolutionPosting,
  dispatchStockTransfer,
  listBtcResolutionCases,
  listInventoryAdjustments,
  listMovementCatalog,
  listStockTransfers,
  loadInventoryAdjustment,
  loadStockTransfer,
  matchBtcSalesVouchers,
  movementGates,
  previewInventoryAdjustment,
  previewMovementSheetSync,
  previewStockTransfer,
  receiveStockTransfer,
  rejectBtcResolutionCase,
  rejectInventoryAdjustment,
  rejectStockTransfer,
  resolveBtcResolutionCase,
  reverseInventoryAdjustment,
  saveInventoryAdjustmentDraft,
  saveStockTransferDraft,
  simulateStockTransferExecution,
  stageMovementSheetSync,
  submitInventoryAdjustment,
  submitStockTransfer,
} from "../services/inventory-movement-workflow.service.js";
import {
  buildAdjustmentReportWorkbook,
  buildBtcResolutionReportWorkbook,
  buildTransferReportWorkbook,
} from "../services/inventory-movement-report.js";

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

async function writeWorkbook(res, fileName, workbook) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  await workbook.xlsx.write(res);
  res.end();
}

export async function getMovementCatalog(req, res) {
  try {
    res.json({ items: await listMovementCatalog(dbQuery, req.query), gates: movementGates() });
  } catch (error) {
    sendError(res, error, "Failed to load movement catalog");
  }
}

export async function previewStockTransferRequest(req, res) {
  try {
    res.json(await previewStockTransfer(dbQuery, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to preview stock transfer");
  }
}

export async function saveStockTransferRequest(req, res) {
  try {
    res.json(await saveStockTransferDraft(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save stock transfer");
  }
}

export async function getStockTransfers(req, res) {
  try {
    res.json({ transfers: await listStockTransfers(dbQuery), gates: movementGates() });
  } catch (error) {
    sendError(res, error, "Failed to load stock transfers");
  }
}

export async function getStockTransfer(req, res) {
  try {
    res.json(await loadStockTransfer(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load stock transfer");
  }
}

export async function submitStockTransferRequest(req, res) {
  try {
    res.json(await submitStockTransfer(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit stock transfer");
  }
}

export async function approveStockTransferRequest(req, res) {
  try {
    res.json(await approveStockTransfer(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to approve stock transfer");
  }
}

export async function dispatchStockTransferRequest(req, res) {
  try {
    res.json(await dispatchStockTransfer(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to dispatch stock transfer");
  }
}

export async function receiveStockTransferRequest(req, res) {
  try {
    res.json(await receiveStockTransfer(dbQuery, Number(req.params.id), req.admin, req.body?.receipts || []));
  } catch (error) {
    sendError(res, error, "Failed to receive stock transfer");
  }
}

export async function rejectStockTransferRequest(req, res) {
  try {
    res.json(await rejectStockTransfer(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject stock transfer");
  }
}

export async function cancelStockTransferRequest(req, res) {
  try {
    res.json(await cancelStockTransfer(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to cancel stock transfer");
  }
}

export async function simulateStockTransferRequest(req, res) {
  try {
    res.json(await simulateStockTransferExecution(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to simulate stock transfer");
  }
}

export async function downloadStockTransferReport(req, res) {
  try {
    const transfers = await listStockTransfers(dbQuery);
    const detailed = [];
    for (const transfer of transfers) detailed.push(await loadStockTransfer(dbQuery, transfer.id));
    await writeWorkbook(res, "stock-transfer-sheet.xlsx", await buildTransferReportWorkbook(detailed));
  } catch (error) {
    sendError(res, error, "Failed to download transfer sheet");
  }
}

export async function previewInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await previewInventoryAdjustment(dbQuery, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to preview inventory adjustment");
  }
}

export async function saveInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await saveInventoryAdjustmentDraft(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save inventory adjustment");
  }
}

export async function getInventoryAdjustments(req, res) {
  try {
    res.json({ adjustments: await listInventoryAdjustments(dbQuery), gates: movementGates() });
  } catch (error) {
    sendError(res, error, "Failed to load inventory adjustments");
  }
}

export async function getInventoryAdjustment(req, res) {
  try {
    res.json(await loadInventoryAdjustment(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load inventory adjustment");
  }
}

export async function submitInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await submitInventoryAdjustment(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit inventory adjustment");
  }
}

export async function approveInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await approveInventoryAdjustment(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to approve inventory adjustment");
  }
}

export async function rejectInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await rejectInventoryAdjustment(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject inventory adjustment");
  }
}

export async function reverseInventoryAdjustmentRequest(req, res) {
  try {
    res.json(await reverseInventoryAdjustment(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reverse inventory adjustment");
  }
}

export async function downloadInventoryAdjustmentReport(req, res) {
  try {
    await writeWorkbook(res, "inventory-adjustments.xlsx", await buildAdjustmentReportWorkbook(await listInventoryAdjustments(dbQuery)));
  } catch (error) {
    sendError(res, error, "Failed to download adjustment report");
  }
}

export async function getBtcResolutionCases(req, res) {
  try {
    res.json({ cases: await listBtcResolutionCases(dbQuery), gates: movementGates() });
  } catch (error) {
    sendError(res, error, "Failed to load BTC resolution cases");
  }
}

export async function allocateBtcResolutionRequest(req, res) {
  try {
    res.json(await allocateBtcResolution(dbQuery, Number(req.params.id), req.admin, req.body?.allocations || []));
  } catch (error) {
    sendError(res, error, "Failed to allocate BTC case");
  }
}

export async function matchBtcSalesRequest(req, res) {
  try {
    res.json(await matchBtcSalesVouchers(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to match BTC sales vouchers");
  }
}

export async function confirmBtcResolutionRequest(req, res) {
  try {
    res.json(await confirmBtcResolutionPosting(dbQuery, Number(req.params.id), req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to confirm BTC posting evidence");
  }
}

export async function resolveBtcResolutionRequest(req, res) {
  try {
    res.json(await resolveBtcResolutionCase(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to resolve BTC case");
  }
}

export async function rejectBtcResolutionRequest(req, res) {
  try {
    res.json(await rejectBtcResolutionCase(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject BTC case");
  }
}

export async function downloadBtcResolutionReport(req, res) {
  try {
    await writeWorkbook(res, "btc-resolution.xlsx", await buildBtcResolutionReportWorkbook(await listBtcResolutionCases(dbQuery)));
  } catch (error) {
    sendError(res, error, "Failed to download BTC reconciliation report");
  }
}

export async function previewMovementSheetRequest(req, res) {
  try {
    res.json(await previewMovementSheetSync(dbQuery, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to preview movement sheet synchronization");
  }
}

export async function stageMovementSheetRequest(req, res) {
  try {
    res.json(await stageMovementSheetSync(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to stage movement sheet synchronization");
  }
}
