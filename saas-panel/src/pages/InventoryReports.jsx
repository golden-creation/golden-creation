import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { downloadInventoryReport, getInventoryReports } from "../lib/adminApi";

export default function InventoryReports() {
  const [reports, setReports] = useState([]);
  const [report, setReport] = useState("complete_reconciliation");
  const [sku, setSku] = useState("");
  const [status, setStatus] = useState("");
  const [location, setLocation] = useState("");
  const [brand, setBrand] = useState("");
  const [category, setCategory] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [rows, setRows] = useState([]);
  const [message, setMessage] = useState("");
  const filters = { report, sku, status, location, brand, category, dateFrom, dateTo };

  const loadList = async () => {
    const payload = await getInventoryReports();
    setReports(payload.reports || []);
  };

  const loadReport = async () => {
    const payload = await getInventoryReports(filters);
    setRows(payload.rows || []);
  };

  useEffect(() => {
    loadList().catch((error) => setMessage(error.message));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Inventory Reports</h1>
      <p className="mt-2 text-sm text-gray-600">Authorized inventory reports. Purchase costs are omitted unless the signed-in user has cost permission. Isolated previews are labelled as such and are not business inventory. Historical, stale, missing, blocked, and verified quantities stay distinct. Unknown quantities are not shown as verified zero.</p>
      <p className="mt-2 text-sm">
        <Link to="/inventory?view=history" className="underline">Open transaction history</Link>
        {" · "}
        Reports support search, filters, and Excel export. Stock quantities are not edited here.
      </p>
      <div className="mt-4 grid gap-3 md:grid-cols-4">
        <select value={report} onChange={(event) => setReport(event.target.value)} className="rounded border px-3 py-2 text-sm">
          {reports.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
        <input value={sku} onChange={(event) => setSku(event.target.value)} placeholder="SKU" className="rounded border px-3 py-2 text-sm" />
        <input value={status} onChange={(event) => setStatus(event.target.value)} placeholder="Status" className="rounded border px-3 py-2 text-sm" />
        <input value={location} onChange={(event) => setLocation(event.target.value)} placeholder="Location" className="rounded border px-3 py-2 text-sm" />
        <input value={brand} onChange={(event) => setBrand(event.target.value)} placeholder="Brand" className="rounded border px-3 py-2 text-sm" />
        <input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="Category" className="rounded border px-3 py-2 text-sm" />
        <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="rounded border px-3 py-2 text-sm" />
        <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="rounded border px-3 py-2 text-sm" />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => loadReport().catch((error) => setMessage(error.message))} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Run report</button>
        <button type="button" onClick={() => downloadInventoryReport(filters).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Export Excel</button>
      </div>
      {message && <p className="mt-3 text-sm text-red-700">{message}</p>}
      <div className="mt-5 overflow-x-auto rounded bg-white shadow">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="border-b">
              {rows[0] && Object.keys(rows[0]).map((key) => <th key={key} className="px-3 py-2">{key}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 100).map((row, index) => (
              <tr key={`${row.item_code || row.case_ref || row.batch_ref || index}-${index}`} className="border-b">
                {Object.values(row).map((value, cell) => <td key={cell} className="px-3 py-2">{value === null || value === undefined ? "—" : String(value)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="p-4 text-sm text-gray-500">Run a report to view authorized rows.</p>}
      </div>
    </div>
  );
}
