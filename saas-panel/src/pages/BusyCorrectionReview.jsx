import React, { useEffect, useMemo, useState } from "react";
import {
  approveBusyCorrections,
  bulkApproveBusyCorrections,
  downloadBusyCorrectionReport,
  getBusyCorrectionHistory,
  getBusyCorrectionReview,
  previewBusyCorrectionWorkbook,
  rejectBusyCorrections,
  stageBusyCorrectionWorkbook,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const STATUS_FILTERS = ["all", "accepted", "rejected", "unresolved", "quarantined", "approved"];

export default function BusyCorrectionReview() {
  const [file, setFile] = useState(null);
  const [review, setReview] = useState(null);
  const [history, setHistory] = useState([]);
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState([]);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    const [next, historyResponse] = await Promise.all([
      getBusyCorrectionReview(),
      getBusyCorrectionHistory(),
    ]);
    setReview(next);
    setHistory(historyResponse.history || []);
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  const items = useMemo(() => {
    const rows = review?.items || [];
    if (filter === "all") return rows;
    return rows.filter((item) => item.status === filter);
  }, [review, filter]);

  const run = async (work) => {
    try {
      const next = await work();
      if (next?.items) setReview(next);
      else await load();
      setMessage("");
      await load();
    } catch (error) {
      setMessage(error.message || "BUSY correction action failed");
    }
  };

  const toggle = (sourceRow) => {
    setSelected((current) => (
      current.includes(sourceRow) ? current.filter((item) => item !== sourceRow) : [...current, sourceRow]
    ));
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">BUSY Correction Review</h1>
      <p className="mt-2 text-sm text-gray-600">
        Staff remarks stay pending until an authorized review. Ambiguous mappings are never approved automatically. Products are not created and SKUs are not changed. Quarantine exclusions stay in place until individually resolved.
      </p>
      <InventoryManualEntryGrid section="busy-correction" onSaved={() => load().catch(() => {})} />
      <section className="mt-5 rounded bg-white p-4 shadow">
        <input
          type="file"
          accept=".xlsx,.xls"
          onChange={(event) => setFile(event.target.files?.[0] || null)}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => run(() => previewBusyCorrectionWorkbook(file))}>
            Preview corrections
          </button>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => run(() => stageBusyCorrectionWorkbook(file))}>
            Stage review
          </button>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => run(() => bulkApproveBusyCorrections())}>
            Bulk approve eligible
          </button>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => run(() => approveBusyCorrections({ sourceRows: selected, resolved: true, reason }))}>
            Approve selected
          </button>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => run(() => rejectBusyCorrections({ sourceRows: selected, reason }))}>
            Reject selected
          </button>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => downloadBusyCorrectionReport().catch((error) => setMessage(error.message))}>
            Download correction report
          </button>
        </div>
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Resolution, rejection or correction reason"
          className="mt-3 w-full rounded border px-3 py-2 text-sm"
        />
      </section>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      {review?.summary && (
        <p className="mt-3 text-sm text-gray-700">
          Accepted {review.summary.accepted} · rejected {review.summary.rejected} · unresolved {review.summary.unresolved} · quarantined {review.summary.quarantined} · approved {review.summary.approved} · bulk eligible {review.summary.bulkEligible}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {STATUS_FILTERS.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setFilter(item)}
            className={`rounded px-3 py-1 text-xs ${filter === item ? "bg-[#A68B5B] text-white" : "bg-white"}`}
          >
            {item}
          </button>
        ))}
      </div>
      <div className="mt-4 overflow-x-auto rounded bg-white shadow">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b text-xs uppercase text-gray-500">
              <th className="px-3 py-2">Select</th>
              <th className="px-3 py-2">Row</th>
              <th className="px-3 py-2">Item code</th>
              <th className="px-3 py-2">Class</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Remark</th>
              <th className="px-3 py-2">Reasons</th>
            </tr>
          </thead>
          <tbody>
            {items.slice(0, 200).map((item) => (
              <tr key={`${item.sourceRow}-${item.itemCode}`} className="border-b">
                <td className="px-3 py-2">
                  <input type="checkbox" checked={selected.includes(item.sourceRow)} onChange={() => toggle(item.sourceRow)} />
                </td>
                <td className="px-3 py-2">{item.sourceRow}</td>
                <td className="px-3 py-2">{item.itemCode}</td>
                <td className="px-3 py-2">{item.primaryClass}</td>
                <td className="px-3 py-2">{item.status}</td>
                <td className="px-3 py-2">{item.staffRemarks}</td>
                <td className="px-3 py-2">{(item.reasons || []).join("; ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Correction history</h2>
        <ul className="mt-2 space-y-2 text-sm">
          {history.map((entry) => (
            <li key={entry.id}>
              {entry.sessionRef} · {entry.status} · {entry.createdAt} · approved {entry.summary?.approved || 0}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
