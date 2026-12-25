import React, { useEffect, useState } from "react";
import {
  approveInventoryAdjustment,
  downloadInventoryAdjustmentReport,
  getInventoryAdjustment,
  getInventoryAdjustments,
  getStockTransferCatalog,
  previewInventoryAdjustment,
  rejectInventoryAdjustment,
  reverseInventoryAdjustment,
  saveInventoryAdjustment,
  submitInventoryAdjustment,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const reasons = [
  ["damaged", "Damaged stock"],
  ["missing", "Missing stock"],
  ["excess", "Excess stock"],
  ["counting_correction", "Counting correction"],
  ["supplier_return", "Supplier return"],
  ["write_off", "Approved write-off"],
];

export default function BusyAdjustmentWorkspace() {
  const [catalog, setCatalog] = useState([]);
  const [adjustments, setAdjustments] = useState([]);
  const [detail, setDetail] = useState(null);
  const [preview, setPreview] = useState(null);
  const [itemKey, setItemKey] = useState("");
  const [reason, setReason] = useState("damaged");
  const [direction, setDirection] = useState("decrease");
  const [quantity, setQuantity] = useState("");
  const [uom, setUom] = useState("Pcs.");
  const [evidence, setEvidence] = useState("");
  const [adjustmentDate, setAdjustmentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [message, setMessage] = useState("");

  const selected = catalog.find((item) => `${item.productId}:${item.variantId || 0}` === itemKey);

  const load = async () => {
    const [items, history] = await Promise.all([getStockTransferCatalog(), getInventoryAdjustments()]);
    setCatalog(items.items || []);
    setAdjustments(history.adjustments || []);
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  const payload = () => {
    if (!selected) throw new Error("Select a product or variant SKU");
    if (!String(evidence).trim()) throw new Error("Supporting evidence is required");
    return {
      productId: selected.productId,
      variantId: selected.variantId,
      itemCode: selected.itemCode,
      catalogIdentity: selected.catalogIdentity,
      reason,
      direction: reason === "counting_correction" ? direction : undefined,
      quantity,
      uom,
      evidence,
      adjustmentDate,
    };
  };

  const run = async (work) => {
    try {
      await work();
      setMessage("");
      await load();
    } catch (error) {
      setMessage(error.message || "Adjustment action failed");
    }
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">Inventory Adjustments</h1>
      <p className="mt-2 text-sm text-gray-600">
        Damaged, missing, excess, counting corrections, supplier returns and approved write-offs require a reason, quantity, supporting evidence and authorized approval. Sellable and non-sellable quantities stay separate. Operational adjustments stay OFF. Approved history is reversed rather than deleted.
      </p>
      <InventoryManualEntryGrid section="adjustment" onSaved={() => load().catch(() => {})} />
      <p className="mt-2 text-sm text-amber-800">Operational execution: disabled · BUSY posting: disabled · Website stock writes: disabled</p>
      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 md:grid-cols-3">
          <select value={itemKey} onChange={(event) => setItemKey(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">Select product or variant SKU</option>
            {catalog.map((item) => (
              <option key={`${item.productId}:${item.variantId || 0}`} value={`${item.productId}:${item.variantId || 0}`}>
                {item.itemCode}
              </option>
            ))}
          </select>
          <select value={reason} onChange={(event) => setReason(event.target.value)} className="rounded border px-3 py-2 text-sm">
            {reasons.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          {reason === "counting_correction" && (
            <select value={direction} onChange={(event) => setDirection(event.target.value)} className="rounded border px-3 py-2 text-sm">
              <option value="increase">Increase</option>
              <option value="decrease">Decrease</option>
            </select>
          )}
          <input value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="Quantity" className="rounded border px-3 py-2 text-sm" />
          <input value={uom} onChange={(event) => setUom(event.target.value)} placeholder="Inventory UOM" className="rounded border px-3 py-2 text-sm" />
          <input type="date" value={adjustmentDate} onChange={(event) => setAdjustmentDate(event.target.value)} className="rounded border px-3 py-2 text-sm" />
          <input value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder="Supporting evidence" className="rounded border px-3 py-2 text-sm md:col-span-2" />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => run(async () => setPreview(await previewInventoryAdjustment(payload())))} className="rounded border px-3 py-2 text-sm">Preview simulated impact</button>
          <button type="button" onClick={() => run(async () => setDetail(await saveInventoryAdjustment(payload())))} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Save draft</button>
          <button type="button" onClick={() => downloadInventoryAdjustmentReport().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Download adjustment report</button>
        </div>
      </section>
      {preview && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Simulated stock impact</h2>
          <p className="text-sm">{preview.itemCode} · {preview.reason} · qty {preview.quantity} · sellable {preview.sellableQuantity} · non-sellable {preview.nonSellableQuantity} · impact {preview.stockImpactPreview}</p>
          <p className="text-sm">Operational stock changed: no</p>
        </section>
      )}
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Adjustment history</h2>
        <div className="mt-3 grid gap-2">
          {adjustments.map((item) => (
            <button key={item.id} type="button" className="rounded border px-3 py-2 text-left text-sm" onClick={() => run(async () => setDetail(await getInventoryAdjustment(item.id)))}>
              {item.batchRef} · {item.itemCode} · {item.reason} · {item.quantity} · {item.status}
            </button>
          ))}
          {!adjustments.length && <p className="text-sm text-gray-500">No inventory adjustments yet.</p>}
        </div>
      </section>
      {detail && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">{detail.adjustment.batchRef || "Adjustment"}</h2>
          <p className="text-sm">{detail.adjustment.itemCode} · {detail.adjustment.reason} · {detail.adjustment.status}</p>
          <p className="text-sm">Sellable {detail.adjustment.sellableQuantity} · Non-sellable {detail.adjustment.nonSellableQuantity} · Evidence {detail.adjustment.evidence || "—"}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => run(async () => setDetail(await submitInventoryAdjustment(detail.adjustment.id)))} className="rounded border px-3 py-2 text-xs">Submit</button>
            <button type="button" onClick={() => run(async () => setDetail(await approveInventoryAdjustment(detail.adjustment.id)))} className="rounded bg-black px-3 py-2 text-xs text-white">Approve</button>
            <button type="button" onClick={() => run(async () => setDetail(await rejectInventoryAdjustment(detail.adjustment.id, "Rejected from adjustment workspace")))} className="rounded border px-3 py-2 text-xs">Reject</button>
            <button type="button" onClick={() => run(async () => setDetail(await reverseInventoryAdjustment(detail.adjustment.id, "Reversed from adjustment workspace")))} className="rounded border px-3 py-2 text-xs">Reverse</button>
          </div>
          <div className="mt-3 max-h-32 overflow-auto text-xs text-gray-600">
            {(detail.audit || []).map((entry, index) => (
              <p key={`${entry.action}-${index}`}>{entry.action} · {entry.at} · {entry.reason || ""}</p>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
