import React, { useEffect, useState } from "react";
import {
  approveTransfer,
  cancelTransfer,
  completeTransfer,
  downloadTransferExport,
  getTransfer,
  getTransferCatalog,
  getTransfers,
  rejectTransfer,
  saveTransfer,
  submitTransfer,
} from "../lib/adminApi";

function currentStaffName() {
  try {
    const admin = JSON.parse(localStorage.getItem("lekhanmart_admin_user") || "{}");
    return admin.name || admin.email || "Signed-in staff";
  } catch {
    return "Signed-in staff";
  }
}

export default function StockTransferWorkspace() {
  const [catalog, setCatalog] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [detail, setDetail] = useState(null);
  const [query, setQuery] = useState("");
  const [historyQuery, setHistoryQuery] = useState("");
  const [status, setStatus] = useState("");
  const [sourceBucket, setSourceBucket] = useState("shop");
  const [destinationBucket, setDestinationBucket] = useState("warehouse");
  const [itemKey, setItemKey] = useState("");
  const [quantity, setQuantity] = useState("");
  const [uom, setUom] = useState("");
  const [remarks, setRemarks] = useState("");
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [message, setMessage] = useState("");
  const staffName = currentStaffName();

  const loadCatalog = async () => {
    const items = await getTransferCatalog({ q: query });
    setCatalog(items.items || []);
  };

  const loadHistory = async () => {
    const history = await getTransfers({ status, q: historyQuery });
    setTransfers(history.transfers || []);
  };

  const load = async () => {
    await loadCatalog();
    await loadHistory();
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, [status]);

  const selected = catalog.find((item) => `${item.productId}:${item.variantId || 0}` === itemKey);
  const available = sourceBucket === "warehouse" ? selected?.warehouseQty : selected?.shopQty;

  const run = async (work) => {
    try {
      await work();
      setMessage("");
      await load();
    } catch (error) {
      setMessage(error.message || "Transfer action failed");
    }
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">Stock Transfer</h1>
      <p className="mt-2 text-sm text-gray-600">
        Shop to warehouse and warehouse to shop transfers use physical stock only. BUSY book stock and website sellable stock stay unchanged. Operational execution stays disabled outside isolated tests.
      </p>
      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 md:grid-cols-3">
          <select value={sourceBucket} onChange={(event) => setSourceBucket(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="shop">Shop</option>
            <option value="warehouse">Warehouse</option>
          </select>
          <select value={destinationBucket} onChange={(event) => setDestinationBucket(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="warehouse">Warehouse</option>
            <option value="shop">Shop</option>
          </select>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search SKU" className="rounded border px-3 py-2 text-sm" />
          <select
            value={itemKey}
            onChange={(event) => {
              const next = catalog.find((item) => `${item.productId}:${item.variantId || 0}` === event.target.value);
              setItemKey(event.target.value);
              setUom(next?.inventoryUom || "");
            }}
            className="rounded border px-3 py-2 text-sm"
          >
            <option value="">Select product or variant SKU</option>
            {catalog.map((item) => (
              <option key={`${item.productId}:${item.variantId || 0}`} value={`${item.productId}:${item.variantId || 0}`}>
                {item.itemCode} · {item.productName}{item.variant ? ` · ${item.variant}` : ""}
              </option>
            ))}
          </select>
          <input value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="Transfer quantity" className="rounded border px-3 py-2 text-sm" />
          <input value={uom} onChange={(event) => setUom(event.target.value)} placeholder="Inventory UOM" className="rounded border px-3 py-2 text-sm" />
          <input type="date" value={transferDate} onChange={(event) => setTransferDate(event.target.value)} className="rounded border px-3 py-2 text-sm" />
          <input value={remarks} onChange={(event) => setRemarks(event.target.value)} placeholder="Remarks" className="rounded border px-3 py-2 text-sm" />
          <p className="rounded border px-3 py-2 text-sm text-gray-600">Staff: {staffName}</p>
        </div>
        <p className="mt-2 text-sm text-gray-600">Available physical stock: {available ?? "Not Recorded"}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => loadCatalog().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Search catalog</button>
          <button
            type="button"
            onClick={() => run(async () => {
              if (!selected) throw new Error("Select a product or variant SKU");
              const saved = await saveTransfer({
                sourceBucket,
                destinationBucket,
                remarks,
                transferDate,
                lines: [{
                  productId: selected.productId,
                  variantId: selected.variantId,
                  itemCode: selected.itemCode,
                  quantity: Number(quantity),
                  inventoryUom: uom,
                }],
              });
              setDetail(saved);
            })}
            className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white"
          >
            Save draft
          </button>
          <button type="button" onClick={() => downloadTransferExport().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Export Excel</button>
        </div>
      </section>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="flex flex-wrap gap-2">
          <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="Search transfer reference" className="rounded border px-3 py-2 text-sm" />
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All states</option>
            {["draft", "submitted", "approved", "completed", "rejected", "cancelled"].map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <button type="button" onClick={() => loadHistory().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Search history</button>
        </div>
        <h2 className="mt-4 text-lg font-semibold">Transfer history</h2>
        <div className="mt-3 grid gap-2">
          {transfers.map((item) => (
            <button key={item.id} type="button" className="rounded border px-3 py-2 text-left text-sm" onClick={() => run(async () => setDetail(await getTransfer(item.id)))}>
              {item.transfer_ref} · {item.source_bucket || "unverified"} to {item.destination_bucket || "unverified"} · {item.status} · {item.transfer_date || "date unverified"} · {item.staff_name || "—"}{item.historical ? " · execution disabled" : ""}
            </button>
          ))}
          {!transfers.length && <p className="text-sm text-gray-500">No transfers yet.</p>}
        </div>
      </section>
      {detail && (
        <section className="mt-5 rounded bg-white p-4 shadow print:block">
          <h2 className="text-lg font-semibold">Stock transfer slip</h2>
          <p className="text-sm">{detail.transfer.transfer_ref} · {detail.transfer.status} · staff {detail.transfer.staff_name || "—"}</p>
          <p className="text-sm">{detail.transfer.source_bucket} to {detail.transfer.destination_bucket} · {detail.transfer.transfer_date}</p>
          {(detail.lines || []).map((line) => (
            <p key={line.id} className="text-sm">{line.item_code} · {line.quantity} {line.inventory_uom} · source {line.source_before ?? "—"} to {line.source_after ?? "—"}</p>
          ))}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => run(async () => setDetail(await submitTransfer(detail.transfer.id)))} className="rounded border px-3 py-2 text-xs">Submit</button>
            <button type="button" onClick={() => run(async () => setDetail(await approveTransfer(detail.transfer.id)))} className="rounded bg-black px-3 py-2 text-xs text-white">Approve</button>
            <button type="button" onClick={() => run(async () => setDetail(await completeTransfer(detail.transfer.id)))} className="rounded border px-3 py-2 text-xs">Complete</button>
            <button type="button" onClick={() => run(async () => setDetail(await rejectTransfer(detail.transfer.id, "Rejected from transfer workspace")))} className="rounded border px-3 py-2 text-xs">Reject</button>
            <button type="button" onClick={() => run(async () => setDetail(await cancelTransfer(detail.transfer.id, "Cancelled from transfer workspace")))} className="rounded border px-3 py-2 text-xs">Cancel</button>
            <button type="button" onClick={() => window.print()} className="rounded border px-3 py-2 text-xs">Print slip</button>
          </div>
        </section>
      )}
    </div>
  );
}
