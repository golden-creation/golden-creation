export const ORDER_PRINT_MAX_BULK = 25;
export const ORDER_PRINT_DOCUMENTS = [
  { id: "order-sheet", label: "Order Sheet" },
  { id: "packing-slip", label: "Packing Slip" },
];

export function normalizePrintDocumentType(value) {
  const raw = String(value || "").trim().toLowerCase();
  return raw === "packing-slip" ? "packing-slip" : "order-sheet";
}

export function parsePrintIds(value) {
  const raw = Array.isArray(value) ? value.join(",") : String(value || "");
  const ids = [];
  const seen = new Set();
  for (const part of raw.split(",")) {
    const text = part.trim();
    if (!text) continue;
    if (!/^[1-9]\d*$/.test(text)) continue;
    const id = Number(text);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function toggleSelectedOrder(selected, id) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function selectVisibleOrders(visibleIds, selected, checked) {
  const next = new Set(selected);
  for (const id of visibleIds) {
    if (checked) next.add(id);
    else next.delete(id);
  }
  return next;
}

export function visibleSelectionState(visibleIds, selected) {
  const visible = visibleIds.filter((id) => selected.has(id));
  return {
    selectedCount: selected.size,
    visibleSelectedCount: visible.length,
    allVisibleSelected: visibleIds.length > 0 && visible.length === visibleIds.length,
    someVisibleSelected: visible.length > 0 && visible.length < visibleIds.length,
  };
}

export function bulkPrintState(selectedIds) {
  const ids = [...selectedIds];
  if (!ids.length) {
    return { ok: false, ids, message: "Select at least one order to print." };
  }
  if (ids.length > ORDER_PRINT_MAX_BULK) {
    return { ok: false, ids, message: `Print a maximum of ${ORDER_PRINT_MAX_BULK} orders at a time.` };
  }
  return { ok: true, ids, message: "" };
}

export function printPreviewPath({ ids, documentType = "order-sheet" }) {
  const unique = parsePrintIds(ids);
  const doc = normalizePrintDocumentType(documentType);
  if (unique.length === 1) return `/orders/${unique[0]}/print?doc=${doc}`;
  return `/orders/print?ids=${unique.join(",")}&doc=${doc}`;
}

export function formatPrintMoney(value) {
  return `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function packingSlipOmitsFinancials(documentType) {
  return normalizePrintDocumentType(documentType) === "packing-slip";
}
