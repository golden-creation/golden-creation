import React, { useEffect, useState } from "react";
import { confirmProductUnitConfigsBulk, getMissingProductUnitConfigs } from "../lib/adminApi";
import { bulkUnitConfigItems, requireReason } from "../lib/inventoryDashboardUi";

export default function BulkUnitConfigPanel({ onSaved }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [selection, setSelection] = useState({});
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async (nextPage = page) => {
    try {
      setError("");
      setData(await getMissingProductUnitConfigs({ q: query, status, page: nextPage, limit: 50 }));
    } catch (loadError) {
      setError(loadError.message || "Unable to load products missing a stock unit");
    }
  };

  useEffect(() => {
    load(page);
    // Reload when the page or status filter changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, status]);

  const items = bulkUnitConfigItems(selection);
  const pageCount = Math.max(1, Math.ceil(Number(data?.total || 0) / Number(data?.limit || 50)));

  const save = async () => {
    setMessage("");
    setError("");
    if (!items.length) return setError("Choose the verified stock unit for at least one product.");
    if (items.length > 100) return setError("Confirm at most 100 products at a time.");
    const checked = requireReason(reason);
    if (!checked.ok) return setError("Enter a reason for confirming these stock units.");
    if (!confirmed) return setError("Tick the confirmation box after checking each selected unit.");
    try {
      setSaving(true);
      const response = await confirmProductUnitConfigsBulk({ items, reason: checked.value, confirmed: true });
      setSelection({});
      setConfirmed(false);
      setReason("");
      setMessage(response.message || "Stock units confirmed");
      await load(page);
      onSaved?.();
    } catch (saveError) {
      setError(`${saveError.message || "Unable to confirm stock units"}. No units from this batch were saved.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mt-4 rounded bg-white p-4 shadow" aria-label="Configure stock units">
      <h2 className="font-semibold">Configure missing stock units</h2>
      <p className="mt-1 text-sm text-gray-600">
        {data ? `${data.missingTotal} products have no verified stock unit.` : "Loading products."} Choose the actual unit for each product. Nothing is selected automatically, and stock quantities are not changed.
      </p>
      {data && !data.historical && <p className="mt-2 text-sm text-amber-800">Stock unit configuration is not available for this inventory schema.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); load(1); } }}
          placeholder="Search SKU or product name"
          className="min-w-[220px] flex-1 rounded border px-3 py-2 text-sm"
        />
        <select aria-label="Product status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }} className="rounded border px-3 py-2 text-sm">
          <option value="">All statuses</option>
          <option value="Active">Active</option>
          <option value="Inactive">Inactive</option>
        </select>
        <button type="button" onClick={() => { setPage(1); load(1); }} className="rounded border px-3 py-2 text-sm">Search</button>
      </div>
      <div className="mt-3 max-h-96 overflow-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead><tr className="border-b text-left text-gray-500"><th className="p-2">SKU</th><th>Product</th><th>Status</th><th>Verified stock unit</th></tr></thead>
          <tbody>
            {(data?.products || []).map((product) => (
              <tr key={product.id} className="border-b">
                <td className="p-2 font-mono text-xs">{product.sku || "—"}</td>
                <td className="p-2">{product.name}</td>
                <td className="p-2">{product.status}</td>
                <td className="p-2">
                  <select
                    aria-label={`Stock unit for ${product.sku || product.name}`}
                    value={selection[product.id] || ""}
                    onChange={(event) => setSelection((current) => ({ ...current, [product.id]: event.target.value }))}
                    className="rounded border px-2 py-1"
                  >
                    <option value="">Not selected</option>
                    {(data.units || []).map((unit) => <option key={unit.id} value={unit.id}>{unit.label} ({unit.code})</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.products?.length && <p className="p-4 text-center text-sm text-gray-500">No products are missing a stock unit for this filter.</p>}
      </div>
      <div className="mt-2 flex items-center justify-between text-sm">
        <span>Page {page} of {pageCount}</span>
        <div className="flex gap-2">
          <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} className="rounded border px-3 py-1 disabled:opacity-40">Previous</button>
          <button type="button" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)} className="rounded border px-3 py-1 disabled:opacity-40">Next</button>
        </div>
      </div>
      <div className="mt-4 grid gap-2 text-sm">
        <label>Confirmation reason
          <input value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded border px-3 py-2" />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          <span>I verified that each selected product is counted in the unit I chose, with a 1:1 base conversion.</span>
        </label>
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-red-700">{error}</p>}
        {message && <p role="status" className="rounded border border-green-200 bg-green-50 p-2 text-green-800">{message}</p>}
        <div>
          <button type="button" disabled={saving} onClick={save} className="rounded bg-black px-4 py-2 text-white disabled:opacity-60">
            {saving ? "Saving..." : `Confirm ${items.length} stock unit${items.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </section>
  );
}
