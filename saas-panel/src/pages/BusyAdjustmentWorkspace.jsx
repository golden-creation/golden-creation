import React, { useEffect, useState } from "react";
import {
  approveBusyAdjustment,
  confirmBusyAdjustmentPosting,
  downloadBusyAdjustmentProposal,
  getBusyAdjustment,
  getBusyAdjustments,
  getInventoryGates,
  prepareBusyAdjustments,
  rejectBusyAdjustment,
  submitBusyAdjustment,
  verifyBusyAdjustmentPosting,
} from "../lib/adminApi";

export default function BusyAdjustmentWorkspace() {
  const [adjustments, setAdjustments] = useState([]);
  const [detail, setDetail] = useState(null);
  const [gates, setGates] = useState({});
  const [evidence, setEvidence] = useState("");
  const [snapshotId, setSnapshotId] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    const [payload, gatePayload] = await Promise.all([getBusyAdjustments(), getInventoryGates()]);
    setAdjustments(payload.adjustments || []);
    setGates(gatePayload);
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  const run = async (work) => {
    try {
      await work();
      setMessage("");
      await load();
    } catch (error) {
      setMessage(error.message);
    }
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">BUSY Adjustment</h1>
      <p className="mt-2 text-sm text-gray-600">
        Approved BTC cases can prepare a BUSY operator proposal. Approval is not proof that BUSY stock changed. Direct BUSY API integration stays disabled. The export is not an official BUSY-importable format.
      </p>
      <p className="mt-2 text-sm text-amber-800">BUSY API: {gates.busyApiEnabled ? "enabled" : "disabled"} · Official import format: unverified · Production posting: disabled</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => run(() => prepareBusyAdjustments())} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Prepare adjustments</button>
        <button type="button" onClick={() => downloadBusyAdjustmentProposal().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Export proposal</button>
      </div>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      <div className="mt-5 grid gap-2">
        {adjustments.map((item) => (
          <button key={item.id} type="button" className="rounded border bg-white px-3 py-2 text-left text-sm" onClick={() => run(async () => setDetail(await getBusyAdjustment(item.id)))}>
            {item.adjustment_ref} · {item.item_code} · {item.quantity} · {item.status}
          </button>
        ))}
        {!adjustments.length && <p className="text-sm text-gray-500">No adjustment proposals yet.</p>}
      </div>
      {detail && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">{detail.adjustment.adjustment_ref}</h2>
          <p className="text-sm">{detail.adjustment.item_code} · {detail.adjustment.proposed_direction} · {detail.adjustment.status}</p>
          <p className="text-sm">BUSY snapshot {detail.adjustment.busy_snapshot_id || "—"} · shop session {detail.adjustment.shop_session_id || "—"} · warehouse session {detail.adjustment.warehouse_session_id || "—"}</p>
          {(detail.lines || []).map((line) => <p key={line.id} className="text-sm">{line.reason_category} · {line.quantity}</p>)}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => run(async () => setDetail(await submitBusyAdjustment(detail.adjustment.id)))} className="rounded border px-3 py-2 text-xs">Submit</button>
            <button type="button" onClick={() => run(async () => setDetail(await approveBusyAdjustment(detail.adjustment.id)))} className="rounded bg-black px-3 py-2 text-xs text-white">Approve</button>
            <button type="button" onClick={() => run(async () => setDetail(await rejectBusyAdjustment(detail.adjustment.id, "Rejected from adjustment workspace")))} className="rounded border px-3 py-2 text-xs">Reject</button>
          </div>
          <input value={evidence} onChange={(event) => setEvidence(event.target.value)} placeholder="Independent posting evidence reference" className="mt-3 w-full rounded border px-3 py-2 text-sm" />
          <button type="button" onClick={() => run(async () => setDetail(await confirmBusyAdjustmentPosting(detail.adjustment.id, { reference: evidence })))} className="mt-2 rounded border px-3 py-2 text-xs">Confirm posting evidence</button>
          <input value={snapshotId} onChange={(event) => setSnapshotId(event.target.value)} placeholder="Subsequent BUSY snapshot id" className="mt-3 w-full rounded border px-3 py-2 text-sm" />
          <button type="button" onClick={() => run(async () => setDetail(await verifyBusyAdjustmentPosting(detail.adjustment.id, { snapshotId: Number(snapshotId) })))} className="mt-2 rounded border px-3 py-2 text-xs">Verify subsequent snapshot</button>
        </section>
      )}
    </div>
  );
}
