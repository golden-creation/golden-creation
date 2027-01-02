import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { downloadInventoryReconciliationExport, getAdminLookup, getInventoryReconciliation } from "../lib/adminApi";
import {
  displayBusyStock,
  displayConfiguredValue,
  displayPhysicalCount,
  displayPhysicalEvidence,
  reconciliationRowTone,
  reconciliationTone,
} from "../lib/inventoryReconciliationUi";

const reconciliationFilters = [
  { value: "", label: "All reconciliation" },
  { value: "green", label: "GREEN" },
  { value: "orange", label: "ORANGE" },
  { value: "red", label: "RED" },
];

const stockFilters = [
  { value: "", label: "All stock" },
  { value: "in_stock", label: "In stock" },
  { value: "out_of_stock", label: "Out of stock" },
  { value: "low_stock", label: "Low website stock" },
  { value: "missing_counts", label: "Missing counts" },
  { value: "unverified", label: "Unverified" },
  { value: "missing_busy", label: "Missing BUSY" },
  { value: "unmapped", label: "Unmapped SKU" },
  { value: "ambiguous", label: "Ambiguous SKU" },
  { value: "variant_pending", label: "Variant pending" },
];

function Metric({ label, value = 0, tone = "" }) {
  return (
    <div className="rounded bg-white p-4 shadow">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold ${tone}`}>{value || 0}</p>
    </div>
  );
}

function ProductImage({ src, name }) {
  if (!src) {
    return <div className="flex h-10 w-10 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-400">No image</div>;
  }
  return <img src={src} alt={name || "Product"} className="h-10 w-10 rounded object-cover" />;
}

export default function InventoryReconciliationDashboard() {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [stockStatus, setStockStatus] = useState("");
  const [reconciliationStatus, setReconciliationStatus] = useState("");
  const [month, setMonth] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ summary: {}, items: [], pagination: {} });
  const [lookups, setLookups] = useState({ categories: [], brands: [] });
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    Promise.all([
      getAdminLookup("categories", { limit: 200 }),
      getAdminLookup("brands", { limit: 2000 }),
    ])
      .then(([categories, brands]) => {
        setLookups({
          categories: categories.results || [],
          brands: brands.results || [],
        });
      })
      .catch(() => setLookups({ categories: [], brands: [] }));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 350);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, categoryId, brandId, stockStatus, reconciliationStatus, month]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getInventoryReconciliation({
      q: debouncedQuery,
      categoryId,
      brandId,
      stockStatus,
      reconciliationStatus,
      month,
      page,
      limit: 50,
    })
      .then((response) => {
        if (cancelled) return;
        setData(response);
        setMessage("");
      })
      .catch((error) => {
        if (!cancelled) setMessage(error.message || "Unable to load inventory reconciliation");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, categoryId, brandId, stockStatus, reconciliationStatus, month, page]);

  const items = data.items || [];
  const pageCount = Math.max(1, Math.ceil(Number(data.pagination?.total || 0) / Number(data.pagination?.limit || 50)));

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Inventory Overview</h1>
          <p className="text-sm text-gray-500">
            Read-only reconciliation. BUSY book stock comes from a confirmed snapshot when one exists, otherwise it stays Not Imported. Website sellable stock is not used as BUSY stock. Missing shop counts stay Not Counted. Synthetic fixture snapshots are development data, not genuine BUSY exports.
          </p>
        </div>
        <button
          type="button"
          onClick={() => downloadInventoryReconciliationExport({
            q: query,
            categoryId,
            brandId,
            stockStatus,
            reconciliationStatus,
            month,
          }).catch((error) => setMessage(error.message || "Unable to export inventory reconciliation"))}
          className="rounded bg-black px-4 py-2 text-sm text-white"
        >
          Export reconciliation XLSX
        </button>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {[
          ["shop", "Shop count"],
          ["warehouse", "Warehouse count"],
          ["busy-import", "BUSY book stock"],
          ["purchase", "Purchase entry"],
          ["sales", "Sales entry"],
          ["transfer", "Transfer"],
          ["adjustment", "Adjustment"],
          ["reports", "Reports"],
        ].map(([view, label]) => (
          <Link key={view} to={`/inventory?view=${view}`} className="rounded border px-3 py-2 text-sm">
            {label}
          </Link>
        ))}
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Total inventory items" value={data.summary?.totalInventoryItems} />
        <Metric label="Matched inventory" value={data.summary?.matchedInventory} />
        <Metric label="Inventory differences" value={data.summary?.inventoryDifferences} tone="text-orange-700" />
        <Metric label="Missing or unverified counts" value={data.summary?.missingOrUnverifiedCounts} tone="text-red-700" />
        <Metric label="Missing BUSY stock" value={data.summary?.missingBusyStock} tone="text-red-700" />
        <Metric label="Unmapped or ambiguous SKU" value={data.summary?.unmappedOrAmbiguousSku} tone="text-red-700" />
        <Metric label="Variant-level reconciliation pending" value={data.summary?.variantLevelPending} tone="text-red-700" />
        <Metric label="Low website stock" value={data.summary?.lowWebsiteStock} tone="text-yellow-700" />
        <Metric label="Pending count approvals" value={data.summary?.pendingCountApprovals} tone="text-yellow-700" />
        <Metric label="Pending BUSY snapshot approvals" value={data.summary?.pendingBusySnapshots} tone="text-yellow-700" />
        <Metric label="Pending BTC cases" value={data.summary?.pendingBtcCases} tone="text-yellow-700" />
        <Metric label="Pending transfers" value={data.summary?.pendingTransfers} tone="text-yellow-700" />
        <Metric label="Pending adjustments" value={data.summary?.pendingAdjustments} tone="text-yellow-700" />
      </div>

      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 lg:grid-cols-5">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, SKU, barcode, brand, or category"
            className="rounded border px-3 py-2 text-sm"
          />
          <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All categories</option>
            {lookups.categories.map((category) => (
              <option key={category.id} value={category.id}>{category.label}</option>
            ))}
          </select>
          <select value={brandId} onChange={(event) => setBrandId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All brands</option>
            {lookups.brands.map((brand) => (
              <option key={brand.id} value={brand.id}>{brand.label}</option>
            ))}
          </select>
          <select value={reconciliationStatus} onChange={(event) => setReconciliationStatus(event.target.value)} className="rounded border px-3 py-2 text-sm">
            {reconciliationFilters.map((filter) => (
              <option key={filter.value || "all"} value={filter.value}>{filter.label}</option>
            ))}
          </select>
          <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="rounded border px-3 py-2 text-sm" />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {stockFilters.map((filter) => (
            <button
              key={filter.value || "all-stock"}
              type="button"
              onClick={() => setStockStatus(filter.value)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
                stockStatus === filter.value ? "border-[#A68B5B] bg-[#A68B5B] text-white" : "border-gray-200 bg-white text-gray-700"
              }`}
            >
              {filter.label}
            </button>
          ))}
        </div>
      </section>

      {message && <p className="mt-4 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}
      {data.locationReviewRequired && (
        <p className="mt-4 rounded border border-orange-200 bg-orange-50 p-3 text-sm text-orange-800">
          MAIN_STORE is mapped to the shop bucket. BUSY Main Store is combined shop and warehouse. This mapping is review-required and was not remapped.
        </p>
      )}
      {data.schemaKind === "historical_production" && !data.currentBusyStockReadable && (
        <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          Current BUSY book stock is unverified. Historical quantities are shown with cutoff and coverage status only. Missing physical counts stay Not Counted.
          {data.uomReview ? ` Unit mapping review: ${data.uomReview.mapped} configured, ${data.uomReview.blocked} blocked.` : ""}
        </p>
      )}
      {data.currentBusyStockReadable && (
        <p className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Current verified BUSY snapshot {data.verifiedSnapshotDate || ""} is in use. Historical snapshots stay preserved and are not treated as current stock. Shop stock is never derived from BUSY minus Warehouse.
        </p>
      )}
      {(data.integrityExceptions || []).length > 0 && (
        <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          Integrity exception: {(data.integrityExceptions || []).map((row) => `snapshot ${row.snapshotId} posted with zero lines`).join("; ")}. Records were not repaired automatically.
        </p>
      )}
      {(data.sameCutoffConflicts || []).length > 0 && (
        <p className="mt-4 rounded border border-orange-200 bg-orange-50 p-3 text-sm text-orange-800">
          Same-cutoff conflicting BUSY records need review and were not summed.
        </p>
      )}

      <section className="mt-4 hidden overflow-x-auto rounded bg-white shadow lg:block">
        <table className="w-full min-w-[1480px] text-sm">
          <thead className="border-b bg-gray-50 text-left text-gray-500">
            <tr>
              <th className="p-3">Image</th>
              <th>Item code</th>
              <th>Product</th>
              <th>Barcode</th>
              <th>Brand</th>
              <th>Category</th>
              <th>Variant</th>
              <th>UOM</th>
              <th>BUSY Book Stock</th>
              <th>Shop</th>
              <th>Warehouse</th>
              <th>Total Physical</th>
              <th>BTC Difference</th>
              <th>Website Sellable</th>
              <th>Count verification</th>
              <th>Reconciliation</th>
              <th>Last counted</th>
              <th>Last imported</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className={`border-b align-middle ${reconciliationRowTone(item.reconciliationStatus)}`}>
                <td className="p-3"><ProductImage src={item.image} name={item.productName} /></td>
                <td className="font-mono text-xs">{item.itemCode || "Unmapped SKU"}</td>
                <td>{item.productName}</td>
                <td>{item.barcode || "—"}</td>
                <td>{item.brand || "—"}</td>
                <td>{item.category || "—"}</td>
                <td>{item.variant || "—"}</td>
                <td>{item.inventoryUom || "Not Configured"}</td>
                <td>
                  {displayBusyStock(item.busyBookStock)}
                  {item.historicalBusyQuantity != null && (
                    <div className="text-xs text-gray-500">
                      Historical {item.historicalBusyQuantity} · {item.historicalBusyStatus || "unverified"} · {String(item.historicalBusyCutoff || "").slice(0, 19) || "cutoff unverified"} · {item.historicalBusyCoverage || "coverage unverified"}
                      {item.historicalBusyConflict ? " · same-cutoff conflict" : ""}
                    </div>
                  )}
                </td>
                <td>{displayPhysicalEvidence(item.shopStock, item.shopVerified, item.shopStockLabel || "Not Counted")}</td>
                <td>{displayPhysicalEvidence(item.warehouseStock, item.warehouseVerified, item.warehouseStockLabel || "Not Counted")}</td>
                <td>{displayPhysicalCount(item.totalPhysicalStock, item.totalPhysicalStockLabel)}</td>
                <td>{displayConfiguredValue(item.btcDifference, item.btcDifferenceLabel || "Not Imported")}</td>
                <td>{displayPhysicalCount(item.websiteSellableStock, "Not Recorded")}</td>
                <td>{item.countVerification}</td>
                <td>
                  <span className={`rounded-full border px-2 py-1 text-xs font-medium ${reconciliationTone(item.reconciliationStatus)}`}>
                    {String(item.reconciliationStatus || "red").toUpperCase()}
                  </span>
                </td>
                <td>{displayConfiguredValue(item.lastCountedDate, item.lastCountedDateLabel || "Not Recorded")}</td>
                <td>{item.lastImportedDateLabel || "Not Imported"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && !items.length && <p className="p-8 text-center text-sm text-gray-500">No inventory items found.</p>}
        {loading && <p className="p-8 text-center text-sm text-gray-500">Loading reconciliation...</p>}
      </section>

      <section className="mt-4 grid gap-3 lg:hidden">
        {items.map((item) => (
          <article key={item.id} className={`rounded border p-4 shadow ${reconciliationRowTone(item.reconciliationStatus)}`}>
            <div className="flex items-start gap-3">
              <ProductImage src={item.image} name={item.productName} />
              <div>
                <p className="font-medium">{item.productName}</p>
                <p className="font-mono text-xs text-gray-600">{item.itemCode || "Unmapped SKU"}</p>
                <p className="text-xs text-gray-500">{item.brand || "No brand"} · {item.variant || "—"}</p>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div><dt className="text-gray-500">UOM</dt><dd>{item.inventoryUom || "Not Configured"}</dd></div>
              <div><dt className="text-gray-500">BUSY Book Stock</dt><dd>{displayBusyStock(item.busyBookStock)}</dd></div>
              <div><dt className="text-gray-500">Shop</dt><dd>{displayPhysicalEvidence(item.shopStock, item.shopVerified, item.shopStockLabel || "Not Counted")}</dd></div>
              <div><dt className="text-gray-500">Warehouse</dt><dd>{displayPhysicalEvidence(item.warehouseStock, item.warehouseVerified, item.warehouseStockLabel || "Not Counted")}</dd></div>
              <div><dt className="text-gray-500">Total Physical</dt><dd>{displayPhysicalCount(item.totalPhysicalStock, item.totalPhysicalStockLabel)}</dd></div>
              <div><dt className="text-gray-500">BTC Difference</dt><dd>{item.btcDifferenceLabel || "Not Imported"}</dd></div>
              <div><dt className="text-gray-500">Website Sellable</dt><dd>{displayPhysicalCount(item.websiteSellableStock, "Not Recorded")}</dd></div>
              <div><dt className="text-gray-500">Count verification</dt><dd>{item.countVerification}</dd></div>
              <div><dt className="text-gray-500">Last counted</dt><dd>{item.lastCountedDateLabel || "Not Recorded"}</dd></div>
              <div><dt className="text-gray-500">Last imported</dt><dd>{item.lastImportedDateLabel || "Not Imported"}</dd></div>
            </dl>
            <p className="mt-3 text-xs font-semibold uppercase">{item.reconciliationStatus}</p>
            <p className="text-xs text-gray-600">Website vs physical: {item.websitePhysicalLabel}</p>
          </article>
        ))}
        {!loading && !items.length && <p className="rounded bg-white p-8 text-center text-sm text-gray-500">No inventory items found.</p>}
        {loading && <p className="rounded bg-white p-8 text-center text-sm text-gray-500">Loading reconciliation...</p>}
      </section>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>Showing page {data.pagination?.page || page} of {pageCount}</span>
        <div className="flex gap-2">
          <button disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded border bg-white px-3 py-1.5 disabled:opacity-40">Previous</button>
          <button disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))} className="rounded border bg-white px-3 py-1.5 disabled:opacity-40">Next</button>
        </div>
      </div>
    </div>
  );
}
