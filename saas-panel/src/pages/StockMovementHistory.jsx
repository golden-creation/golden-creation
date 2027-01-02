import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { downloadMovementHistory, getInventoryGates, getMovementHistory } from "../lib/adminApi";
import { formatQuantity } from "../lib/formatQuantity";
import { stockWriteStatus, transferStatus } from "../lib/inventoryGateStatus";

export default function StockMovementHistory() {
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState([]);
  const [kind, setKind] = useState("");
  const [applied, setApplied] = useState("");
  const [sku, setSku] = useState(searchParams.get("sku") || "");
  const [location, setLocation] = useState("");
  const [actor, setActor] = useState("");
  const [reason, setReason] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState("");
  const [gates, setGates] = useState(null);
  const filters = { kind, applied, sku, location, actor, reason, from, to };

  const load = async () => {
    const response = await getMovementHistory(filters);
    setRows(response.movements || []);
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, [kind, applied]);

  useEffect(() => {
    getInventoryGates()
      .then(setGates)
      .catch(() => setGates({}));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Stock Movement History</h1>
      <p className="mt-2 text-sm text-gray-600">
        Applied movements are separated from proposed, preview-only, staged, and pending records. Historical transfer and movement rows keep stored conversion factors. Internal stock writes: {stockWriteStatus(gates, "ON", "OFF")} · Internal transfers: {transferStatus(gates, "ON", "OFF")}.
      </p>
      <div className="mt-4 grid gap-3 md:grid-cols-4">
        <input value={sku} onChange={(event) => setSku(event.target.value)} placeholder="SKU" className="rounded border px-3 py-2 text-sm" />
        <select value={location} onChange={(event) => setLocation(event.target.value)} className="rounded border px-3 py-2 text-sm">
          <option value="">All locations</option>
          <option value="shop">Shop</option>
          <option value="warehouse">Warehouse</option>
        </select>
        <input value={actor} onChange={(event) => setActor(event.target.value)} placeholder="Actor" className="rounded border px-3 py-2 text-sm" />
        <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason" className="rounded border px-3 py-2 text-sm" />
        <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="rounded border px-3 py-2 text-sm" />
        <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="rounded border px-3 py-2 text-sm" />
        <select value={kind} onChange={(event) => setKind(event.target.value)} className="rounded border px-3 py-2 text-sm">
          <option value="">All kinds</option>
          <option value="physical_count">Physical count</option>
          <option value="btc">BTC</option>
          <option value="purchase_staging">Purchase staging</option>
          <option value="sales_staging">Sales staging</option>
          <option value="stock_transfer">Stock transfer</option>
          <option value="website_order">Website order</option>
          <option value="cancellation_restore">Cancellation restore</option>
          <option value="return_inspection">Return inspection</option>
          <option value="pending_adjustment">Pending adjustment</option>
        </select>
        <select value={applied} onChange={(event) => setApplied(event.target.value)} className="rounded border px-3 py-2 text-sm">
          <option value="">All applications</option>
          <option value="applied">Applied</option>
          <option value="proposed">Proposed or staged</option>
        </select>
        <button type="button" onClick={() => load().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Apply filters</button>
      </div>
      <button type="button" onClick={() => downloadMovementHistory(filters).catch((error) => setMessage(error.message))} className="mt-3 rounded border px-3 py-2 text-sm">
        Export Excel
      </button>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      <div className="mt-5 overflow-x-auto rounded bg-white shadow">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b">
              <th className="px-3 py-2">Source</th>
              <th className="px-3 py-2">SKU</th>
              <th className="px-3 py-2">Location</th>
              <th className="px-3 py-2">Qty</th>
              <th className="px-3 py-2">Previous</th>
              <th className="px-3 py-2">New</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Application</th>
              <th className="px-3 py-2">Actor</th>
              <th className="px-3 py-2">Timestamp</th>
              <th className="px-3 py-2">Reason</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.kind}-${row.sourceRef}-${row.sku}-${row.location}-${row.timestamp}-${row.quantity}`} className="border-b">
                <td className="px-3 py-2">{row.sourceRef}</td>
                <td className="px-3 py-2">{row.sku || "—"}</td>
                <td className="px-3 py-2">{row.location || "—"}</td>
                <td className="px-3 py-2">{row.quantity == null || row.quantity === "" ? "—" : (formatQuantity(row.quantity) || row.quantity)}</td>
                <td className="px-3 py-2">{row.previousBalance == null || row.previousBalance === "" ? "—" : (formatQuantity(row.previousBalance) || row.previousBalance)}</td>
                <td className="px-3 py-2">{row.newBalance == null || row.newBalance === "" ? "—" : (formatQuantity(row.newBalance) || row.newBalance)}</td>
                <td className="px-3 py-2">{row.status}</td>
                <td className="px-3 py-2">{row.application}</td>
                <td className="px-3 py-2">{row.actor || "—"}</td>
                <td className="px-3 py-2">{row.timestamp || "—"}</td>
                <td className="px-3 py-2">{row.notes || row.reason || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="p-4 text-sm text-gray-500">No movement records yet.</p>}
      </div>
    </div>
  );
}
