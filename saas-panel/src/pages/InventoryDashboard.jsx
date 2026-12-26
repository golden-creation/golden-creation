import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, CircleDashed, CircleHelp, History, MinusCircle, Package, Pencil, PlusCircle, XCircle } from "lucide-react";
import {
  downloadAdminXlsx,
  getAdminLookup,
  getCatalogInventory,
  getProductStockDetail,
  updateProductStock,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";
import { downloadSampleWorkbook, readSpreadsheetRows, SPREADSHEET_ACCEPT } from "../lib/spreadsheetImport";
import { formatQuantity, quantityFieldValue } from "../lib/formatQuantity";
import { displayPhysicalEvidence } from "../lib/inventoryReconciliationUi";
import {
  DASHBOARD_FILTERS,
  STOCK_EXCEL_HEADERS,
  STOCK_UOM_OPTIONS,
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
      setModal({
        product: nextProduct,
        auditLogs: detail.auditLogs || [],
        action,
        location,
        quantity: action === "edit" ? (current ?? "") : "",
        reason: "",
        uom: "Pcs.",
        expectedStockOnHand: current,
        requestId: newRequestId(),
        historyOnly: action === "history",
      });
    } catch (error) {
      setMessage(error.message || "Unable to load stock detail");
    }
  };

  const saveModal = async () => {
    if (!modal || modal.historyOnly) return;
    const reason = requireReason(modal.reason);
    if (!reason.ok) {
      setMessage(reason.message);
      return;
    }
    const current = currentFor(modal.product, modal.location);
    const preview = proposedBalance({ action: modal.action, current, quantity: modal.quantity });
    if (!preview.ok) {
      setMessage(preview.message);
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
        uom: modal.uom || "Pcs.",
        expectedStockOnHand: modal.expectedStockOnHand,
        source: "adjustment",
      });
      const nextBalance = response.stockOnHand ?? preview.proposed;
      setModal(null);
      await load();
      setMessage(`${response.message || "Stock updated"}. ${locationLabel(modal.location)} balance is now ${nextBalance}.`);
    } catch (error) {
      setMessage(error.message || "Unable to update stock");
    } finally {
      setSaving(false);
    }
  };

  const applyRows = async (rows, source = "bulk") => {
    const errors = [];
    let applied = 0;
    for (const [index, row] of rows.entries()) {
      const valid = validateStockImportRow(row, index);
      if (!valid.ok) {
        errors.push(valid);
        continue;
      }
      const catalog = await getCatalogInventory({ catalog: "website", q: valid.sku, limit: 20 });
      const product = (catalog.products || []).find((item) => String(item.sku || "").toLowerCase() === valid.sku.toLowerCase());
      if (!product) {
        errors.push({ row: index + 2, message: `SKU ${valid.sku} was not found` });
        continue;
      }
      const current = currentFor(product, valid.location);
      const preview = proposedBalance({ action: valid.action, current, quantity: valid.quantity });
      if (!preview.ok) {
        errors.push({ row: index + 2, message: preview.message });
        continue;
      }
      await updateProductStock(product.id, {
        bucket: valid.location,
        mode: valid.action,
        stockOnHand: valid.action === "set" ? valid.quantity : undefined,
        quantity: valid.action === "set" ? undefined : valid.quantity,
        reason: valid.reason,
        requestId: newRequestId(),
        uom: valid.uom || "Pcs.",
        expectedStockOnHand: current,
        source,
      });
      applied += 1;
    }
    setMessage(errors.length ? `Applied ${applied} rows. ${errors.length} rows need correction.` : `Applied ${applied} stock rows.`);
    setImportPreview(errors.length ? { rows, errors } : null);
    await load();
  };

  const previewFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetRows(file, { requiredAny: STOCK_EXCEL_HEADERS });
      const validated = rows.map((row, index) => ({ ...validateStockImportRow(row, index), source: row }));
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
          <button type="button" onClick={() => downloadSampleWorkbook("golden-creation-stock-entry-template.xlsx", STOCK_EXCEL_HEADERS, [["SAMPLE-PEN", "Shop", "Add", "2", "Pcs.", "Opening stock"]])} className="rounded bg-white px-4 py-2 text-sm shadow">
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

      {message && <p className="mt-4 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}

      {importPreview && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <h2 className="font-semibold">Excel preview</h2>
          <p className="mt-1 text-sm text-gray-600">{(importPreview.ready || []).length} valid rows. {(importPreview.errors || []).length} rows need correction.</p>
          <ul className="mt-2 max-h-32 list-disc overflow-auto pl-5 text-sm text-red-700">
            {(importPreview.errors || []).map((error, index) => <li key={`${error.row}-${index}`}>Row {error.row}: {error.message}</li>)}
          </ul>
          <button
            type="button"
            disabled={importLock.current || !(importPreview.ready || []).length}
            onClick={async () => {
              if (importLock.current) return;
              importLock.current = true;
              try {
                await applyRows((importPreview.ready || []).map((row) => row.source || row), "excel");
              } finally {
                importLock.current = false;
              }
            }}
            className="mt-3 rounded bg-black px-4 py-2 text-sm text-white"
          >
            Confirm valid rows
          </button>
        </section>
      )}

      {bulkOpen && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Bulk stock entry</h2>
            <button type="button" onClick={() => setBulkRows((current) => [...current, emptyBulkRow()])} className="rounded border px-3 py-1.5 text-sm">Add row</button>
          </div>
          <p className="mt-1 text-sm text-gray-500">Paste SKU, Location, Action, Quantity, UOM, Reason. Add increases quantity. Edit sets the corrected quantity. Remove decreases quantity. Boxes and packs need a verified conversion.</p>
          <div className="mt-3 overflow-x-auto" onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (!text.includes("\t") && !text.includes("\n")) return;
            event.preventDefault();
            setBulkRows((current) => pasteStockRows(text, 0, current));
          }}>
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b text-left text-gray-500"><th className="p-2">SKU</th><th>Location</th><th>Action</th><th>Quantity</th><th>UOM</th><th>Reason</th></tr></thead>
              <tbody>
                {bulkRows.map((row, index) => (
                  <tr key={`bulk-${index}`} className="border-b">
                    <td className="p-2"><input value={row.sku} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, sku: event.target.value } : item))} className="w-full rounded border px-2 py-1" /></td>
                    <td><select value={row.location} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, location: event.target.value } : item))} className="rounded border px-2 py-1"><option value="shop">Shop</option><option value="warehouse">Warehouse</option></select></td>
                    <td><select value={row.action} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, action: event.target.value } : item))} className="rounded border px-2 py-1"><option value="increase">Add</option><option value="set">Edit</option><option value="decrease">Remove</option></select></td>
                    <td><input value={row.quantity} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, quantity: event.target.value } : item))} className="w-24 rounded border px-2 py-1" /></td>
                    <td>
                      <select value={row.uom || "Pcs."} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, uom: event.target.value } : item))} className="rounded border px-2 py-1">
                        {STOCK_UOM_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                      </select>
                    </td>
                    <td><input value={row.reason} onChange={(event) => setBulkRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, reason: event.target.value } : item))} className="w-full rounded border px-2 py-1" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => applyRows(bulkRows).catch((error) => setMessage(error.message))} className="mt-3 rounded bg-[#A68B5B] px-4 py-2 text-sm text-white">Apply bulk rows</button>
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
                  <select value={modal.uom || "Pcs."} onChange={(event) => setModal((current) => ({ ...current, uom: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2">
                    {STOCK_UOM_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                  </select>
                </label>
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
            {!modal.historyOnly && (
              <button type="button" disabled={saving} onClick={saveModal} className="mt-4 rounded bg-[#A68B5B] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60">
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
