import React, { useEffect, useState } from "react";
import {
  approveBtcCase,
  confirmBtcPosting,
  downloadBtcExport,
  getBtcCase,
  getBtcCases,
  rejectBtcCase,
  resolveBtcCase,
  saveBtcAllocations,
  prepareCountBtcCases,
  getPreparedBtcCases,
  allocatePreparedCountBtcCase,
  getCountReconciliation,
  getBtcResolutionCases,
  allocateBtcResolutionCase,
  matchBtcResolutionSales,
  confirmBtcResolutionPosting,
  resolveBtcResolutionCase,
  rejectBtcResolutionCase,
  downloadBtcResolutionReport,
  previewMovementSheetSync,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const reasons = ["damaged", "untraceable", "bill_to_cut", "excess", "other"];

function emptyAllocation() {
  return { reasonCategory: "bill_to_cut", quantity: "", remarks: "" };
}

export default function BtcReconciliation() {
  const [cases, setCases] = useState([]);
  const [detail, setDetail] = useState(null);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [allocations, setAllocations] = useState([emptyAllocation()]);
  const [remarks, setRemarks] = useState("");
  const [evidence, setEvidence] = useState("");
  const [message, setMessage] = useState("");
  const [discrepancyPreview, setDiscrepancyPreview] = useState(null);
  const [prepared, setPrepared] = useState([]);
  const [prepareMessage, setPrepareMessage] = useState("");
  const [reconciliation, setReconciliation] = useState(null);
  const [resolution, setResolution] = useState([]);
  const [partialQty, setPartialQty] = useState("");
  const [partialReason, setPartialReason] = useState("bill_to_cut");
  const [postingEvidence, setPostingEvidence] = useState("");

  const load = async () => {
    const response = await getBtcCases({ status, q: query });
    setCases(response.cases || []);
    setDiscrepancyPreview(response.discrepancyPreview || null);
    const resolutionCases = await getBtcResolutionCases().catch(() => ({ cases: [] }));
    setResolution(resolutionCases.cases || []);
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
    getCountReconciliation().then(setReconciliation).catch(() => setReconciliation(null));
    getBtcResolutionCases().then((result) => setResolution(result.cases || [])).catch(() => setResolution([]));
  }, [status]);

  const run = async (work) => {
    try {
      await work();
      setMessage("");
      await load();
    } catch (error) {
      setMessage(error.message || "BTC action failed");
    }
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">BTC Reconciliation</h1>
      <p className="mt-2 text-sm text-gray-600">
        Historical bill-to-cut quantities are not current BUSY book stock or physical stock. New case creation, approval, resolution, and posting stay blocked until operational requirements are met.
      </p>
      <InventoryManualEntryGrid section="btc" onSaved={() => load().catch(() => {})} />
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" title="New BTC case creation stays blocked until operational requirements are met">
          Open cases from current snapshot · blocked
        </button>
        <button
          type="button"
          onClick={() => run(async () => {
            const result = await prepareCountBtcCases();
            setPrepared(result.cases || []);
            setPrepareMessage(result.blocked ? result.reason : `Prepared ${result.prepared} cases. BUSY posting stays disabled.`);
          })}
          className="rounded border px-4 py-2 text-sm"
        >
          Prepare shortage and excess cases
        </button>
        <button
          type="button"
          onClick={() => getPreparedBtcCases().then((result) => setPrepared(result.cases || [])).catch((error) => setMessage(error.message))}
          className="rounded border px-4 py-2 text-sm"
        >
          Load prepared cases
        </button>
        <button type="button" onClick={() => downloadBtcExport().catch((error) => setMessage(error.message))} className="rounded border px-4 py-2 text-sm">
          Export Excel
        </button>
        <button type="button" onClick={() => downloadBtcResolutionReport().catch((error) => setMessage(error.message))} className="rounded border px-4 py-2 text-sm">
          Download reconciliation report
        </button>
        <button
          type="button"
          onClick={() => previewMovementSheetSync({
            worksheetKey: "btc",
            rows: (resolution.length ? resolution : prepared).map((item) => ({
              rowIdentity: item.caseRef,
              remainingQuantity: item.remainingQuantity ?? item.difference,
              status: item.status,
            })),
          }).then((sheet) => setMessage(`BTC sheet preview accepted ${sheet.accepted?.length || 0} rows. Google synchronization stays OFF.`)).catch((error) => setMessage(error.message))}
          className="rounded border px-4 py-2 text-sm"
        >
          Preview BTC sheet mapping
        </button>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Item code" className="rounded border px-3 py-2 text-sm" />
        <select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded border px-3 py-2 text-sm">
          <option value="">All case states</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="resolved">Resolved</option>
        </select>
        <button type="button" onClick={() => load().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">
          Apply history filters
        </button>
      </div>
      {message && <p className={`mt-3 text-sm ${/sheet preview/i.test(message) ? "text-amber-800" : "text-red-700"}`}>{message}</p>}
      {prepareMessage && <p className="mt-3 text-sm text-amber-800">{prepareMessage}</p>}
      {reconciliation && (
        <p className="mt-3 text-sm text-gray-700">
          BUSY snapshot {reconciliation.snapshotDate || "unverified"} · coverage {reconciliation.snapshotCoverage || "none"} · fully verified {reconciliation.fullyVerified ? "yes" : "no"} · BTC preparation {reconciliation.btcPreparationEnabled ? "enabled" : "blocked"} · posting disabled.
        </p>
      )}
      {(resolution.length > 0 || prepared.length > 0) && (
        <div className="mt-4 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">BTC resolution</h2>
          <p className="mt-1 text-sm text-gray-600">Partial and complete allocations reuse STEP45-A/B evidence. Bill to Cut matches later BUSY sales vouchers. BUSY stock is not treated as changed without verified confirmation.</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <select value={partialReason} onChange={(event) => setPartialReason(event.target.value)} className="rounded border px-3 py-2 text-sm">
              {reasons.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <input value={partialQty} onChange={(event) => setPartialQty(event.target.value)} placeholder="Partial allocation quantity" className="rounded border px-3 py-2 text-sm" />
            <input value={postingEvidence} onChange={(event) => setPostingEvidence(event.target.value)} placeholder="Authoritative BUSY posting evidence" className="rounded border px-3 py-2 text-sm" />
          </div>
          {(resolution.length ? resolution : prepared).map((item) => (
            <div key={item.id || item.caseRef} className="mt-2 border-t pt-2 text-sm">
              <p>{item.caseRef} · {item.itemCode} · {item.category} · difference {item.difference} · remaining {item.remainingQuantity ?? item.difference} · {item.status} · BUSY stock changed: no</p>
              <p>Allocations: {(item.allocations || []).map((row) => `${row.reasonCategory || row.reason} ${row.quantity}`).join(", ") || "None"}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded border px-2 py-1 text-xs"
                  onClick={() => run(async () => {
                    await allocatePreparedCountBtcCase(item.id, [{
                      reasonCategory: item.category === "excess" ? "excess" : "bill_to_cut",
                      quantity: Math.abs(Number(item.difference)),
                      remarks: "Prepared allocation",
                    }]);
                    const next = await getPreparedBtcCases();
                    setPrepared(next.cases || []);
                  })}
                >
                  Allocate full difference
                </button>
                <button
                  type="button"
                  className="rounded border px-2 py-1 text-xs"
                  onClick={() => run(async () => {
                    await allocateBtcResolutionCase(item.id, [{
                      reasonCategory: partialReason,
                      quantity: partialQty || Math.abs(Number(item.remainingQuantity ?? item.difference)),
                      remarks: "Resolution allocation",
                    }]);
                    const next = await getBtcResolutionCases();
                    setResolution(next.cases || []);
                  })}
                >
                  Allocate resolution quantity
                </button>
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => run(async () => {
                  await matchBtcResolutionSales(item.id);
                  const next = await getBtcResolutionCases();
                  setResolution(next.cases || []);
                })}>Match later BUSY sales</button>
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => run(async () => {
                  await confirmBtcResolutionPosting(item.id, { reference: postingEvidence });
                  const next = await getBtcResolutionCases();
                  setResolution(next.cases || []);
                })}>Confirm posting evidence</button>
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => run(async () => {
                  await resolveBtcResolutionCase(item.id);
                  const next = await getBtcResolutionCases();
                  setResolution(next.cases || []);
                })}>Resolve</button>
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => run(async () => {
                  await rejectBtcResolutionCase(item.id, "Rejected from BTC workspace");
                  const next = await getBtcResolutionCases();
                  setResolution(next.cases || []);
                })}>Reject</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 overflow-x-auto rounded bg-white shadow">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b">
              <th className="px-3 py-2">Case</th>
              <th className="px-3 py-2">Product</th>
              <th className="px-3 py-2">Item code</th>
              <th className="px-3 py-2">Original BTC quantity</th>
              <th className="px-3 py-2">Remaining quantity</th>
              <th className="px-3 py-2">Awaiting BUSY synchronization</th>
              <th className="px-3 py-2">Quarantined quantity</th>
              <th className="px-3 py-2">Reason</th>
              <th className="px-3 py-2">Historical status</th>
            </tr>
          </thead>
          <tbody>
            {cases.map((item) => (
              <tr key={item.id} className="border-b">
                <td className="px-3 py-2">
                  <button
                    type="button"
                    className="underline"
                    onClick={() => run(async () => {
                      const next = await getBtcCase(item.id);
                      setDetail(next);
                      setAllocations((next.allocations || []).length
                        ? next.allocations.map((row) => ({
                          reasonCategory: row.reason_category,
                          quantity: String(row.quantity),
                          remarks: row.remarks || "",
                        }))
                        : [emptyAllocation()]);
                      setRemarks(next.case.remarks || "");
                      setEvidence("");
                    })}
                  >
                    {item.case_ref}
                  </button>
                </td>
                <td className="px-3 py-2">{item.product_name || item.productName || "—"}</td>
                <td className="px-3 py-2">{item.item_code}</td>
                <td className="px-3 py-2">{item.historical ? (item.original_quantity ?? "Unverified") : (item.btc_difference ?? "Unverified")}</td>
                <td className="px-3 py-2">{item.historical ? (item.remaining_quantity ?? "Unverified") : (item.physical_total ?? "Unverified")}</td>
                <td className="px-3 py-2">{item.historical ? (item.awaiting_sync_quantity ?? "Unverified") : "—"}</td>
                <td className="px-3 py-2">{item.historical ? (item.quarantined_quantity ?? "Unverified") : "—"}</td>
                <td className="px-3 py-2">{item.reason || (item.historical ? "Unverified" : `${item.btc_difference ?? ""} ${item.difference_sign || ""}`)}</td>
                <td className="px-3 py-2">{item.status}{item.historical ? " · historical read-only" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cases.length && <p className="p-4 text-sm text-gray-500">No BTC cases yet.</p>}
      </div>
      {discrepancyPreview && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Discrepancy preview</h2>
          <p className="mt-1 text-sm text-orange-800">Preview stays blocked until current BUSY book stock and physical counts are verified. Existing bill-to-cut quantities were not rounded or posted. Supported allocations: damaged, untraceable, shortage, excess, Bill to Cut.</p>
          <div className="mt-3 max-h-64 overflow-auto text-sm">
            {(discrepancyPreview.preview || []).slice(0, 50).map((row) => (
              <p key={row.itemCode || row.productId}>{row.itemCode} · {row.previewStatus} · {row.reason} · count {row.countVerification}</p>
            ))}
          </div>
        </section>
      )}
      {detail && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">{detail.case.case_ref}</h2>
          {detail.historical ? (
            <div className="mt-2 space-y-1 text-sm">
              <p>Product {detail.case.product_name || "—"} · Item code {detail.case.item_code}</p>
              <p>Original BTC quantity {detail.case.original_quantity ?? "Unverified"} · Remaining {detail.case.remaining_quantity ?? "Unverified"}</p>
              <p>Awaiting BUSY synchronization {detail.case.awaiting_sync_quantity ?? "Unverified"} · Quarantined {detail.case.quarantined_quantity ?? "Unverified"}</p>
              <p>Reason {detail.case.reason || "Unverified"} · Historical status {detail.case.status}</p>
            </div>
          ) : (
            <p className="mt-1 text-sm text-gray-600">
              Snapshot {detail.case.busy_snapshot_id || "none"} · Shop session {detail.case.shop_session_id || "none"} · Warehouse session {detail.case.warehouse_session_id || "none"}
            </p>
          )}
          <p className="mt-1 text-sm">
            Posting required: {Number(detail.case.posting_required) === 1 ? "yes" : "no"} · Independent posting confirmed: {Number(detail.case.posting_confirmed) === 1 ? "yes" : "no"}
          </p>
          <p className="mt-1 text-sm">Allocations: {(detail.allocations || []).map((row) => `${row.reason_category} ${row.quantity}`).join(", ") || "None"}</p>
          {detail.case.remarks && <p className="mt-1 text-sm">Remarks: {detail.case.remarks}</p>}
          {detail.case.evidence_json && <p className="mt-1 text-sm">Evidence: {typeof detail.case.evidence_json === "string" ? detail.case.evidence_json : JSON.stringify(detail.case.evidence_json)}</p>}
          {detail.historical && (
            <p className="mt-1 text-sm text-orange-800">Historical bill-to-cut records and audit history stay read-only. Action names are not treated as verified lifecycle states.</p>
          )}
          {!detail.historical && detail.case.status === "pending" && detail.case.difference_sign !== "zero" && (
            <div className="mt-3 space-y-3">
              {allocations.map((row, index) => (
                <div key={index} className="grid gap-3 md:grid-cols-3">
                  <select
                    value={row.reasonCategory}
                    onChange={(event) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, reasonCategory: event.target.value } : item))}
                    className="rounded border px-3 py-2 text-sm"
                  >
                    {reasons.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                  <input
                    value={row.quantity}
                    onChange={(event) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))}
                    placeholder="Quantity"
                    className="rounded border px-3 py-2 text-sm"
                  />
                  <input
                    value={row.remarks}
                    onChange={(event) => setAllocations((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, remarks: event.target.value } : item))}
                    placeholder="Allocation remarks"
                    className="rounded border px-3 py-2 text-sm"
                  />
                </div>
              ))}
              <div className="grid gap-3 md:grid-cols-2">
                <input value={remarks} onChange={(event) => setRemarks(event.target.value)} placeholder="Case remarks" className="rounded border px-3 py-2 text-sm" />
                <input value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder="Supporting evidence" className="rounded border px-3 py-2 text-sm" />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setAllocations((current) => [...current, emptyAllocation()])} className="rounded border px-3 py-2 text-sm">
                  Add allocation
                </button>
                <button
                  type="button"
                  onClick={() => run(async () => {
                    const saved = await saveBtcAllocations(detail.case.id, {
                      allocations: allocations.map((row) => ({
                        reasonCategory: row.reasonCategory,
                        quantity: Number(row.quantity),
                        remarks: row.remarks,
                      })),
                      remarks,
                      evidence: evidence ? { note: evidence } : null,
                    });
                    setDetail(saved);
                  })}
                  className="rounded border px-3 py-2 text-sm"
                >
                  Save allocation
                </button>
              </div>
            </div>
          )}
          {!detail.historical && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => run(async () => setDetail(await approveBtcCase(detail.case.id)))} className="rounded bg-black px-3 py-2 text-xs text-white">Approve</button>
              <button type="button" onClick={() => run(async () => setDetail(await rejectBtcCase(detail.case.id, "Rejected from BTC workspace")))} className="rounded border px-3 py-2 text-xs">Reject</button>
              <button type="button" onClick={() => run(async () => setDetail(await confirmBtcPosting(detail.case.id, "Independent posting confirmed")))} className="rounded border px-3 py-2 text-xs">Confirm independent posting</button>
              <button type="button" onClick={() => run(async () => setDetail(await resolveBtcCase(detail.case.id)))} className="rounded border px-3 py-2 text-xs">Resolve</button>
            </div>
          )}
          <div className="mt-3 max-h-32 overflow-auto text-xs text-gray-600">
            {(detail.audit || []).map((entry) => (
              <p key={entry.id}>
                {entry.action || "history"} · qty {entry.quantity ?? "—"} · remaining {entry.previous_remaining_quantity ?? entry.previousRemainingQuantity ?? "—"} → {entry.new_remaining_quantity ?? entry.newRemainingQuantity ?? "—"} · {entry.notes || ""}
              </p>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
