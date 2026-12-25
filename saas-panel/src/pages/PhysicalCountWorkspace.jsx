import React, { useEffect, useMemo, useState } from "react";
import {
  approvePhysicalCountSession,
  confirmPhysicalCountWorkbook,
  downloadPhysicalCountCorrection,
  downloadPhysicalCountExport,
  getAdminLookup,
  getPhysicalCountCatalog,
  getPhysicalCountSession,
  getPhysicalCountSessions,
  inspectPhysicalCountWorkbook,
  previewPhysicalCountWorkbook,
  rejectPhysicalCountSession,
  reviewPhysicalCountSession,
  reviewPhysicalVariantReconciliation,
  getCountReconciliation,
  getCountWorkflowSummary,
  savePhysicalCountDraft,
  submitPhysicalCountSession,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const mappingFields = [
  ["itemCode", "Item code"],
  ["countQty", "Quantity"],
  ["uom", "Inventory UOM"],
  ["countDate", "Count date"],
];

function ProductImage({ src, name }) {
  if (!src) {
    return <div className="flex h-10 w-10 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-400">No image</div>;
  }
  return <img src={src} alt={name || "Product"} className="h-10 w-10 rounded object-cover" />;
}

export default function PhysicalCountWorkspace({ bucket, embedded = false }) {
  const label = bucket === "warehouse" ? "Warehouse Physical Count" : "Shop Stock";
  const [query, setQuery] = useState("");
  const [brandId, setBrandId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [lookups, setLookups] = useState({ categories: [], brands: [] });
  const [items, setItems] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [notes, setNotes] = useState({});
  const [uoms, setUoms] = useState({});
  const [session, setSession] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [detail, setDetail] = useState(null);
  const [file, setFile] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [worksheetName, setWorksheetName] = useState("");
  const [headerRow, setHeaderRow] = useState(2);
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [reviewedAdjustment, setReviewedAdjustment] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [selectedLineIds, setSelectedLineIds] = useState([]);
  const [workflow, setWorkflow] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);

  const loadCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError("");
    try {
      const response = await getPhysicalCountCatalog({ bucket, q: query, brandId, categoryId });
      setItems(response.items || []);
      const nextUoms = {};
      (response.items || []).forEach((item) => {
        const key = `${item.productId}:${item.variantId || 0}`;
        nextUoms[key] = item.inventoryUom || "";
      });
      setUoms((current) => ({ ...nextUoms, ...current }));
    } catch (error) {
      setItems([]);
      setCatalogError(error.message || "Unable to load count catalog");
      throw error;
    } finally {
      setCatalogLoading(false);
    }
  };

  const loadSessions = async () => {
    const response = await getPhysicalCountSessions({ bucket });
    setSessions(response.sessions || []);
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
    setDrafts({});
    setNotes({});
    setSession(null);
    setPreview(null);
    loadCatalog().catch((error) => setMessage(error.message || "Unable to load count catalog"));
    loadSessions().catch(() => setSessions([]));
    getCountWorkflowSummary().then(setWorkflow).catch(() => setWorkflow(null));
    getCountReconciliation().then(setReconciliation).catch(() => setReconciliation(null));
  }, [bucket, query, brandId, categoryId]);

  const selectedSheet = inspect?.worksheets?.find((sheet) => sheet.name === worksheetName);
  const headers = selectedSheet?.headerSuggestions?.find((item) => Number(item.headerRow) === Number(headerRow))?.headers || [];

  const lines = useMemo(() => items.map((item) => {
    const key = `${item.productId}:${item.variantId || 0}`;
    return {
      productId: item.productId,
      variantId: item.variantId,
      itemCode: item.itemCode,
      proposedQty: drafts[key] === undefined ? "" : drafts[key],
      uom: uoms[key] || item.inventoryUom || "",
      notes: notes[key] || "",
    };
  }), [items, drafts, notes, uoms]);

  const run = async (work) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setMessage(error.message || "Count request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {!embedded && <h1 className="text-2xl font-semibold">{label}</h1>}
      {embedded && <h2 className="text-lg font-semibold">{label}</h2>}
      <p className="mt-2 text-sm text-gray-600">
        Staff count entry saves a draft session. Super Admin review records approved physical-count evidence only. Website sellable stock is not changed during count approval. Blank quantity means not counted. Explicit zero is allowed. Missing counts stay Not Counted. Shop physical quantity is never calculated as BUSY minus warehouse.
      </p>
      <InventoryManualEntryGrid section={bucket} onSaved={() => loadSessions().catch(() => {})} />
      {message && <p className="mt-3 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}

      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 lg:grid-cols-4">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search item code, SKU, barcode, or product name" className="rounded border px-3 py-2 text-sm" />
          <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All categories</option>
            {lookups.categories.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
          </select>
          <select value={brandId} onChange={(event) => setBrandId(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All brands</option>
            {lookups.brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.label}</option>)}
          </select>
          <button type="button" onClick={() => downloadPhysicalCountExport(bucket === "warehouse" ? "warehouse_template" : "shop_template").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">
            Download counting template
          </button>
        </div>
      </section>

      <section className="mt-4 hidden overflow-x-auto rounded bg-white shadow lg:block">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="border-b bg-gray-50 text-left text-gray-500">
            <tr>
              <th className="p-3">Image</th>
              <th>Item code</th>
              <th>Product</th>
              <th>Variant</th>
              <th>Brand</th>
              <th>Recorded qty</th>
              <th>New physical count</th>
              <th>UOM</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const key = `${item.productId}:${item.variantId || 0}`;
              return (
                <tr key={key} className="border-b align-middle">
                  <td className="p-3"><ProductImage src={item.image} name={item.productName} /></td>
                  <td className="font-mono text-xs">{item.itemCode}</td>
                  <td>{item.productName}</td>
                  <td>{item.variant || "—"}</td>
                  <td>{item.brand || "—"}</td>
                  <td>{item.recordedLabel}</td>
                  <td>
                    <input
                      value={drafts[key] ?? ""}
                      onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                      placeholder="Not counted"
                      className="w-28 rounded border px-2 py-1"
                    />
                  </td>
                  <td>
                    <input
                      value={uoms[key] ?? item.inventoryUom ?? ""}
                      onChange={(event) => setUoms((current) => ({ ...current, [key]: event.target.value }))}
                      className="w-20 rounded border px-2 py-1"
                    />
                  </td>
                  <td>
                    <input
                      value={notes[key] ?? ""}
                      onChange={(event) => setNotes((current) => ({ ...current, [key]: event.target.value }))}
                      className="w-36 rounded border px-2 py-1"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {catalogLoading && <p className="p-6 text-sm text-gray-500">Loading countable items…</p>}
        {!catalogLoading && catalogError && <p className="p-6 text-sm text-red-600">{catalogError}</p>}
        {!catalogLoading && !catalogError && !items.length && <p className="p-6 text-sm text-gray-500">No countable items found.</p>}
      </section>

      <section className="mt-4 grid gap-3 lg:hidden">
        {items.map((item) => {
          const key = `${item.productId}:${item.variantId || 0}`;
          return (
            <article key={key} className="rounded bg-white p-4 shadow">
              <div className="flex items-start gap-3">
                <ProductImage src={item.image} name={item.productName} />
                <div>
                  <p className="font-medium">{item.productName}</p>
                  <p className="font-mono text-xs text-gray-600">{item.itemCode}</p>
                  <p className="text-xs text-gray-500">{item.variant || "—"} · recorded {item.recordedLabel}</p>
                </div>
              </div>
              <label className="mt-3 block text-xs">
                New physical count
                <input
                  value={drafts[key] ?? ""}
                  onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                  placeholder="Not counted"
                  className="mt-1 w-full rounded border px-2 py-2 text-sm"
                />
              </label>
              <label className="mt-2 block text-xs">
                UOM
                <input
                  value={uoms[key] ?? item.inventoryUom ?? ""}
                  onChange={(event) => setUoms((current) => ({ ...current, [key]: event.target.value }))}
                  className="mt-1 w-full rounded border px-2 py-2 text-sm"
                />
              </label>
              <label className="mt-2 block text-xs">
                Notes
                <input
                  value={notes[key] ?? ""}
                  onChange={(event) => setNotes((current) => ({ ...current, [key]: event.target.value }))}
                  className="mt-1 w-full rounded border px-2 py-2 text-sm"
                />
              </label>
            </article>
          );
        })}
        {catalogLoading && <p className="rounded bg-white p-6 text-sm text-gray-500">Loading countable items…</p>}
        {!catalogLoading && catalogError && <p className="rounded bg-white p-6 text-sm text-red-600">{catalogError}</p>}
        {!catalogLoading && !catalogError && !items.length && <p className="rounded bg-white p-6 text-sm text-gray-500">No countable items found.</p>}
      </section>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => run(async () => {
            const saved = await savePhysicalCountDraft({
              sessionId: session?.session?.id,
              bucket,
              countedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
              lines,
              syntheticFixture: true,
            });
            setSession(saved);
            setMessage(`Draft ${saved.session.session_ref} saved. Operational stock was not changed. Missing counts remain Not Counted.`);
            await loadSessions();
          })}
          className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          Save draft
        </button>
        <button
          type="button"
          disabled={busy || !session?.session?.id}
          onClick={() => run(async () => {
            const submitted = await submitPhysicalCountSession(session.session.id);
            setSession(submitted);
            setMessage(`Session ${submitted.session.session_ref} submitted for verification.`);
            await loadSessions();
          })}
          className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-60"
        >
          Submit for verification
        </button>
        <button type="button" onClick={() => downloadPhysicalCountExport("missing").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Missing counts</button>
        <button type="button" onClick={() => downloadPhysicalCountExport("pending").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Pending approvals</button>
        <button type="button" onClick={() => downloadPhysicalCountExport("verified").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Verified counts</button>
        <button type="button" onClick={() => downloadPhysicalCountExport("discrepancies").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Discrepancies</button>
        <button type="button" onClick={() => downloadPhysicalCountExport("reconciliation").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Reconciliation report</button>
        <button type="button" onClick={() => downloadPhysicalCountExport("variant_pending").catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Variant pending</button>
      </div>

      <section className="mt-6 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Excel physical count import</h2>
        <p className="mt-1 text-sm text-gray-600">Partial workbooks do not treat missing rows as zero. Confirm creates a pending count session only.</p>
        <input type="file" accept=".xlsx,.xls,.csv" className="mt-3 block text-sm" onChange={(event) => setFile(event.target.files?.[0] || null)} />
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!file || busy}
            onClick={() => run(async () => {
              const inspected = await inspectPhysicalCountWorkbook(file);
              setInspect(inspected);
              const sheet = inspected.worksheets?.[0];
              setWorksheetName(sheet?.name || "");
              const suggestion = sheet?.headerSuggestions?.find((item) => item.mapping?.itemCode) || sheet?.headerSuggestions?.[0];
              setHeaderRow(suggestion?.headerRow || 2);
              setMapping(suggestion?.mapping || {});
              setMessage("Workbook inspected. Review worksheet, header row, and mapping.");
            })}
            className="rounded border px-3 py-2 text-sm"
          >
            Inspect workbook
          </button>
        </div>
        {inspect?.syntheticFixture && <p className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Synthetic/test workbook. Do not treat this as a genuine physical-count export.</p>}
        {inspect && (
          <div className="mt-3 grid gap-3 lg:grid-cols-3">
            <select value={worksheetName} onChange={(event) => setWorksheetName(event.target.value)} className="rounded border px-3 py-2 text-sm">
              {(inspect.worksheets || []).map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}
            </select>
            <input type="number" min="1" value={headerRow} onChange={(event) => setHeaderRow(event.target.value)} className="rounded border px-3 py-2 text-sm" />
            <button
              type="button"
              disabled={!file || busy}
              onClick={() => run(async () => {
                const previewed = await previewPhysicalCountWorkbook(file, { bucket, worksheetName, headerRow, mapping });
                setPreview(previewed);
                setMessage(`Preview accepted ${previewed.summary.accepted} rows and rejected ${previewed.summary.rejected}.`);
              })}
              className="rounded bg-black px-3 py-2 text-sm text-white"
            >
              Preview import
            </button>
          </div>
        )}
        {inspect && (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {mappingFields.map(([field, fieldLabel]) => (
              <label key={field} className="text-sm">
                {fieldLabel}
                <select value={mapping[field] || ""} onChange={(event) => setMapping((current) => ({ ...current, [field]: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2">
                  <option value="">Select column</option>
                  {headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
        {preview && (
          <div className="mt-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => run(async () => {
                  const confirmed = await confirmPhysicalCountWorkbook(file, { previewToken: preview.previewToken });
                  setMessage(`Pending session ${confirmed.sessionId} created. Operational stock changed: ${confirmed.operationalStockChanged ? "yes" : "no"}.`);
                  await loadSessions();
                })}
                className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white"
              >
                Confirm into pending session
              </button>
              <button type="button" onClick={() => downloadPhysicalCountCorrection(preview.previewToken).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">
                Download correction workbook
              </button>
            </div>
            <div className="mt-3 max-h-64 overflow-auto text-xs">
              {(preview.rows || []).map((row) => (
                <p key={`${row.rowNumber}-${row.itemCode}`}>{row.itemCode || "blank"} · {row.countQty === null ? "Not counted" : row.countQty} · {row.matchStatus} {(row.errors || []).join("; ")}</p>
              ))}
            </div>
          </div>
        )}
      </section>

      {workflow && (
        <section className="mt-6 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Count workflow summary</h2>
          <p className="mt-2 text-sm text-gray-600">Pending {workflow.pending || 0} · approved {workflow.approved || 0} · exceptions {workflow.exceptions || 0}. Operational stock writes stay OFF.</p>
        </section>
      )}
      {reconciliation && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Reconciliation summary</h2>
          <p className="mt-2 text-sm text-gray-600">
            Missing counts {reconciliation.summary?.missing_counts || 0} · unverified BUSY {reconciliation.summary?.unverified_busy || 0} · shortage {reconciliation.summary?.shortage || 0} · excess {reconciliation.summary?.excess || 0} · balanced {reconciliation.summary?.balanced || 0}
          </p>
          <p className="mt-1 text-xs text-gray-500">Green: verified match · Orange: shortage or excess · Red: missing counts, unverified BUSY, or blocking exceptions. Historical BUSY snapshots are not current confirmed stock. Shop stock is never BUSY minus warehouse. Snapshot {reconciliation.snapshotDate || "unverified"} · coverage {reconciliation.snapshotCoverage || "none"} · fully verified {reconciliation.fullyVerified ? "yes" : "no"}.</p>
          <div className="mt-3 max-h-48 overflow-auto text-xs">
            {(reconciliation.rows || []).slice(0, 40).map((row) => (
              <p
                key={row.catalogIdentity}
                className={row.tone === "green" ? "text-green-700" : row.tone === "orange" ? "text-orange-700" : "text-red-700"}
              >
                {row.itemCode} · shop {row.shopCounted ? row.shopQty : "Not Counted"} · warehouse {row.warehouseCounted ? row.warehouseQty : "Not Counted"} · {row.category}
              </p>
            ))}
          </div>
        </section>
      )}

      <section className="mt-6 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Count session history</h2>
        <div className="mt-3 grid gap-2">
          {sessions.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => run(async () => setDetail(await getPhysicalCountSession(item.id)))}
              className="rounded border px-3 py-2 text-left text-sm"
            >
              {item.session_ref} · {item.bucket} · {item.status} · {item.counted_at}
            </button>
          ))}
          {!sessions.length && <p className="text-sm text-gray-500">No count sessions yet.</p>}
        </div>
        {detail && (
          <div className="mt-4 rounded border p-3 text-sm">
            <p className="font-semibold">{detail.session.session_ref} · {detail.session.status}</p>
            <p className="text-xs text-gray-500">Counted by {detail.session.counted_by || "unknown"} at {detail.session.counted_at}</p>
            <div className="mt-2 max-h-48 overflow-auto text-xs">
              {(detail.lines || []).map((line) => (
                <label key={line.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selectedLineIds.includes(line.id)}
                    onChange={(event) => setSelectedLineIds((current) => event.target.checked ? [...current, line.id] : current.filter((id) => id !== line.id))}
                  />
                  <span>{line.item_code} · previous {line.previous_qty ?? "Not Recorded"} · proposed {line.counted ? line.proposed_qty : "Not counted"} · diff {line.quantity_difference ?? "—"} · {line.verification_status}</span>
                </label>
              ))}
            </div>
            <div className="mt-2 max-h-32 overflow-auto text-xs text-gray-600">
              {(detail.audit || []).map((entry, index) => (
                <p key={entry.id || `${entry.action}-${index}`}>{entry.action} · {entry.previous_qty ?? "—"} to {entry.new_qty ?? "—"} · {entry.notes || entry.reason || entry.at || ""}</p>
              ))}
            </div>
            {["pending_verification", "under_review"].includes(detail.session.status) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {detail.session.status === "pending_verification" && (
                  <button
                    type="button"
                    onClick={() => run(async () => {
                      const reviewed = await reviewPhysicalCountSession(detail.session.id);
                      setDetail(reviewed);
                      setMessage(`Session ${reviewed.session.session_ref} is Under Review.`);
                      await loadSessions();
                    })}
                    className="rounded border px-3 py-2 text-xs"
                  >
                    Mark Under Review
                  </button>
                )}
                <label className="text-xs">
                  <input type="checkbox" checked={reviewedAdjustment} onChange={(event) => setReviewedAdjustment(event.target.checked)} className="mr-1" />
                  Explicitly reviewed adjustment
                </label>
                <button
                  type="button"
                  onClick={() => run(async () => {
                    const approved = await approvePhysicalCountSession(detail.session.id, { reviewedAdjustment, lineIds: selectedLineIds });
                    setDetail(approved);
                    setMessage(`Session ${approved.session.session_ref} ${approved.session.status}. Website stock was not changed.`);
                    await loadCatalog();
                    await loadSessions();
                  })}
                  className="rounded bg-black px-3 py-2 text-xs text-white"
                >
                  {selectedLineIds.length ? "Approve selected items" : "Approve all counted items"}
                </button>
                <input
                  value={rejectReason}
                  onChange={(event) => setRejectReason(event.target.value)}
                  placeholder="Rejection or correction reason"
                  className="rounded border px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => run(async () => {
                    const rejected = await rejectPhysicalCountSession(detail.session.id, rejectReason, selectedLineIds);
                    setDetail(rejected);
                    setMessage(`Session ${rejected.session.session_ref} rejected.`);
                    await loadSessions();
                  })}
                  className="rounded border px-3 py-2 text-xs"
                >
                  Reject
                </button>
              </div>
            )}
            {detail.session.status === "conflict" && (
              <p className="mt-3 text-xs text-red-700">Stock moved after counting. Recount or approve with an explicitly reviewed adjustment after resubmitting.</p>
            )}
          </div>
        )}
        {items.some((item) => item.variantId) && (
          <button
            type="button"
            className="mt-3 rounded border px-3 py-2 text-sm"
            onClick={() => run(async () => {
              const productId = items.find((item) => item.variantId)?.productId;
              const result = await reviewPhysicalVariantReconciliation({ productId, bucket, notes: "Historical aggregate retained" });
              setMessage(`Variant reconciliation ${result.status}. Aggregate replaced: ${result.aggregateReplaced ? "yes" : "no"}.`);
            })}
          >
            Review variant reconciliation
          </button>
        )}
      </section>
    </div>
  );
}
