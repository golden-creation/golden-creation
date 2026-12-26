import React, { useEffect, useState } from "react";
import {
  applyWebsiteStockSync,
  downloadWebsiteSyncCorrection,
  getWebsiteSyncFoundation,
  previewWebsiteStockSync,
  updateWebsiteSyncPolicy,
} from "../lib/adminApi";
import { displayPhysicalEvidence, displayStockEvidence } from "../lib/inventoryReconciliationUi";

const PAGE_SIZE = 50;

function evidenceLabel(kind, value, verified) {
  if (kind === "missing") return "Not Counted";
  if (kind === "unverified_zero") return "Unverified zero";
  if (kind === "confirmed_zero") return "Verified zero";
  if (kind === "verified_positive") return displayStockEvidence(value, { verified: true });
  if (kind === "unverified") return displayPhysicalEvidence(value, false);
  return displayPhysicalEvidence(value, verified);
}

export default function WebsiteStockSync() {
  const [foundation, setFoundation] = useState({ policy: {}, history: [], gates: {} });
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState([]);
  const [skuFilter, setSkuFilter] = useState("");
  const isolated = Boolean(foundation.gates?.isolatedApplicationEnabled);

  const load = async () => setFoundation(await getWebsiteSyncFoundation());

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  const lines = (preview?.lines || []).filter((line) => {
    const sku = String(line.item_code || line.itemCode || "").toLowerCase();
    return !skuFilter || sku.includes(skuFilter.toLowerCase());
  });
  const pageCount = Math.max(1, Math.ceil(lines.length / PAGE_SIZE));
  const visible = lines.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const toggle = (sku) => setSelected((current) => (current.includes(sku) ? current.filter((item) => item !== sku) : [...current, sku]));

  return (
    <div>
      <h1 className="text-2xl font-semibold">Website Stock Synchronization</h1>
      <p className="mt-2 text-sm text-gray-600">
        BUSY book stock, physical stock, damaged quantity, outstanding commitments, and website sellable stock stay separate. Current website sellable stock is preserved until an owner-approved synchronization. Production synchronization stays disabled.
      </p>
      <p className="mt-2 text-sm text-amber-800">
        Policy: {foundation.policy?.policy === "pending_owner_approval" ? "Pending owner approval" : (foundation.policy?.policy || "Pending owner approval")} · Owner approved: {foundation.policy?.ownerApproved ? "yes" : "no"} · Production activation: off
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={async () => {
            try {
              setPreview(await previewWebsiteStockSync({}));
              setPage(1);
              setMessage("Preview completed. Website stock was not changed.");
              await load();
            } catch (error) {
              setMessage(error.message);
            }
          }}
          className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white"
        >
          Preview synchronization
        </button>
        <input value={skuFilter} onChange={(event) => setSkuFilter(event.target.value)} placeholder="Filter SKU" className="rounded border px-3 py-2 text-sm" />
        <button
          type="button"
          onClick={() => setSelected(lines.map((line) => line.item_code || line.itemCode).filter(Boolean))}
          className="rounded border px-3 py-2 text-sm"
        >
          Select filtered
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              const next = await previewWebsiteStockSync({});
              const wanted = new Set(selected);
              const filtered = (next.lines || []).filter((line) => {
                const sku = line.item_code || line.itemCode;
                if (wanted.size) return wanted.has(sku);
                if (!skuFilter) return true;
                return String(sku || "").toLowerCase().includes(skuFilter.toLowerCase());
              });
              setPreview({ ...next, lines: filtered });
              setPage(1);
              setMessage(`Previewed ${filtered.length} selected or filtered products. Website stock was not changed.`);
            } catch (error) {
              setMessage(error.message);
            }
          }}
          className="rounded border px-3 py-2 text-sm"
        >
          Preview selected
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              await updateWebsiteSyncPolicy({ policy: "pending_owner_approval" });
              setMessage("Policy remains pending owner approval.");
              await load();
            } catch (error) {
              setMessage(error.message);
            }
          }}
          className="rounded border px-3 py-2 text-sm"
        >
          Keep pending owner approval
        </button>
      </div>
      {message && <p className="mt-3 text-sm text-gray-700">{message}</p>}
      {preview && (
        <section className="mt-5 overflow-x-auto rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Preview {preview.batch?.batch_ref}</h2>
          {preview.previewOnly && (
            <p className="mt-2 text-sm text-red-800">Historical website synchronization stays preview-only. Missing quantities are not treated as zero. Apply remains disabled.</p>
          )}
          <table className="mt-3 min-w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="px-2 py-2">Select</th>
                <th className="px-2 py-2">SKU</th>
                <th className="px-2 py-2">BUSY</th>
                <th className="px-2 py-2">Shop</th>
                <th className="px-2 py-2">Warehouse</th>
                <th className="px-2 py-2">Damaged</th>
                <th className="px-2 py-2">Commitments</th>
                <th className="px-2 py-2">Current website</th>
                <th className="px-2 py-2">Proposed</th>
                <th className="px-2 py-2">Difference</th>
                <th className="px-2 py-2">Reason</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((line) => (
                <tr key={line.id || line.item_code || line.itemCode} className="border-b">
                  <td className="px-2 py-2">
                    <input
                      type="checkbox"
                      checked={selected.includes(line.item_code || line.itemCode)}
                      onChange={() => toggle(line.item_code || line.itemCode)}
                    />
                  </td>
                  <td className="px-2 py-2">{line.item_code || line.itemCode}</td>
                  <td className="px-2 py-2">{line.busy_book_stock ?? line.busyBookStock ?? "Unverified"}</td>
                  <td className="px-2 py-2">{evidenceLabel(line.shopEvidence, line.shop_stock ?? line.shopStock, line.shopVerified)}</td>
                  <td className="px-2 py-2">{evidenceLabel(line.warehouseEvidence, line.warehouse_stock ?? line.warehouseStock, line.warehouseVerified)}</td>
                  <td className="px-2 py-2">{line.damaged_non_sellable ?? line.damagedNonSellable ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.outstanding_commitments ?? line.outstandingCommitments ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.current_website_stock ?? line.currentWebsiteStock ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.proposed_website_stock ?? line.proposedWebsiteStock ?? "Blocked"}</td>
                  <td className="px-2 py-2">{line.difference ?? "—"}</td>
                  <td className="px-2 py-2">{line.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} className="rounded border px-3 py-2 text-sm">Previous</button>
            <span className="px-2 py-2 text-sm">Page {page} of {pageCount}</span>
            <button type="button" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)} className="rounded border px-3 py-2 text-sm">Next</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {preview.batch?.id && isolated ? (
              <>
                <button type="button" onClick={() => applyWebsiteStockSync(preview.batch.id).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-xs">Apply isolated synchronization</button>
                <button type="button" onClick={() => downloadWebsiteSyncCorrection(preview.batch.id).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-xs">Correction workbook</button>
              </>
            ) : (
              <p className="text-sm text-orange-800">Website synchronization apply stays blocked until separate owner approval. Current website stock is unchanged. Preview requires verified physical stock, verified identity and an approved sellable-stock policy.</p>
            )}
          </div>
        </section>
      )}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Synchronization history</h2>
        {(foundation.history || []).map((row) => <p key={row.id} className="text-sm">{row.batch_ref} · {row.status} · {row.policy_value === "pending_owner_approval" ? "Pending owner approval" : row.policy_value}</p>)}
      </section>
    </div>
  );
}
