import React, { useEffect, useState } from "react";
import {
  approveAdminReturn,
  getAdminReturns,
  getDelhiveryStatus,
  listReturnOperations,
  recordReturnCodPayout,
  recordReturnReceipt,
  reconcileReturnRefund,
  refundReturnInspection,
  restoreReturnStock,
  saveReturnInspection,
  updateAdminReturn,
} from "../lib/adminApi";

const returnStatuses = ["Requested", "Approved", "Return Scheduled", "Picked Up", "Received", "Refund Done", "Rejected", "Cancelled"];
const replacementStatuses = ["Requested", "Approved", "Pickup Scheduled", "Picked Up", "Received", "Replacement Dispatched", "Replacement In Transit", "Replacement Delivered", "Rejected", "Cancelled"];
const receiptReady = ["Approved", "Return Scheduled", "Pickup Scheduled", "Picked Up"];

function emptyInspection(items = []) {
  return Object.fromEntries(items.map((item) => [item.id, {
    expectedQuantity: Number(item.quantity) || 0,
    receivedQuantity: Number(item.quantity) || 0,
    sellableQuantity: Number(item.quantity) || 0,
    damagedQuantity: 0,
    missingQuantity: 0,
  }]));
}

export default function ReturnsManagement() {
  const [requests, setRequests] = useState([]);
  const [remarks, setRemarks] = useState({});
  const [message, setMessage] = useState("");
  const [gates, setGates] = useState(null);
  const [operations, setOperations] = useState({ schemaReady: false, inspections: [], refunds: [], restorations: [] });
  const [inspectionDrafts, setInspectionDrafts] = useState({});
  const load = async () => {
    try {
      const data = await getAdminReturns();
      setRequests(data.requests || []);
    } catch (error) { setMessage(error.message); }
  };
  const loadOperations = async () => {
    try {
      setOperations(await listReturnOperations());
    } catch {
      setOperations({ schemaReady: false, inspections: [], refunds: [], restorations: [] });
    }
  };
  useEffect(() => {
    load();
    getDelhiveryStatus().then(setGates).catch(() => setGates(null));
    loadOperations();
  }, []);
  const protectedRequest = (item) => String(item.id) === "8" || String(item.order_number) === "106" || String(item.order_number) === "108";
  const inspectionFor = (item) => (operations.inspections || []).find((row) => Number(row.return_request_id) === Number(item.id));
  const update = async (item, status) => {
    try {
      await updateAdminReturn(item.id, { status, internalRemarks: remarks[item.id] ?? item.internal_remarks });
      setMessage("Request updated.");
      await load();
    } catch (error) { setMessage(error.message); }
  };
  const run = async (work, success) => {
    try {
      const result = await work();
      setMessage(result?.message || success);
      await load();
      await loadOperations();
    } catch (error) { setMessage(error.message); }
  };
  const refundOn = gates?.refundExecutionEnabled === true;
  const stockOn = gates?.stockExecutionEnabled === true;
  return (
    <main className="min-h-screen bg-[#F8F6F2] p-4 md:p-6">
      <h1 className="text-2xl font-semibold">Returns & Replacements</h1>
      <p className="text-sm text-gray-500">Approval, physical receipt, and item-wise inspection stay separate from refunds and stock restoration. Orders 106 and 108 and return request 8 stay protected.</p>
      <p className="mt-2 text-sm">Refund runtime {refundOn ? "ON" : "OFF"} (source {gates?.refundSourceGateEnabled ? "ON" : "OFF"}, kill-switch {gates?.refundGateClosed ? "CLOSED" : "clear"}). Stock restoration runtime {stockOn ? "ON" : "OFF"} (source {gates?.stockSourceGateEnabled ? "ON" : "OFF"}, kill-switch {gates?.stockGateClosed ? "CLOSED" : "clear"}). Operation storage {operations?.schemaReady ? "ready" : "not installed"}.</p>
      {message && <p className="mt-4 rounded bg-amber-50 p-3 text-sm">{message}</p>}
      <section className="mt-5 overflow-x-auto rounded bg-white p-4 shadow">
        <table className="w-full min-w-[1100px] text-sm">
          <thead>
            <tr className="border-b text-left text-gray-500">
              <th className="p-2">Order</th>
              <th>Customer</th>
              <th>Type</th>
              <th>Reason</th>
              <th>Internal remarks</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((item) => (
              <tr key={item.id} className="border-b">
                <td className="p-2">{item.order_number}</td>
                <td>{item.customer_name}<br /><span className="text-xs text-gray-500">{item.customer_email || item.customer_phone}</span></td>
                <td>{item.request_type}</td>
                <td>{item.reason}</td>
                <td><input value={remarks[item.id] ?? item.internal_remarks ?? ""} onChange={(event) => setRemarks({ ...remarks, [item.id]: event.target.value })} className="w-56 rounded border px-2 py-1" /></td>
                <td>
                  <select value={item.status} onChange={(event) => update(item, event.target.value)} className="rounded border px-2 py-1" disabled={protectedRequest(item)}>
                    {(item.request_type === "Replacement" ? replacementStatuses : returnStatuses).map((status) => <option key={status}>{status}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="mt-4 space-y-4">
        {requests.map((item) => {
          const inspection = inspectionFor(item);
          const draft = inspectionDrafts[item.id] || emptyInspection(item.items || []);
          const locked = protectedRequest(item);
          return (
            <article key={`ops-${item.id}`} className="rounded bg-white p-4 text-sm shadow">
              <p className="font-medium">Request {item.id} · order {item.order_number} · {item.request_type} · {item.status}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button className="rounded border px-3 py-1" type="button" disabled={locked || item.status !== "Requested"} onClick={() => run(() => approveAdminReturn(item.id, { reason: remarks[item.id] || "Authorized approval" }), "Return approved.")}>Approve</button>
                <button className="rounded border px-3 py-1" type="button" disabled={locked || !receiptReady.includes(item.status)} onClick={() => run(() => recordReturnReceipt(item.id, { confirm: true, physicalReceived: true, restoreLocation: item.fulfillment_stock_source || "shop" }), "Physical receipt recorded.")}>Record physical receipt</button>
                <button className="rounded border px-3 py-1" type="button" disabled={locked || !inspection?.id || inspection.inspection_status !== "received"} onClick={() => run(() => saveReturnInspection(inspection.id, {
                  confirm: true,
                  items: (item.items || []).map((orderItem) => ({
                    orderItemId: orderItem.id,
                    productId: orderItem.product_id,
                    variantId: orderItem.variant_id,
                    ...draft[orderItem.id],
                  })),
                }), "Inspection saved.")}>Save item-wise inspection</button>
                <button className="rounded border px-3 py-1" type="button" disabled={locked || !stockOn || !inspection?.id} onClick={() => run(() => restoreReturnStock(inspection.id, { confirm: true, restoreLocation: inspection.restore_location || item.fulfillment_stock_source }), "Stock restored.")}>Restore sellable stock</button>
                <button className="rounded border px-3 py-1" type="button" disabled={locked || !refundOn || !inspection?.id} onClick={() => run(() => refundReturnInspection(inspection.id, { confirm: true }), "Refund started.")}>Start refund</button>
              </div>
              {(item.items || []).length > 0 && inspection?.inspection_status === "received" ? (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[720px] text-xs">
                    <thead><tr className="text-left text-gray-500"><th>Item</th><th>Expected</th><th>Received</th><th>Sellable</th><th>Damaged</th><th>Missing</th></tr></thead>
                    <tbody>
                      {(item.items || []).map((orderItem) => (
                        <tr key={orderItem.id}>
                          <td className="py-1">{orderItem.product_name}</td>
                          {["expectedQuantity", "receivedQuantity", "sellableQuantity", "damagedQuantity", "missingQuantity"].map((field) => (
                            <td key={field}>
                              <input
                                className="w-16 rounded border px-1 py-0.5"
                                type="number"
                                min="0"
                                value={draft[orderItem.id]?.[field] ?? 0}
                                onChange={(event) => setInspectionDrafts({
                                  ...inspectionDrafts,
                                  [item.id]: {
                                    ...draft,
                                    [orderItem.id]: { ...draft[orderItem.id], [field]: Number(event.target.value) },
                                  },
                                })}
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </article>
          );
        })}
      </section>
      <section className="mt-4 rounded bg-white p-4 text-sm shadow">
        <p className="font-medium">Refund and restoration audit</p>
        <p className="text-gray-500">RTO status does not restore stock. Received requires a verified physical receipt. Refund Done requires a succeeded refund operation.</p>
        {(operations.refunds || []).length === 0 ? <p className="mt-2 text-gray-500">No refund operations recorded.</p> : operations.refunds.map((row) => <p key={row.id}>Refund {row.id} order {row.order_number} · {row.payment_method} · {row.refund_kind} · {row.operation_status} · Razorpay {row.razorpay_amount} · COD {row.cod_amount} {row.operation_status === "reconciliation_required" && Number(row.razorpay_amount) > 0 ? <button className="ml-2 rounded border px-2 py-0.5" type="button" disabled={!refundOn} onClick={() => run(() => reconcileReturnRefund(row.id), "Refund reconciled.")}>Reconcile refund</button> : null} {row.operation_status === "reconciliation_required" && Number(row.cod_amount) > 0 && !row.cod_payout_reference ? <button className="ml-2 rounded border px-2 py-0.5" type="button" disabled={!refundOn} onClick={() => { const payoutReference = window.prompt("Enter COD payout reference"); if (payoutReference) run(() => recordReturnCodPayout(row.id, { payoutReference }), "COD payout evidence recorded."); }}>Record COD payout</button> : null}</p>)}
        {(operations.restorations || []).length === 0 ? <p className="text-gray-500">No stock restorations recorded.</p> : operations.restorations.map((row) => <p key={row.id}>Restore {row.id} inspection {row.inspection_id} · {row.restore_location} · qty {row.sellable_quantity} · {row.operation_status}</p>)}
      </section>
    </main>
  );
}
