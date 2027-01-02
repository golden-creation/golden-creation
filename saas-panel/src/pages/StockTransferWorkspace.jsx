import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  approveStockTransferMovement,
  cancelStockTransferMovement,
  dispatchStockTransferMovement,
  downloadStockTransferSheet,
  getInventoryGates,
  getStockTransferCatalog,
  getStockTransferMovement,
  getStockTransferMovements,
  previewMovementSheetSync,
  previewStockTransferMovement,
  receiveStockTransferMovement,
  rejectStockTransferMovement,
  saveStockTransferMovement,
  simulateStockTransferMovement,
  submitStockTransferMovement,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";
import { transferPreviewStatus, transferStatus } from "../lib/inventoryGateStatus";

function currentStaffName() {
  try {
    const admin = JSON.parse(localStorage.getItem("lekhanmart_admin_user") || "{}");
    return admin.name || admin.email || "Signed-in staff";
  } catch {
    return "Signed-in staff";
  }
}

function newTransferRequestId() {
  return globalThis.crypto?.randomUUID?.() || `stf-${Date.now()}`;
}

export default function StockTransferWorkspace() {
  const [searchParams] = useSearchParams();
  const [catalog, setCatalog] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [detail, setDetail] = useState(null);
  const [preview, setPreview] = useState(null);
  const [query, setQuery] = useState(searchParams.get("sku") || "");
  const [historyQuery, setHistoryQuery] = useState("");
  const [status, setStatus] = useState("");
  const [sourceBucket, setSourceBucket] = useState("shop");
  const [destinationBucket, setDestinationBucket] = useState("warehouse");
  const [itemKey, setItemKey] = useState("");
  const [quantity, setQuantity] = useState("");
  const [uom, setUom] = useState("Pcs.");
  const [remarks, setRemarks] = useState("");
  const [receivedQuantity, setReceivedQuantity] = useState("");
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [message, setMessage] = useState("");
  const [gates, setGates] = useState(null);
  const [draftRequestId, setDraftRequestId] = useState("");
  const staffName = currentStaffName();

  const loadCatalog = async () => {
    const items = await getStockTransferCatalog({ q: query });
    setCatalog(items.items || []);
  };

  const loadHistory = async () => {
    const history = await getStockTransferMovements();
    setTransfers((history.transfers || []).filter((item) => {
      const matchesStatus = !status || item.status === status;
      const matchesQuery = !historyQuery || String(item.transferRef || item.batchRef || "").includes(historyQuery);
      return matchesStatus && matchesQuery;
    }));
  };

  const load = async () => {
    await loadCatalog();
    await loadHistory();
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, [status, query]);

  useEffect(() => {
    getInventoryGates()
      .then(setGates)
      .catch(() => setGates({ isolatedOperationalApplication: false, registerPostingEnabled: false }));
  }, []);

  const selected = catalog.find((item) => `${item.productId}:${item.variantId || 0}` === itemKey);
  const available = sourceBucket === "warehouse" ? selected?.warehouseQty : selected?.shopQty;
  const verifiedUnits = selected?.uom?.units || [];
  const uomBlocked = Boolean(selected?.uom && !selected.uom.ready);
  const selectItem = (key) => {
    setItemKey(key);
    const item = catalog.find((row) => `${row.productId}:${row.variantId || 0}` === key);
    if (item?.uom) setUom(item.uom.inventoryUom || "");
  };
  const draftPayload = () => {
    if (!selected) throw new Error("Select a product or variant SKU");
    if (uomBlocked) throw new Error("This product has no verified stock unit. A Super Admin must confirm it in Inventory first.");
    const clientRequestId = draftRequestId || newTransferRequestId();
    if (!draftRequestId) setDraftRequestId(clientRequestId);
    return {
      sourceBucket,
      destinationBucket,
      remarks,
      transferDate,
      clientRequestId,
      lines: [{
        productId: selected.productId,
        variantId: selected.variantId,
        itemCode: selected.itemCode,
        catalogIdentity: selected.catalogIdentity,
        quantity,
        uom,
      }],
    };
  };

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
      <h1 className="text-2xl font-semibold">Stock Transfers</h1>
      <p className="mt-2 text-sm text-gray-600">
        Shop to Warehouse and Warehouse to Shop transfers use approved physical counts and verified inventory UOM. Internal transfers keep total company stock and BUSY Main Store combined stock unchanged. Internal transfer completion: {transferStatus(gates, "enabled after approval", "OFF")}. Isolated testing: {gates?.isolatedOperationalApplication ? "Shop/Warehouse physical posting may apply after approval" : "off"}. Website stock, BUSY API, and Google Sheets remain disabled.
      </p>
      <InventoryManualEntryGrid section="transfer" onSaved={() => load().catch(() => {})} />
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
            onChange={(event) => selectItem(event.target.value)}
            className="rounded border px-3 py-2 text-sm"
          >
            <option value="">Select product or variant SKU</option>
            {catalog.map((item) => (
              <option key={`${item.productId}:${item.variantId || 0}`} value={`${item.productId}:${item.variantId || 0}`}>
                {item.itemCode} · shop {item.shopQty ?? "Not Recorded"} · warehouse {item.warehouseQty ?? "Not Recorded"}
              </option>
            ))}
          </select>
          <input value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="Transfer quantity" className="rounded border px-3 py-2 text-sm" />
          {selected?.uom ? (
            <select aria-label="Inventory UOM" value={uom} disabled={uomBlocked} onChange={(event) => setUom(event.target.value)} className="rounded border px-3 py-2 text-sm">
              {uomBlocked && <option value="">Stock unit not configured</option>}
              {verifiedUnits.map((unit) => <option key={unit.unitId} value={unit.label}>{unit.label}</option>)}
            </select>
          ) : (
            <input value={uom} onChange={(event) => setUom(event.target.value)} placeholder="Inventory UOM" className="rounded border px-3 py-2 text-sm" />
          )}
          <input type="date" value={transferDate} onChange={(event) => setTransferDate(event.target.value)} className="rounded border px-3 py-2 text-sm" />
          <input value={remarks} onChange={(event) => setRemarks(event.target.value)} placeholder="Remarks" className="rounded border px-3 py-2 text-sm" />
          <p className="rounded border px-3 py-2 text-sm text-gray-600">Staff: {staffName}</p>
        </div>
        <p className="mt-2 text-sm text-gray-600">Available physical stock: {available ?? "Not Recorded"}{available != null && selected?.uom?.baseUnit ? ` ${selected.uom.baseUnit}` : ""}</p>
        {uomBlocked && <p className="mt-2 text-sm text-red-700">This product has no verified stock unit. A Super Admin must confirm it in Inventory first.</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => loadCatalog().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Search catalog</button>
          <button type="button" onClick={() => run(async () => setPreview(await previewStockTransferMovement(draftPayload())))} className="rounded border px-3 py-2 text-sm">Preview simulated impact</button>
          <button type="button" onClick={() => run(async () => {
            const saved = await saveStockTransferMovement(draftPayload());
            setDraftRequestId("");
            setDetail(saved);
          })} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Save draft</button>
          <button type="button" onClick={() => downloadStockTransferSheet().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Download transfer sheet</button>
          <button
            type="button"
            onClick={() => previewMovementSheetSync({
              worksheetKey: "transfers",
              rows: transfers.map((item) => ({
                rowIdentity: item.transferRef || item.batchRef,
                quantity: item.lines?.[0]?.inventoryQuantity,
                status: item.status,
              })),
            }).then((sheet) => setMessage(`Sheet preview accepted ${sheet.accepted?.length || 0} rows. Google synchronization stays OFF.`)).catch((error) => setMessage(error.message))}
            className="rounded border px-3 py-2 text-sm"
          >
            Preview sheet mapping
          </button>
        </div>
      </section>
      {preview && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Simulated stock impact</h2>
          <p className="text-sm">Company stock conserved: {preview.companyStockConserved ? "yes" : "no"} · BUSY Main Store unchanged: yes · {transferPreviewStatus(gates, preview.sourceBucket, preview.destinationBucket)}</p>
          {(preview.lines || []).map((line) => (
            <p key={line.catalogIdentity || line.itemCode} className="text-sm">
              {line.itemCode} · {line.inventoryQuantity} {line.conversion?.inventoryUom || ""} · source {line.sourceBefore} → {line.sourceAfter} · destination {line.destinationBefore} → {line.destinationAfter}
              {line.errors?.length ? <span className="block text-red-700">{line.errors.join(". ")}</span> : null}
            </p>
          ))}
          {preview.errors?.length ? <p className="text-sm text-red-700">{preview.errors.join(". ")}</p> : null}
        </section>
      )}
      {message && <p className={`mt-3 text-sm ${/Sheet preview/.test(message) ? "text-amber-800" : "text-red-700"}`}>{message}</p>}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="flex flex-wrap gap-2">
          <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="Search transfer reference" className="rounded border px-3 py-2 text-sm" />
          <select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All states</option>
            {["draft", "submitted", "approved", "in_transit", "received", "rejected", "cancelled"].map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <button type="button" onClick={() => loadHistory().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Search history</button>
        </div>
        <h2 className="mt-4 text-lg font-semibold">Transfer history</h2>
        <div className="mt-3 grid gap-2">
          {transfers.map((item) => (
            <button key={item.id} type="button" className="rounded border px-3 py-2 text-left text-sm" onClick={() => run(async () => setDetail(await getStockTransferMovement(item.id)))}>
              {item.transferRef || item.batchRef} · {item.sourceBucket} to {item.destinationBucket} · {item.status} · {item.transferDate || "date unverified"} · {item.staffName || "—"}
            </button>
          ))}
          {!transfers.length && <p className="text-sm text-gray-500">No transfers yet.</p>}
        </div>
      </section>
      {detail && (
        <section className="mt-5 rounded bg-white p-4 shadow print:block">
          <h2 className="text-lg font-semibold">Stock transfer slip</h2>
          <p className="text-sm">{detail.transfer.transferRef || detail.transfer.batchRef} · {detail.transfer.status} · staff {detail.transfer.staffName || "—"}</p>
          <p className="text-sm">{detail.transfer.sourceBucket} to {detail.transfer.destinationBucket} · {detail.transfer.transferDate}</p>
          {(detail.lines || []).map((line) => (
            <p key={line.catalogIdentity || line.itemCode} className="text-sm">
              {line.itemCode} · {line.inventoryQuantity} {line.conversion?.inventoryUom || ""} · source {line.sourceBefore ?? "—"} to {line.sourceAfter ?? "—"} · received {line.receivedQuantity ?? "—"} · discrepancy {line.discrepancyQuantity ?? "—"}
            </p>
          ))}
          <input value={receivedQuantity} onChange={(event) => setReceivedQuantity(event.target.value)} placeholder="Received quantity for partial receipt" className="mt-3 w-full rounded border px-3 py-2 text-sm" />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => run(async () => setDetail(await submitStockTransferMovement(detail.transfer.id)))} className="rounded border px-3 py-2 text-xs">Submit</button>
            <button type="button" onClick={() => run(async () => setDetail(await approveStockTransferMovement(detail.transfer.id)))} className="rounded bg-black px-3 py-2 text-xs text-white">Approve</button>
            <button type="button" onClick={() => run(async () => setDetail(await dispatchStockTransferMovement(detail.transfer.id)))} className="rounded border px-3 py-2 text-xs">Mark in transit</button>
            <button
              type="button"
              onClick={() => run(async () => setDetail(await receiveStockTransferMovement(detail.transfer.id, (detail.lines || []).map((line) => ({
                itemCode: line.itemCode,
                receivedQuantity: receivedQuantity || line.inventoryQuantity,
              })))))}
              className="rounded border px-3 py-2 text-xs"
            >
              Receive
            </button>
            <button type="button" onClick={() => run(async () => setPreview({
                ...(await simulateStockTransferMovement(detail.transfer.id)),
                sourceBucket: detail.transfer.sourceBucket,
                destinationBucket: detail.transfer.destinationBucket,
              }))} className="rounded border px-3 py-2 text-xs">Simulate execution</button>
            <button type="button" onClick={() => run(async () => setDetail(await rejectStockTransferMovement(detail.transfer.id, "Rejected from transfer workspace")))} className="rounded border px-3 py-2 text-xs">Reject</button>
            <button type="button" onClick={() => run(async () => setDetail(await cancelStockTransferMovement(detail.transfer.id, "Cancelled from transfer workspace")))} className="rounded border px-3 py-2 text-xs">Cancel</button>
            <button type="button" onClick={() => window.print()} className="rounded border px-3 py-2 text-xs">Print slip</button>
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
