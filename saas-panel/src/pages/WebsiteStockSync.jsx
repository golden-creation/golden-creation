import React, { useEffect, useState } from "react";
import {
  applyWebsiteStockSync,
  downloadWebsiteSyncCorrection,
  getWebsiteSyncFoundation,
  previewWebsiteStockSync,
  updateWebsiteSyncPolicy,
} from "../lib/adminApi";

export default function WebsiteStockSync() {
  const [foundation, setFoundation] = useState({ policy: {}, history: [], gates: {} });
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");

  const load = async () => setFoundation(await getWebsiteSyncFoundation());

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Website Stock Synchronization</h1>
      <p className="mt-2 text-sm text-gray-600">
        BUSY book stock, verified physical stock, damaged quantity, outstanding commitments, and website sellable stock stay separate. Production synchronization stays disabled.
      </p>
      <p className="mt-2 text-sm text-amber-800">
        Policy: {foundation.policy?.policy || "pending_owner_approval"} · Owner approved: {foundation.policy?.ownerApproved ? "yes" : "no"} · Production activation: off
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={async () => {
            try {
              setPreview(await previewWebsiteStockSync({}));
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
            <p className="mt-2 text-sm text-red-800">Historical website synchronization stays preview-only. Unknown BUSY quantities are not shown as verified zero. Apply remains disabled.</p>
          )}
          <table className="mt-3 min-w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="px-2 py-2">SKU</th>
                <th className="px-2 py-2">BUSY</th>
                <th className="px-2 py-2">Shop</th>
                <th className="px-2 py-2">Warehouse</th>
                <th className="px-2 py-2">Damaged</th>
                <th className="px-2 py-2">Commitments</th>
                <th className="px-2 py-2">Current website</th>
                <th className="px-2 py-2">Proposed</th>
                <th className="px-2 py-2">Reason</th>
              </tr>
            </thead>
            <tbody>
              {(preview.lines || []).slice(0, 50).map((line) => (
                <tr key={line.id || line.item_code} className="border-b">
                  <td className="px-2 py-2">{line.item_code || line.itemCode}</td>
                  <td className="px-2 py-2">{line.busy_book_stock ?? line.busyBookStock ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.shop_stock ?? line.shopStock ?? "Not Counted"}</td>
                  <td className="px-2 py-2">{line.warehouse_stock ?? line.warehouseStock ?? "Not Counted"}</td>
                  <td className="px-2 py-2">{line.damaged_non_sellable ?? line.damagedNonSellable ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.outstanding_commitments ?? line.outstandingCommitments ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.current_website_stock ?? line.currentWebsiteStock ?? "Unverified"}</td>
                  <td className="px-2 py-2">{line.proposed_website_stock ?? line.proposedWebsiteStock ?? "Blocked"}</td>
                  <td className="px-2 py-2">{line.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 flex flex-wrap gap-2">
            {preview.batch?.id ? (
              <>
                <button type="button" onClick={() => applyWebsiteStockSync(preview.batch.id).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-xs">Apply isolated synchronization</button>
                <button type="button" onClick={() => downloadWebsiteSyncCorrection(preview.batch.id).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-xs">Correction workbook</button>
              </>
            ) : null}
          </div>
        </section>
      )}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Synchronization history</h2>
        {(foundation.history || []).map((row) => <p key={row.id} className="text-sm">{row.batch_ref} · {row.status} · {row.policy_value}</p>)}
      </section>
    </div>
  );
}
