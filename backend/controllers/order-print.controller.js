import { loadOrderPrintBatch, normalizePrintDocumentType, parsePrintOrderIds } from "../services/order-print.service.js";
import { renderOrderPrintPdf } from "../services/order-print-pdf.js";

function sendError(res, error, fallback) {
  const status = Number(error?.status) || 500;
  res.setHeader("Cache-Control", "private, no-store");
  return res.status(status).json({
    message: status === 500 ? fallback : error.message,
    code: error?.code || (status === 500 ? "PRINT_FAILED" : undefined),
    readOnly: true,
  });
}

function applyDocumentHeaders(res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Pragma", "no-cache");
}

async function loadFromRequest(req, { bulk }) {
  const documentType = normalizePrintDocumentType(req.query?.doc || req.query?.documentType);
  const ids = bulk
    ? parsePrintOrderIds(req.query?.ids)
    : parsePrintOrderIds(req.params?.id);
  if (!bulk && ids.length !== 1) {
    const error = new Error("Invalid order ID");
    error.status = 400;
    error.code = "PRINT_ID_INVALID";
    throw error;
  }
  return loadOrderPrintBatch({ ids, documentType });
}

export async function getAdminOrderPrint(req, res) {
  try {
    const dto = await loadFromRequest(req, { bulk: false });
    applyDocumentHeaders(res);
    return res.json(dto);
  } catch (error) {
    return sendError(res, error, "Unable to load the order print document");
  }
}

export async function getAdminBulkOrderPrint(req, res) {
  try {
    const dto = await loadFromRequest(req, { bulk: true });
    applyDocumentHeaders(res);
    return res.json(dto);
  } catch (error) {
    return sendError(res, error, "Unable to load the order print documents");
  }
}

async function sendPdf(req, res, { bulk }) {
  try {
    const dto = await loadFromRequest(req, { bulk });
    const rendered = await renderOrderPrintPdf(dto);
    const filename = dto.orders.length === 1
      ? `${dto.orders[0].orderNumber}-${dto.documentType}.pdf`
      : `orders-${dto.documentType}.pdf`;
    applyDocumentHeaders(res);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${filename.replace(/"/g, "")}"`);
    return res.send(rendered.buffer);
  } catch (error) {
    return sendError(res, error, "Unable to generate the order print PDF");
  }
}

export async function getAdminOrderPrintPdf(req, res) {
  return sendPdf(req, res, { bulk: false });
}

export async function getAdminBulkOrderPrintPdf(req, res) {
  return sendPdf(req, res, { bulk: true });
}
