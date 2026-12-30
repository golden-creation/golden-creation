import React, { useEffect, useState } from "react";
import { getAdminReturns, getDelhiveryStatus, listReturnOperations, updateAdminReturn } from "../lib/adminApi";

const returnStatuses = ["Requested", "Approved", "Return Scheduled", "Picked Up", "Received", "Refund Done", "Rejected", "Cancelled"];
const replacementStatuses = ["Requested", "Approved", "Pickup Scheduled", "Picked Up", "Received", "Replacement Dispatched", "Replacement In Transit", "Replacement Delivered", "Rejected", "Cancelled"];

export default function ReturnsManagement() {
  const [requests, setRequests] = useState([]); const [remarks, setRemarks] = useState({}); const [message, setMessage] = useState("");
  const [gates, setGates] = useState(null);
  const [operations, setOperations] = useState({ schemaReady: false, refunds: [], restorations: [] });
  const load = async () => {
    try {
      const data = await getAdminReturns();
      setRequests(data.requests || []);
    } catch (error) { setMessage(error.message); }
  };
  useEffect(() => {
    load();
    getDelhiveryStatus().then(setGates).catch(() => setGates(null));
    listReturnOperations().then(setOperations).catch(() => setOperations({ schemaReady: false, refunds: [], restorations: [] }));
  }, []);
  const update = async (item, status) => {
    try {
      await updateAdminReturn(item.id, { status, internalRemarks: remarks[item.id] ?? item.internal_remarks });
      setMessage("Request updated.");
      await load();
    } catch (error) { setMessage(error.message); }
  };
  const refundOn = gates?.refundExecutionEnabled === true;
  const stockOn = gates?.stockExecutionEnabled === true;
  return <main className="min-h-screen bg-[#F8F6F2] p-4 md:p-6"><h1 className="text-2xl font-semibold">Returns & Replacements</h1><p className="text-sm text-gray-500">Approval, physical receipt, and item-wise inspection stay separate from refunds and stock restoration. Orders 106 and 108 and return request 8 stay protected.</p><p className="mt-2 text-sm">Refund runtime {refundOn ? "ON" : "OFF"} (source {gates?.refundSourceGateEnabled ? "ON" : "OFF"}, kill-switch {gates?.refundGateClosed ? "CLOSED" : "clear"}). Stock restoration runtime {stockOn ? "ON" : "OFF"} (source {gates?.stockSourceGateEnabled ? "ON" : "OFF"}, kill-switch {gates?.stockGateClosed ? "CLOSED" : "clear"}). Operation storage {operations?.schemaReady ? "ready" : "not installed"}.</p>{message && <p className="mt-4 rounded bg-amber-50 p-3 text-sm">{message}</p>}<section className="mt-5 overflow-x-auto rounded bg-white p-4 shadow"><table className="w-full min-w-[1100px] text-sm"><thead><tr className="border-b text-left text-gray-500"><th className="p-2">Order</th><th>Customer</th><th>Type</th><th>Reason</th><th>Internal remarks</th><th>Status</th></tr></thead><tbody>{requests.map((item) => <tr key={item.id} className="border-b"><td className="p-2">{item.order_number}</td><td>{item.customer_name}<br /><span className="text-xs text-gray-500">{item.customer_email || item.customer_phone}</span></td><td>{item.request_type}</td><td>{item.reason}</td><td><input value={remarks[item.id] ?? item.internal_remarks ?? ""} onChange={(event) => setRemarks({ ...remarks, [item.id]: event.target.value })} className="w-56 rounded border px-2 py-1" /></td><td><select value={item.status} onChange={(event) => update(item, event.target.value)} className="rounded border px-2 py-1" disabled={String(item.id) === "8" || String(item.order_number) === "106" || String(item.order_number) === "108"}>{(item.request_type === "Replacement" ? replacementStatuses : returnStatuses).map((status) => <option key={status}>{status}</option>)}</select></td></tr>)}</tbody></table></section><section className="mt-4 rounded bg-white p-4 text-sm shadow"><p className="font-medium">Refund and restoration audit</p><p className="text-gray-500">RTO status does not restore stock. Received requires a verified physical receipt. Refund Done requires a succeeded refund operation.</p>{(operations.refunds || []).length === 0 ? <p className="mt-2 text-gray-500">No refund operations recorded.</p> : operations.refunds.map((row) => <p key={row.id}>Refund {row.id} order {row.order_number} · {row.payment_method} · {row.refund_kind} · {row.operation_status} · Razorpay {row.razorpay_amount} · COD {row.cod_amount}</p>)}{(operations.restorations || []).length === 0 ? <p className="text-gray-500">No stock restorations recorded.</p> : operations.restorations.map((row) => <p key={row.id}>Restore {row.id} inspection {row.inspection_id} · {row.restore_location} · qty {row.sellable_quantity} · {row.operation_status}</p>)}</section></main>;
}
