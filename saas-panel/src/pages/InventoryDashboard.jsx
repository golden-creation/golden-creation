import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, CircleDashed, CircleHelp, History, MinusCircle, Package, Pencil, PlusCircle, XCircle } from "lucide-react";
import {
  downloadAdminXlsx,
  getAdminLookup,
  getCatalogInventory,
  confirmProductUnitConfig,
  getProductStockDetail,
  getProductUnitSummaries,
  updateProductStock,
} from "../lib/adminApi";
import { getStoredAdmin } from "../lib/api";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";
import BulkUnitConfigPanel from "../components/BulkUnitConfigPanel";
import { downloadSampleWorkbook, readSpreadsheetRows, SPREADSHEET_ACCEPT } from "../lib/spreadsheetImport";
import { formatQuantity, quantityFieldValue } from "../lib/formatQuantity";
import { displayPhysicalEvidence } from "../lib/inventoryReconciliationUi";
import {
  DASHBOARD_FILTERS,
  STOCK_EXCEL_HEADERS,
  STOCK_UOM_OPTIONS,
  adjustmentUomOptions,
  baseAdjustmentUom,
  defaultAdjustmentUom,
  findVerifiedUnit,
  resolveRowUom,
  stockSaveError,
  uomFactor,
  actionLabel,
  combinedPhysical,
  emptyBulkRow,
  filterToneKey,
  locationLabel,
  mapStockAction,
  newRequestId,
  pasteStockRows,
  physicalLabel,
  proposedBalance,
  requireReason,
  STOCK_STATUS_TONES,
  stockStatusKey,
  stockStatusTone,
  validateStockImportRow,
} from "../lib/inventoryDashboardUi";

function ProductImage({ src, name }) {
  if (!src) return <div className="flex h-10 w-10 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-400">No image</div>;
  return <img src={src} alt={name || "Product"} className="h-10 w-10 rounded object-cover" />;
}

const ACTION_TONES = {
  add: "text-green-600 hover:bg-green-50 focus-visible:ring-green-500",
  edit: "text-blue-600 hover:bg-blue-50 focus-visible:ring-blue-500",
  remove: "text-red-600 hover:bg-red-50 focus-visible:ring-red-500",
  history: "text-purple-600 hover:bg-purple-50 focus-visible:ring-purple-500",
  transfer: "text-teal-600 hover:bg-teal-50 focus-visible:ring-teal-500",
};

function IconAction({ label, tone, onClick, to, children }) {
  const className = `group relative inline-flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-md ${ACTION_TONES[tone]} focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1`;
  const tip = (
    <span className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] z-50 hidden -translate-x-1/2 whitespace-nowrap rounded bg-gray-800 px-2 py-1 text-[11px] font-medium text-white shadow group-hover:block group-focus-visible:block">
      {label}
    </span>
  );
  if (to) {
    return (
      <Link to={to} aria-label={label} title={label} className={className}>
        {children}
        {tip}
      </Link>
    );
  }
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={className}>
      {children}
      {tip}
    </button>
  );
}

function currentFor(product, location) {
  return location === "warehouse" ? product.warehouseStock ?? product.warehouse_stock : product.shopStock ?? product.shop_stock;
}

function reorderFor(product, location) {
  if (location === "warehouse") return product.warehouse_reorder_level ?? product.warehouseReorderLevel ?? product.reorderLevel ?? product.reorder_level ?? 0;
  return product.shop_reorder_level ?? product.shopReorderLevel ?? product.reorderLevel ?? product.reorder_level ?? 0;
}

const STOCK_STATUS_ICONS = {
  listed: Package,
  not_recorded: Package,
  unverified: CircleDashed,
  low_stock: AlertTriangle,
  in_stock: CheckCircle2,
  out_of_stock: XCircle,
};

function StockBadge({ value, verified, reorderLevel }) {
  const key = stockStatusKey(value, { verified, reorderLevel });
  const tone = stockStatusTone(value, { verified, reorderLevel });
  const Icon = STOCK_STATUS_ICONS[key] || CircleDashed;
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${tone.cell}`}>
      <Icon size={12} aria-hidden="true" />
      {displayPhysicalEvidence(value, verified, physicalLabel(value))}
    </span>
  );
}

export default function InventoryDashboard() {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [stockStatus, setStockStatus] = useState("");
  const [sort, setSort] = useState("name");
  const [order, setOrder] = useState("asc");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ summary: {}, products: [], pagination: {} });
  const [lookups, setLookups] = useState({ categories: [], brands: [] });
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkRows, setBulkRows] = useState([emptyBulkRow()]);
  const [importPreview, setImportPreview] = useState(null);
  const [saving, setSaving] = useState(false);
  const importLock = useRef(false);
  const [modalError, setModalError] = useState("");
  const [modalNotice, setModalNotice] = useState("");
  const [unitConfigOpen, setUnitConfigOpen] = useState(false);
  const [bulkUnits, setBulkUnits] = useState({});
  const isSuperAdmin = String(getStoredAdmin()?.role || "").trim().toLowerCase() === "super admin";

  const load = async () => {
    setLoading(true);
    try {
      const response = await getCatalogInventory({
        catalog: "website",
        q: debouncedQuery,
        categoryId,
        brandId,
        stockStatus,
        sort,
        order,
        page,
        limit: 50,
      });
      setData(response);
    } catch (error) {
      setMessage(error.message || "Unable to load inventory");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    Promise.all([
      getAdminLookup("categories", { limit: 200 }),
      getAdminLookup("brands", { limit: 2000 }),
    ])
      .then(([categories, brands]) => setLookups({ categories: categories.results || [], brands: brands.results || [] }))
      .catch(() => setLookups({ categories: [], brands: [] }));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, categoryId, brandId, stockStatus, sort, order]);

  useEffect(() => {
    load();
    // Catalog reload follows the current search, filter, sort, and page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery, categoryId, brandId, stockStatus, sort, order, page]);

  const products = data.products || [];
  const pageCount = Math.max(1, Math.ceil(Number(data.pagination?.total || 0) / Number(data.pagination?.limit || 50)));

  const openAction = async (product, action, location = "shop") => {
    try {
      const detail = await getProductStockDetail(product.id);
      const nextProduct = { ...product, ...(detail.product || {}) };
      const current = currentFor(nextProduct, location);
      const inventoryUom = detail.inventoryUom || null;
      setModalError("");
      setModalNotice("");
      setModal({
        product: nextProduct,
        auditLogs: detail.auditLogs || [],
        inventoryUom,
        action,
        location,
        quantity: action === "edit" ? (current ?? "") : "",
        reason: "",
        uom: (action === "edit" ? baseAdjustmentUom(inventoryUom) : defaultAdjustmentUom(inventoryUom)) || "",
        expectedStockOnHand: current,
        requestId: newRequestId(),
        historyOnly: action === "history",
        unitId: "",
        unitConfirmed: false,
        unitReason: "",
      });
    } catch (error) {
      setMessage(error.message || "Unable to load stock detail");
    }
  };

  const saveModal = async () => {
    if (!modal || modal.historyOnly) return;
    setModalError("");
    setModalNotice("");
    if (modal.inventoryUom?.blocked) {
      setModalError("Verified UOM conversion is missing. Confirm the product stock unit before adjusting stock.");
      return;
    }
    if (String(modal.quantity ?? "").trim() === "") {
      setModalError("Enter a valid quantity");
      return;
    }
    const reason = requireReason(modal.reason);
    if (!reason.ok) {
      setModalError(reason.message);
      return;
    }
    const current = currentFor(modal.product, modal.location);
    const preview = proposedBalance({ action: modal.action, current, quantity: modal.quantity, factor: uomFactor(modal.inventoryUom, modal.uom) });
    if (!preview.ok) {
      setModalError(preview.message);
      return;
    }
    try {
      setSaving(true);
      const mode = mapStockAction(modal.action);
      const response = await updateProductStock(modal.product.id, {
        bucket: modal.location,
        mode,
        action: modal.action,
        stockOnHand: mode === "set" ? modal.quantity : undefined,
        quantity: mode === "set" ? undefined : modal.quantity,
        reason: reason.value,
        requestId: modal.requestId,
        uom: modal.uom || defaultAdjustmentUom(modal.inventoryUom) || undefined,
        expectedStockOnHand: modal.expectedStockOnHand,
        source: "adjustment",
      });
      const nextBalance = response.stockOnHand ?? preview.proposed;
      setModal(null);
      await load();
      setMessage(`${response.message || "Stock updated"}. ${locationLabel(modal.location)} balance is now ${nextBalance}.`);
    } catch (error) {
      setModalError(stockSaveError(error));
    } finally {
      setSaving(false);
    }
  };

  const findSku = async (sku) => {
    const catalog = await getCatalogInventory({ catalog: "website", q: sku, limit: 50 });
    const matches = (catalog.products || []).filter((item) => String(item.sku || "").toLowerCase() === sku.toLowerCase());
    return matches.length === 1 ? matches[0] : null;
  };

  const loadBulkUnits = async (skuValue) => {
    const sku = String(skuValue || "").trim();
    const key = sku.toLowerCase();
    if (!sku || bulkUnits[key] !== undefined) return;
    try {
      const product = await findSku(sku);
      if (!product) return;
      const response = await getProductUnitSummaries([product.id]);
      setBulkUnits((current) => ({ ...current, [key]: response.products?.[product.id] || null }));
    } catch {
      // The save path rechecks the verified unit.
    }
  };

  const applyRows = async (rows, source = "bulk") => {
    const errors = [];
    const failed = [];
    let applied = 0;
    const unitCache = new Map();
    const fail = (index, row, message) => {
      errors.push({ row: row.sourceRow || index + (source === "bulk" ? 1 : 2), message });
      failed.push(row);
    };
    for (const [index, row] of rows.entries()) {
      const valid = validateStockImportRow(row, index);
      if (!valid.ok) {
        fail(index, row, valid.message);
        continue;
      }
      try {
        const product = await findSku(valid.sku);
        if (!product) {
          fail(index, row, `SKU ${valid.sku} was not found or is ambiguous`);
          continue;
        }
        if (!unitCache.has(product.id)) {
          const summaries = await getProductUnitSummaries([product.id]);
          unitCache.set(product.id, summaries.products?.[product.id] || null);
        }
        const unit = resolveRowUom(unitCache.get(product.id), valid.uom, valid.sku);
        if (!unit.ok) {
          fail(index, row, unit.message);
          continue;
        }
        const current = currentFor(product, valid.location);
        const preview = proposedBalance({ action: valid.action, current, quantity: valid.quantity, factor: unit.factor });
        if (!preview.ok) {
          fail(index, row, preview.message);
          continue;
        }
        await updateProductStock(product.id, {
          bucket: valid.location,
          mode: valid.action,
          stockOnHand: valid.action === "set" ? valid.quantity : undefined,
          quantity: valid.action === "set" ? undefined : valid.quantity,
          reason: valid.reason,
          requestId: row.requestId || newRequestId(),
          uom: unit.uom,
          expectedStockOnHand: current,
          source,
        });
        applied += 1;
      } catch (error) {
        fail(index, row, `SKU ${valid.sku}: ${stockSaveError(error)}`);
      }
    }
    setMessage(errors.length ? `Applied ${applied} rows. ${errors.length} rows need correction.` : `Applied ${applied} stock rows.`);
    setImportPreview(errors.length ? { rows, errors, source, applied } : null);
    if (source === "bulk") setBulkRows(failed.length ? failed : [emptyBulkRow()]);
    await load();
  };

  const previewFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetRows(file, { requiredAny: STOCK_EXCEL_HEADERS });
      const validated = rows.map((row, index) => ({ ...validateStockImportRow(row, index), source: { ...row, requestId: newRequestId(), sourceRow: index + 2 } }));
      setImportPreview({
        rows,
        errors: validated.filter((row) => !row.ok),
        ready: validated.filter((row) => row.ok),
      });
      setMessage(`Previewed ${rows.length} Excel rows. Confirm to apply valid Shop and Warehouse changes.`);
    } catch (error) {
      setMessage(error.message || "Unable to read Excel file");
    } finally {
      event.target.value = "";
    }
  };

  const modalPreview = useMemo(() => {
    if (!modal || modal.historyOnly) return null;
    return proposedBalance({
      action: modal.action,
      current: currentFor(modal.product, modal.location),
      quantity: modal.quantity,
      factor: uomFactor(modal.inventoryUom, modal.uom),
    });
  }, [modal]);

  const toggleSort = (column) => {
    if (sort === column) setOrder((current) => (current === "asc" ? "desc" : "asc"));
    else {
      setSort(column);
      setOrder("asc");
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Inventory Management</h1>
          <p className="text-sm text-gray-500">
            Shop and Warehouse are the physical locations. Warehouse is the former Godown. Website stock stays separate. Uncounted stock is Not Counted and is never treated as zero.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setBulkOpen((current) => !current)} className="rounded bg-white px-4 py-2 text-sm shadow">
            {bulkOpen ? "Hide bulk entry" : "Bulk entry"}
          </button>
          {isSuperAdmin && (
            <button type="button" onClick={() => setUnitConfigOpen((current) => !current)} className="rounded bg-white px-4 py-2 text-sm shadow">
              {unitConfigOpen ? "Hide stock units" : "Configure stock units"}
            </button>
          )}
          <button type="button" onClick={() => downloadSampleWorkbook("golden-creation-stock-entry-template.xlsx", STOCK_EXCEL_HEADERS, [["SAMPLE-PEN", "Shop", "Add", "2", "", "Opening stock"]])} className="rounded bg-white px-4 py-2 text-sm shadow">
            Download stock template
          </button>
          <label className="cursor-pointer rounded bg-[#A68B5B] px-4 py-2 text-sm text-white">
            Import Excel
            <input type="file" accept={SPREADSHEET_ACCEPT} className="hidden" onChange={previewFile} />
          </label>
          <button type="button" onClick={() => downloadAdminXlsx("website-products", { q: query, categoryId, brandId, stockStatus, sort, order })} className="rounded bg-black px-4 py-2 text-sm text-white">
            Export XLSX
          </button>
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Listed products" value={data.summary?.listedProducts} tone="listed" icon={Package} />
        <Metric label="Not recorded" value={data.summary?.notRecorded} tone="not_recorded" icon={CircleHelp} />
        <Metric label="Unverified" value={data.summary?.unverified} tone="unverified" icon={CircleDashed} />
        <Metric label="Low stock" value={data.summary?.lowStock} tone="low_stock" icon={AlertTriangle} />
      </div>

      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 lg:grid-cols-4">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                setDebouncedQuery(event.currentTarget.value);
              }
            }}
            placeholder="Search or scan name, SKU, barcode, brand, or category"
            className="rounded border px-3 py-2 text-sm"
          />
          <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All categories</option>
            {lookups.categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
          </select>
          <select value={brandId} onChange={(event) => setBrandId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All brands</option>
            {lookups.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.label}</option>)}
          </select>
          <select value={`${sort}:${order}`} onChange={(event) => {
            const [nextSort, nextOrder] = event.target.value.split(":");
            setSort(nextSort);
            setOrder(nextOrder);
          }} className="rounded border px-3 py-2 text-sm">
            <option value="name:asc">Name A-Z</option>
            <option value="sku:asc">SKU</option>
            <option value="barcode:asc">Barcode</option>
            <option value="shop:desc">Shop stock high to low</option>
            <option value="warehouse:desc">Warehouse stock high to low</option>
            <option value="combined:desc">Combined physical high to low</option>
          </select>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {DASHBOARD_FILTERS.map((filter) => (
            <button
              key={filter.value || "all"}
              type="button"
              onClick={() => setStockStatus(filter.value)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${stockStatus === filter.value ? STOCK_STATUS_TONES[filterToneKey(filter.value)].chipActive : STOCK_STATUS_TONES[filterToneKey(filter.value)].chip}`}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {STATUS_LEGEND.map((item) => {
            const Icon = item.icon;
            const tone = STOCK_STATUS_TONES[item.key];
            return (
              <span key={item.key} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone.cell}`}>
                <Icon size={12} aria-hidden="true" />
                {item.label}
              </span>
            );
          })}
        </div>
      </section>

      {message && <p role="status" className="mt-4 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}

      {unitConfigOpen && isSuperAdmin && <BulkUnitConfigPanel onSaved={() => setBulkUnits({})} />}

      {importPreview && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <h2 className="font-semibold">{importPreview.source ? "Rows that were not saved" : "Excel preview"}</h2>
          <p className="mt-1 text-sm text-gray-600">{importPreview.source ? `${importPreview.applied} rows saved.` : `${(importPreview.ready || []).length} valid rows.`} {(importPreview.errors || []).length} rows need correction.</p>
          {!importPreview.source && <p className="mt-1 text-sm text-gray-500">A blank UOM uses each product's verified stock unit.</p>}
          <ul className="mt-2 max-h-48 list-disc overflow-auto pl-5 text-sm text-red-700">
            {(importPreview.errors || []).map((error, index) => <li key={`${error.row}-${index}`}>Row {error.row}: {error.message}</li>)}
          </ul>
          {importPreview.source ? (
            <button type="button" onClick={() => setImportPreview(null)} className="mt-3 rounded border px-4 py-2 text-sm">Dismiss</button>
          ) : (
          <button
            type="button"
            disabled={importLock.current || !(importPreview.ready || []).length}
            onClick={async () => {
              if (importLock.current) return;
              importLock.current = true;
              try {
                await applyRows((importPreview.ready || []).map((row) => row.source || row), "excel");
              } catch (error) {
                setMessage(stockSaveError(error));
              } finally {
                importLock.current = false;
              }
            }}
            className="mt-3 rounded bg-black px-4 py-2 text-sm text-white"
          >
            Confirm valid rows
          </button>
          )}
        </section>
      )}

      {bulkOpen && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Bulk stock entry</h2>
            <button type="button" onClick={() => setBulkRows((current) => [...current, emptyBulkRow()])} className="rounded border px-3 py-1.5 text-sm">Add row</button>
          </div>
          <p className="mt-1 text-sm text-gray-500">Paste SKU, Location, Action, Quantity, UOM, Reason. Add increases quantity. Edit sets the corrected quantity. Remove decreases quantity. Leave UOM on Product unit to use each product's verified stock unit.</p>
          <div className="mt-3 overflow-x-auto" onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            const next = pasteStockRows(text, 0, bulkRows);
            setBulkRows(next);
            next.forEach((row) => loadBulkUnits(row.sku));
          }}>
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b text-left text-gray-500"><th className="p-2">SKU</th><th>Location</th><th>Action</th><th>Quantity</th><th>UOM</th><th>Reason</th></tr></thead>
              <tbody>
                {bulkRows.map((row, index) => (
                  <tr key={`bulk-${index}`} className="border-b">
                    <td className="p-2"><input aria-label={`SKU row ${index + 1}`} value={row.sku} onBlur={(event) => loadBulkUnits(event.target.value)} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, sku: event.target.value } : item))} className="w-full rounded border px-2 py-1" /></td>
                    <td><select value={row.location} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, location: event.target.value } : item))} className="rounded border px-2 py-1"><option value="shop">Shop</option><option value="warehouse">Warehouse</option></select></td>
                    <td><select value={row.action} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, action: event.target.value } : item))} className="rounded border px-2 py-1"><option value="increase">Add</option><option value="set">Edit</option><option value="decrease">Remove</option></select></td>
                    <td><input value={row.quantity} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))} className="w-24 rounded border px-2 py-1" /></td>
                    <td>
                      {(() => {
                        const summary = bulkUnits[String(row.sku || "").trim().toLowerCase()];
                        const options = summary ? (summary.units || []).map((unit) => unit.label) : STOCK_UOM_OPTIONS;
                        const matched = summary && row.uom ? findVerifiedUnit(summary, row.uom)?.label : "";
                        const value = matched || row.uom || "";
                        return (
                          <select aria-label={`UOM row ${index + 1}`} value={value} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, uom: event.target.value } : item))} className="rounded border px-2 py-1">
                            <option value="">{summary ? (summary.ready ? `Product unit (${summary.inventoryUom})` : "Unit not configured") : "Product unit"}</option>
                            {value && !options.includes(value) && <option value={value}>{value}</option>}
                            {options.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                          </select>
                        );
                      })()}
                    </td>
                    <td><input value={row.reason} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, reason: event.target.value } : item))} className="w-full rounded border px-2 py-1" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" disabled={saving} onClick={async () => {
            if (importLock.current) return;
            importLock.current = true;
            setSaving(true);
            try {
              await applyRows(bulkRows.map((row) => ({ ...row, requestId: row.requestId || newRequestId() })));
            } catch (error) {
              setMessage(stockSaveError(error));
            } finally {
              importLock.current = false;
              setSaving(false);
            }
          }} className="mt-3 rounded bg-[#A68B5B] px-4 py-2 text-sm text-white disabled:opacity-60">{saving ? "Applying..." : "Apply bulk rows"}</button>
          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            <InventoryManualEntryGrid section="shop" onSaved={() => load().catch(() => {})} />
            <InventoryManualEntryGrid section="warehouse" onSaved={() => load().catch(() => {})} />
          </div>
        </section>
      )}

      <section className="inventory-table-scroll mt-4 rounded bg-white shadow">
        <table className="w-full min-w-[1400px] border-separate border-spacing-0 text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="sticky left-0 top-0 z-30 w-[64px] min-w-[64px] max-w-[64px] overflow-hidden border-b bg-gray-50 p-2">Image</th>
              <th className="sticky left-[64px] top-0 z-30 min-w-[220px] border-b bg-gray-50 p-3"><button type="button" onClick={() => toggleSort("name")}>Product</button></th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3"><button type="button" onClick={() => toggleSort("sku")}>SKU</button></th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3">Barcode</th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3">Brand</th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3">Category</th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3">Variant</th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3"><button type="button" onClick={() => toggleSort("shop")}>Shop</button></th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3"><button type="button" onClick={() => toggleSort("warehouse")}>Warehouse</button></th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3"><button type="button" onClick={() => toggleSort("combined")}>Combined physical</button></th>
              <th className="sticky top-0 z-20 border-b bg-gray-50 p-3">Website stock</th>
              <th className="sticky right-0 top-0 z-30 min-w-[220px] border-b bg-gray-50 p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => {
              const shop = product.shopStock ?? product.shop_stock;
              const warehouse = product.warehouseStock ?? product.warehouse_stock;
              const combined = product.physicalTotal ?? combinedPhysical(shop, warehouse);
              return (
                <tr key={product.id} className="align-middle">
                  <td className="sticky left-0 z-10 w-[64px] min-w-[64px] max-w-[64px] overflow-hidden border-b bg-white p-2"><ProductImage src={product.image} name={product.name} /></td>
                  <td className="sticky left-[64px] z-10 min-w-[220px] max-w-[280px] whitespace-normal break-words border-b bg-white p-3 font-medium">{product.name}</td>
                  <td className="border-b p-3 font-mono text-xs">{product.sku || "—"}</td>
                  <td className="border-b p-3">{product.barcode || "—"}</td>
                  <td className="border-b p-3">{product.brand_name || "—"}</td>
                  <td className="border-b p-3">{product.category_name || "—"}</td>
                  <td className="border-b p-3">{product.variantLabel || "—"}{product.variantPostingBlocked ? <span className="block text-xs text-gray-500">Variant posting blocked</span> : null}</td>
                  <td className="border-b p-3"><StockBadge value={shop} verified={product.reconciliationStatus === "balanced"} reorderLevel={reorderFor(product, "shop")} /></td>
                  <td className="border-b p-3"><StockBadge value={warehouse} verified={product.reconciliationStatus === "balanced"} reorderLevel={reorderFor(product, "warehouse")} /></td>
                  <td className="border-b p-3">
                    {combined == null ? (
                      <StockBadge value={null} verified={false} />
                    ) : (
                      <span className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${product.reconciliationStatus === "balanced" ? (Number(combined) <= 0 ? STOCK_STATUS_TONES.out_of_stock.cell : STOCK_STATUS_TONES.in_stock.cell) : STOCK_STATUS_TONES.unverified.cell}`}>
                        {product.reconciliationStatus === "balanced" ? (Number(combined) <= 0 ? <XCircle size={12} aria-hidden="true" /> : <CheckCircle2 size={12} aria-hidden="true" />) : <CircleDashed size={12} aria-hidden="true" />}
                        {formatQuantity(combined) || "0"}
                      </span>
                    )}
                  </td>
                  <td className="border-b p-3">{formatQuantity(product.websiteStock ?? product.website_stock ?? product.stock_quantity) || "0"}</td>
                  <td className="sticky right-0 z-10 border-b bg-white p-3">
                    <div className="flex flex-nowrap items-center gap-[6px] overflow-visible">
                      <IconAction label="Add Stock" tone="add" onClick={() => openAction(product, "add")}>
                        <PlusCircle size={16} aria-hidden="true" />
                      </IconAction>
                      <IconAction label="Edit Stock" tone="edit" onClick={() => openAction(product, "edit")}>
                        <Pencil size={16} aria-hidden="true" />
                      </IconAction>
                      <IconAction label="Remove Stock" tone="remove" onClick={() => openAction(product, "remove")}>
                        <MinusCircle size={16} aria-hidden="true" />
                      </IconAction>
                      <IconAction label="Stock History" tone="history" onClick={() => openAction(product, "history")}>
                        <History size={16} aria-hidden="true" />
                      </IconAction>
                      <IconAction label="Transfer Stock" tone="transfer" to={`/inventory?view=transfer&sku=${encodeURIComponent(product.sku || "")}`}>
                        <ArrowLeftRight size={16} aria-hidden="true" />
                      </IconAction>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && !products.length && <p className="p-8 text-center text-sm text-gray-500">No products found.</p>}
        {loading && <p className="p-8 text-center text-sm text-gray-500">Loading inventory...</p>}
      </section>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>Showing page {data.pagination?.page || page} of {pageCount}</span>
        <div className="flex gap-2">
          <button disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded border bg-white px-3 py-1.5 disabled:opacity-40">Previous</button>
          <button disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))} className="rounded border bg-white px-3 py-1.5 disabled:opacity-40">Next</button>
        </div>
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">{modal.historyOnly ? "Stock History" : actionLabel(modal.action)}</h2>
                <p className="text-sm text-gray-500">{modal.product.name} · {modal.product.sku || "No SKU"}</p>
              </div>
              <button type="button" onClick={() => setModal(null)} className="rounded border px-3 py-1 text-sm">Close</button>
            </div>
            {!modal.historyOnly && (
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <label className="text-sm">Product
                  <input readOnly value={modal.product.name} className="mt-1 w-full rounded border bg-gray-50 px-3 py-2" />
                </label>
                <label className="text-sm">Location
                  <select value={modal.location} onChange={(event) => setModal((current) => ({ ...current, location: event.target.value, expectedStockOnHand: currentFor(current.product, event.target.value), quantity: current.action === "edit" ? (currentFor(current.product, event.target.value) ?? "") : current.quantity }))} className="mt-1 w-full rounded border px-3 py-2">
                    <option value="shop">Shop</option>
                    <option value="warehouse">Warehouse</option>
                  </select>
                </label>
                <label className="text-sm">{modal.action === "edit" ? "Corrected quantity" : "Quantity"}
                  <input type="number" min="0" step="any" value={quantityFieldValue(modal.quantity)} onChange={(event) => setModal((current) => ({ ...current, quantity: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2" />
                </label>
                <label className="text-sm">UOM
                  <select value={modal.uom || defaultAdjustmentUom(modal.inventoryUom) || ""} onChange={(event) => setModal((current) => ({ ...current, uom: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2" disabled={Boolean(modal.inventoryUom?.blocked)}>
                    {modal.inventoryUom?.blocked && <option value="">Not configured</option>}
                    {adjustmentUomOptions(modal.inventoryUom).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                  </select>
                </label>
                {modal.inventoryUom?.ready && modal.inventoryUom?.historical && (
                  <p className="text-sm text-gray-600 md:col-span-2">
                    Verified stock unit: {modal.inventoryUom.inventoryUom || modal.uom}. Base unit {modal.inventoryUom.baseUnit || "—"}.
                    {(modal.inventoryUom.units || []).some((unit) => unit.identity) ? " Identity conversion 1:1 is stored for the base unit." : ""}
                    {uomFactor(modal.inventoryUom, modal.uom) !== 1 ? ` 1 ${modal.uom} = ${uomFactor(modal.inventoryUom, modal.uom)} ${modal.inventoryUom.baseUnit}. Balances are shown in ${modal.inventoryUom.baseUnit}.` : ""}
                  </p>
                )}
                {modal.inventoryUom?.blocked && (
                  <div className="md:col-span-2 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                    <p className="font-medium">Verified UOM conversion is missing</p>
                    <p className="mt-1">This product has no verified stock-unit mapping. Stock quantities stay unchanged until Super Admin confirms the actual unit. Pieces and factor 1 are not assigned automatically.</p>
                    {String(getStoredAdmin()?.role || "").trim().toLowerCase() === "super admin" && modal.inventoryUom.canConfirmIdentity ? (
                      <div className="mt-3 grid gap-2">
                        <label>Actual stock unit
                          <select value={modal.unitId || ""} onChange={(event) => setModal((current) => ({ ...current, unitId: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2">
                            <option value="">Select the confirmed stock unit</option>
                            {(modal.inventoryUom.configurableUnits || []).map((unit) => <option key={unit.id} value={unit.id}>{unit.label} ({unit.code})</option>)}
                          </select>
                        </label>
                        <label className="flex items-start gap-2">
                          <input type="checkbox" checked={Boolean(modal.unitConfirmed)} onChange={(event) => setModal((current) => ({ ...current, unitConfirmed: event.target.checked }))} />
                          <span>I confirm this product is counted in the selected unit, with a 1:1 base conversion.</span>
                        </label>
                        <label>Confirmation reason
                          <input value={modal.unitReason || ""} onChange={(event) => setModal((current) => ({ ...current, unitReason: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2" />
                        </label>
                        <button
                          type="button"
                          className="rounded bg-black px-3 py-2 text-sm text-white"
                          onClick={async () => {
                            try {
                              setModalError("");
                              setSaving(true);
                              const response = await confirmProductUnitConfig(modal.product.id, {
                                unitId: Number(modal.unitId),
                                confirmed: modal.unitConfirmed === true,
                                reason: modal.unitReason,
                              });
                              const inventoryUom = response.inventoryUom || null;
                              setModal((current) => ({
                                ...current,
                                inventoryUom,
                                uom: defaultAdjustmentUom(inventoryUom) || current.uom,
                                unitId: "",
                                unitConfirmed: false,
                                unitReason: "",
                              }));
                              setModalNotice(response.message || "Verified stock unit saved");
                              setBulkUnits({});
                            } catch (error) {
                              setModalError(error.message || "Unable to confirm the product stock unit");
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          Save verified unit
                        </button>
                      </div>
                    ) : (
                      <p className="mt-2">Ask Super Admin to confirm the product stock unit from this adjustment form.</p>
                    )}
                  </div>
                )}
                <label className="text-sm">Reason
                  <input value={modal.reason} onChange={(event) => setModal((current) => ({ ...current, reason: event.target.value }))} placeholder="Physical count, damage, correction..." className="mt-1 w-full rounded border px-3 py-2" />
                </label>
                <label className="text-sm">Current balance
                  <input readOnly value={physicalLabel(currentFor(modal.product, modal.location))} className="mt-1 w-full rounded border bg-gray-50 px-3 py-2" />
                </label>
                <label className="text-sm">Proposed balance
                  <input readOnly value={modalPreview?.ok ? formatQuantity(modalPreview.proposed) || "0" : "—"} className="mt-1 w-full rounded border bg-gray-50 px-3 py-2" />
                </label>
              </div>
            )}
            {modalError && <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{modalError}</p>}
            {modalNotice && <p role="status" className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm text-green-800">{modalNotice}</p>}
            {!modal.historyOnly && (
              <button type="button" disabled={saving || Boolean(modal.inventoryUom?.blocked)} onClick={saveModal} className="mt-4 rounded bg-[#A68B5B] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60">
                {saving ? "Saving..." : actionLabel(modal.action)}
              </button>
            )}
            <section className="mt-5 rounded-xl border">
              <div className="flex items-center justify-between border-b px-4 py-3">
                <span className="font-semibold">Movement history</span>
                <Link to={`/inventory?view=history&sku=${encodeURIComponent(modal.product.sku || "")}`} className="text-sm underline">Open full history</Link>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {(modal.auditLogs || []).map((log) => (
                  <div key={log.id} className="grid gap-2 border-b px-4 py-3 text-sm md:grid-cols-[90px_1fr_140px]">
                    <span>{locationLabel(log.bucket) || log.bucket}</span>
                    <span>{formatQuantity(log.previous_stock) || log.previous_stock} to {formatQuantity(log.new_stock) || log.new_stock} · {log.reason || "No reason"} · {log.actor || "System"}</span>
                    <span className="text-xs text-gray-500">{log.created_at ? new Date(log.created_at).toLocaleString("en-IN") : ""}</span>
                  </div>
                ))}
                {!modal.auditLogs?.length && <p className="p-4 text-sm text-gray-500">No audit entries yet.</p>}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value = 0, tone = "listed", icon = Package }) {
  const colors = STOCK_STATUS_TONES[tone] || STOCK_STATUS_TONES.listed;
  const Glyph = icon;
  return (
    <div className={`rounded border p-4 shadow-sm ${colors.card}`}>
      <div className="flex items-center justify-between gap-2">
        <p className={`text-xs font-medium ${colors.label}`}>{label}</p>
        <Glyph size={16} className={colors.label} aria-hidden="true" />
      </div>
      <p className={`mt-2 text-2xl font-semibold ${colors.value}`}>{value || 0}</p>
    </div>
  );
}

const STATUS_LEGEND = [
  { key: "in_stock", label: "Verified in stock", icon: CheckCircle2 },
  { key: "out_of_stock", label: "Verified out of stock", icon: XCircle },
  { key: "low_stock", label: "Low stock", icon: AlertTriangle },
  { key: "unverified", label: "Unverified", icon: CircleDashed },
  { key: "not_recorded", label: "Not recorded", icon: Package },
];
