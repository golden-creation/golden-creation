import React, { useEffect, useMemo, useState } from "react";
import {
  approvePostingWorkflow,
  getManualEntryCatalog,
  getManualEntryDraft,
  getPostedWorkflow,
  getPostingHistory,
  getPostingWorkflowGates,
  previewManualEntry,
  previewPostingWorkflow,
  rejectPostingWorkflow,
  reversePostingWorkflow,
  saveManualEntryDraft,
  submitManualEntry,
  submitPostingWorkflow,
} from "../lib/adminApi";
import {
  MANUAL_ENTRY_SECTIONS,
  POSTING_WORKFLOW_SECTIONS,
  applyCatalogSelection,
  emptyManualRow,
  pasteRowsFromClipboard,
} from "../lib/inventoryManualEntryUi";
import { manualEntryPostingNote } from "../lib/inventoryGateStatus";

function today() {
  return new Date().toISOString().slice(0, 10);
}

function stockLabel(value) {
  return value == null || value === "" ? "Not Counted" : String(value);
}

export default function InventoryManualEntryGrid({ section, onSaved }) {
  const config = MANUAL_ENTRY_SECTIONS[section];
  const postingSection = POSTING_WORKFLOW_SECTIONS.includes(section);
  const [mode, setMode] = useState("single");
  const [rows, setRows] = useState([emptyManualRow(section)]);
  const [context, setContext] = useState(() => {
    const initial = {};
    for (const field of config?.contextFields || []) {
      initial[field.key] = field.type === "date" ? today() : (field.options?.[0]?.[0] || "");
    }
    if (section === "transfer") {
      initial.sourceBucket = "shop";
      initial.destinationBucket = "warehouse";
    }
    if (section === "adjustment" || section === "btc") initial.bucket = "shop";
    return initial;
  });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [catalog, setCatalog] = useState({ items: [], pagination: { total: 0, limit: 20 } });
  const [activeRow, setActiveRow] = useState(0);
  const [draftVersion, setDraftVersion] = useState(0);
  const [review, setReview] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [workflow, setWorkflow] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyFilters, setHistoryFilters] = useState({
    sku: "",
    busyCode: "",
    location: "",
    transactionType: "",
    staff: "",
    status: "",
    dateFrom: "",
    dateTo: "",
  });
  const [gates, setGates] = useState({ canApprove: false, isolatedPostingEnabled: false, productionPostingEnabled: false });
  const [clientRequestId, setClientRequestId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const pageCount = Math.max(1, Math.ceil(Number(catalog.pagination?.total || 0) / Number(catalog.pagination?.limit || 20)));

  const loadCatalog = async (nextPage = page, nextQuery = query) => {
    const response = await getManualEntryCatalog({ section, q: nextQuery, page: nextPage, limit: 20 });
    setCatalog(response);
    return response;
  };

  const refreshStockBalances = async () => {
    const response = await loadCatalog(page, query);
    setRows((current) => current.map((row) => {
      const match = (response.items || []).find((item) => (
        (row.productId && Number(item.productId) === Number(row.productId) && Number(item.variantId || 0) === Number(row.variantId || 0))
        || (row.itemCode && item.itemCode === row.itemCode)
      ));
      if (!match) return row;
      return {
        ...row,
        previousCount: match.recordedQty == null ? "Not Counted" : match.recordedQty,
      };
    }));
  };

  const loadHistory = async (filters = historyFilters) => {
    if (!postingSection) return;
    const response = await getPostingHistory({
      ...filters,
      section,
      transactionType: filters.transactionType || section,
    });
    setHistory(response.items || []);
    setGates((current) => ({ ...current, canApprove: Boolean(response.canApprove) }));
  };

  useEffect(() => {
    let cancelled = false;
    setRows([emptyManualRow(section)]);
    setReview(null);
    setConfirmation(null);
    setWorkflow(null);
    setClientRequestId("");
    getManualEntryCatalog({ section, q: "", page: 1, limit: 20 })
      .then((response) => {
        if (!cancelled) setCatalog(response);
      })
      .catch((error) => {
        if (!cancelled) setMessage(error.message);
      });
    getManualEntryDraft(section)
      .then((draft) => {
        if (cancelled || !draft?.rows?.length) return;
        setRows(draft.rows);
        setContext((current) => ({ ...current, ...(draft.context || {}) }));
        setDraftVersion(draft.version || 0);
        setMessage("Saved draft is ready to resume.");
      })
      .catch(() => {});
    if (postingSection) {
      getPostingWorkflowGates()
        .then((response) => {
          if (!cancelled) setGates(response);
        })
        .catch(() => {});
      getPostingHistory({ section, transactionType: section })
        .then((response) => {
          if (!cancelled) {
            setHistory(response.items || []);
            setGates((current) => ({ ...current, canApprove: Boolean(response.canApprove) }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [section, postingSection]);

  useEffect(() => {
    setRows((current) => {
      if (mode === "single") return current.slice(0, 1);
      if (current.length >= 2) return current;
      return [...current, emptyManualRow(section)];
    });
  }, [mode, section]);

  const payload = useMemo(() => ({
    section,
    context,
    rows,
    expectedVersion: draftVersion || undefined,
  }), [section, context, rows, draftVersion]);

  const updateRow = (index, key, value) => {
    setClientRequestId("");
    setRows((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row)));
  };

  const run = async (work) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      const extra = Array.isArray(error.validationErrors) && error.validationErrors.length
        ? ` ${error.validationErrors.join(" ")}`
        : "";
      setMessage(`${error.message || "Inventory entry failed"}${extra}`);
      if (error.confirmation) setConfirmation({ confirmation: error.confirmation, validationErrors: error.validationErrors || [] });
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event, rowIndex, columnIndex) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const nextIndex = rowIndex + 1;
      if (nextIndex >= rows.length && mode === "bulk") {
        setRows((current) => [...current, emptyManualRow(section)]);
      }
      const next = event.currentTarget.closest("table")?.querySelector(`[data-row="${Math.min(nextIndex, rows.length)}"][data-col="${columnIndex}"]`);
      next?.focus();
    }
  };

  const reviewEntry = async () => {
    if (postingSection) {
      const next = await previewPostingWorkflow(payload);
      setConfirmation(next);
      setReview(next.preview);
      setMessage(`Review ready. Accepted ${next.accepted}, rejected ${next.rejected}, pending ${next.pending}.`);
      return next;
    }
    const next = await previewManualEntry(payload);
    setReview(next);
    setMessage(`Review ready. Accepted ${next.accepted}, rejected ${next.rejected}, pending ${next.pending}.`);
    return next;
  };

  if (!config) return null;

  return (
    <section className="mt-5 rounded bg-white p-4 shadow">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{config.title}</h2>
          <p className="text-sm text-gray-600">
            {postingSection
              ? `Single and bulk entry stay inside this section. Review shows current stock, verified UOM, reserved quantity, and the proposed balance before approval. ${manualEntryPostingNote(section, gates)}`
              : "Single and bulk entry stay inside this section. Blank counts remain Not Counted. Zero is an explicit count. Submission saves evidence or drafts through the existing workflow. Production posting stays off. Isolated testing is separate from production posting."}
          </p>
          <p className="text-xs text-gray-500">{config.excelLabel}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setMode("single")} className={`rounded px-3 py-2 text-sm ${mode === "single" ? "bg-[#A68B5B] text-white" : "border"}`}>Single Entry</button>
          <button type="button" onClick={() => setMode("bulk")} className={`rounded px-3 py-2 text-sm ${mode === "bulk" ? "bg-[#A68B5B] text-white" : "border"}`}>Bulk Entry</button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-4">
        {(config.contextFields || []).map((field) => (
          field.type === "select" ? (
            <label key={field.key} className="text-sm">
              {field.label}
              <select value={context[field.key] || ""} onChange={(event) => setContext((current) => ({ ...current, [field.key]: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2">
                {(field.options || []).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          ) : (
            <label key={field.key} className="text-sm">
              {field.label}
              <input type={field.type || "text"} value={context[field.key] || ""} onChange={(event) => setContext((current) => ({ ...current, [field.key]: event.target.value }))} className="mt-1 w-full rounded border px-3 py-2" />
            </label>
          )
        ))}
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-[2fr_1fr]">
        <div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  {config.columns.map((column) => <th key={column.key} className="px-2 py-2">{column.label}</th>)}
                  <th className="px-2 py-2"> </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={`row-${rowIndex}`} className="border-b">
                    {config.columns.map((column, columnIndex) => (
                      <td key={column.key} className="px-2 py-2">
                        <input
                          data-row={rowIndex}
                          data-col={columnIndex}
                          value={row[column.key] ?? ""}
                          readOnly={column.readOnly}
                          onFocus={() => setActiveRow(rowIndex)}
                          onChange={(event) => updateRow(rowIndex, column.key, event.target.value)}
                          onKeyDown={(event) => onKeyDown(event, rowIndex, columnIndex)}
                          onPaste={(event) => {
                            const text = event.clipboardData?.getData("text") || "";
                            if (text.includes("\t") || text.includes("\n")) {
                              event.preventDefault();
                              setRows((current) => pasteRowsFromClipboard(text, section, rowIndex, current));
                            }
                          }}
                          placeholder={column.key === "newCount" ? "Not Counted" : ""}
                          className="w-full min-w-[7rem] rounded border px-2 py-1"
                        />
                      </td>
                    ))}
                    <td className="px-2 py-2">
                      {mode === "bulk" && (
                        <button type="button" onClick={() => setRows((current) => current.filter((_, index) => index !== rowIndex))} className="text-xs text-red-700">Remove</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mode === "bulk" && (
            <button type="button" onClick={() => setRows((current) => [...current, emptyManualRow(section)])} className="mt-3 rounded border px-3 py-2 text-sm">Add row</button>
          )}
        </div>
        <div className="rounded border p-3">
          <p className="text-sm font-semibold">Product search</p>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                setPage(1);
                loadCatalog(1, query).catch((error) => setMessage(error.message));
              }
            }}
            placeholder="Name, SKU, BUSY code, or barcode"
            className="mt-2 w-full rounded border px-3 py-2 text-sm"
          />
          <button type="button" onClick={() => { setPage(1); loadCatalog(1, query).catch((error) => setMessage(error.message)); }} className="mt-2 rounded border px-3 py-1 text-xs">Search</button>
          <ul className="mt-3 max-h-64 space-y-2 overflow-auto text-sm">
            {(catalog.items || []).map((item) => (
              <li key={`${item.productId}:${item.variantId || 0}`}>
                <button
                  type="button"
                  onClick={() => setRows((current) => current.map((row, index) => (index === activeRow ? applyCatalogSelection(row, item) : row)))}
                  className="w-full rounded border px-2 py-2 text-left"
                >
                  {item.productName} · {item.itemCode} {item.variant ? `· ${item.variant}` : ""} · {item.inventoryUom || "UOM missing"}
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center gap-2 text-xs">
            <button type="button" disabled={page <= 1} onClick={() => { const next = page - 1; setPage(next); loadCatalog(next, query).catch((error) => setMessage(error.message)); }}>Prev</button>
            <span>Page {page} of {pageCount}</span>
            <button type="button" disabled={page >= pageCount} onClick={() => { const next = page + 1; setPage(next); loadCatalog(next, query).catch((error) => setMessage(error.message)); }}>Next</button>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => run(async () => {
          const saved = await saveManualEntryDraft(payload);
          setDraftVersion(saved.version || 0);
          setMessage(`Draft saved. Accepted ${saved.review?.accepted || 0}, rejected ${saved.review?.rejected || 0}, pending ${saved.review?.pending || 0}.`);
        })} className="rounded border px-3 py-2 text-sm">Save Draft</button>
        <button type="button" disabled={busy} onClick={() => run(async () => {
          const draft = await getManualEntryDraft(section);
          if (!draft?.rows?.length) throw new Error("No saved draft to resume");
          setRows(draft.rows);
          setContext((current) => ({ ...current, ...(draft.context || {}) }));
          setDraftVersion(draft.version || 0);
          setMessage("Draft resumed.");
        })} className="rounded border px-3 py-2 text-sm">Resume Later</button>
        <button type="button" disabled={busy} onClick={() => run(reviewEntry)} className="rounded border px-3 py-2 text-sm">Review Entry</button>
        {!postingSection && (
          <button type="button" disabled={busy} onClick={() => run(async () => {
            const next = review || await previewManualEntry(payload);
            setReview(next);
            if (next.rejected) throw new Error("Correct rejected rows before saving");
            if (!window.confirm(`Save ${next.accepted} accepted row(s)? This records workflow evidence and does not post operational stock.`)) return;
            const saved = await submitManualEntry({ ...payload, confirm: true, clientRequestId: `${section}-${Date.now()}` });
            setMessage(`Saved as ${saved.result?.kind || "workflow evidence"}. Actual stock posting remains off.`);
            onSaved?.(saved);
          })} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Review & Save All</button>
        )}
        {postingSection && (
          <>
            <button type="button" disabled={busy} onClick={() => run(async () => {
              const next = confirmation || await reviewEntry();
              if (next.validationErrors?.length) throw new Error("Correct validation errors before submitting");
              if (!window.confirm(`Submit ${next.accepted} accepted row(s) for approval? Stock is not posted yet.`)) return;
              const requestId = clientRequestId || `${section}-${Date.now()}`;
              setClientRequestId(requestId);
              const submitted = await submitPostingWorkflow({ ...payload, clientRequestId: requestId });
              setWorkflow(submitted);
              setMessage(submitted.duplicate
                ? `Duplicate submit ignored. Workflow ${submitted.workflowRef} is ${submitted.status}.`
                : `Submitted for approval as ${submitted.workflowRef}.`);
              await loadHistory();
            })} className="rounded border px-3 py-2 text-sm">Submit for Approval</button>
            {gates.canApprove && (
              <button type="button" disabled={busy || !workflow?.workflowRef} onClick={() => run(async () => {
                if (!window.confirm("Approve and post this inventory transaction? Posted records stay immutable except authorized reversal.")) return;
                const posted = await approvePostingWorkflow({ workflowRef: workflow.workflowRef });
                setWorkflow(posted);
                setMessage(posted.duplicate
                  ? `Duplicate post ignored. Transaction ${posted.postingIdentity} is already posted.`
                  : `Posted ${posted.postingIdentity}. Physical stock refreshed from the backend.`);
                await refreshStockBalances();
                await loadHistory();
                onSaved?.(posted);
              })} className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white">Approve & Post Stock</button>
            )}
            {gates.canApprove && (
              <button type="button" disabled={busy || !workflow?.workflowRef} onClick={() => run(async () => {
                const reason = window.prompt("Rejection reason");
                if (!reason) throw new Error("A rejection reason is required.");
                const rejected = await rejectPostingWorkflow({ workflowRef: workflow.workflowRef, reason });
                setWorkflow(rejected);
                setMessage(`Rejected ${rejected.workflowRef}.`);
                await loadHistory();
              })} className="rounded border px-3 py-2 text-sm">Reject with Reason</button>
            )}
          </>
        )}
      </div>

      {review && (
        <p className="mt-3 text-sm">
          Accepted {review.accepted} · Rejected {review.rejected} · Pending {review.pending}.
          {postingSection
            ? ` Isolated posting: ${gates.isolatedPostingEnabled ? "available after approval" : "off"}. Approval workflow production posting: ${gates.productionPostingEnabled ? "on" : "off"}.`
            : " Posting enabled: no."}
        </p>
      )}
      {confirmation?.confirmation?.length > 0 && (
        <div className="mt-4 overflow-x-auto rounded border p-3">
          <p className="text-sm font-semibold">Posting confirmation</p>
          <table className="mt-2 min-w-full text-left text-xs">
            <thead>
              <tr className="border-b">
                <th className="px-2 py-1">Product</th>
                <th className="px-2 py-1">SKU</th>
                <th className="px-2 py-1">Verified UOM</th>
                <th className="px-2 py-1">Current</th>
                <th className="px-2 py-1">Adjustment</th>
                <th className="px-2 py-1">Proposed</th>
                <th className="px-2 py-1">Source</th>
                <th className="px-2 py-1">Destination</th>
                <th className="px-2 py-1">Reserved</th>
                <th className="px-2 py-1">Available</th>
                <th className="px-2 py-1">Reason / reference</th>
              </tr>
            </thead>
            <tbody>
              {confirmation.confirmation.map((line) => (
                <tr key={`${line.rowNumber}-${line.sku}`} className="border-b">
                  <td className="px-2 py-1">{line.productName}{line.variantId ? ` · variant ${line.variantId}` : ""}</td>
                  <td className="px-2 py-1">{line.sku}</td>
                  <td className="px-2 py-1">{line.verifiedUom || "missing"}</td>
                  <td className="px-2 py-1">{stockLabel(line.currentStock)}</td>
                  <td className="px-2 py-1">{line.adjustmentQuantity}</td>
                  <td className="px-2 py-1">{stockLabel(line.proposedNewStock)}</td>
                  <td className="px-2 py-1">{line.sourceLocation || "—"}</td>
                  <td className="px-2 py-1">{line.destinationLocation || "—"}</td>
                  <td className="px-2 py-1">{stockLabel(line.reservedQuantity)}</td>
                  <td className="px-2 py-1">{stockLabel(line.availableQuantity)}</td>
                  <td className="px-2 py-1">{[line.reason, line.reference].filter(Boolean).join(" · ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(review?.rows?.some((row) => row.errors?.length) || confirmation?.validationErrors?.length) && (
        <ul className="mt-2 text-sm text-red-700">
          {(confirmation?.validationErrors || []).map((error) => <li key={error}>{error}</li>)}
          {(review?.rows || []).filter((row) => row.errors?.length).map((row) => (
            <li key={`row-${row.rowNumber}`}>Row {row.rowNumber}: {(row.errors || []).join("; ")}</li>
          ))}
        </ul>
      )}
      {workflow && (
        <p className="mt-3 text-sm">
          Workflow {workflow.workflowRef} · {workflow.status}
          {workflow.postingIdentity ? ` · posted ${workflow.postingIdentity}` : ""}
          {workflow.rejectReason ? ` · ${workflow.rejectReason}` : ""}
        </p>
      )}

      {postingSection && (
        <div className="mt-6 rounded border p-3">
          <p className="text-sm font-semibold">Stock transaction history</p>
          <div className="mt-3 grid gap-2 md:grid-cols-4">
            <input value={historyFilters.sku} onChange={(event) => setHistoryFilters((current) => ({ ...current, sku: event.target.value }))} placeholder="Product or SKU" className="rounded border px-2 py-1 text-sm" />
            <input value={historyFilters.busyCode} onChange={(event) => setHistoryFilters((current) => ({ ...current, busyCode: event.target.value }))} placeholder="BUSY code" className="rounded border px-2 py-1 text-sm" />
            <select value={historyFilters.location} onChange={(event) => setHistoryFilters((current) => ({ ...current, location: event.target.value }))} className="rounded border px-2 py-1 text-sm">
              <option value="">All locations</option>
              <option value="shop">Shop</option>
              <option value="warehouse">Warehouse</option>
            </select>
            <select value={historyFilters.transactionType} onChange={(event) => setHistoryFilters((current) => ({ ...current, transactionType: event.target.value }))} className="rounded border px-2 py-1 text-sm">
              <option value="">This section</option>
              {POSTING_WORKFLOW_SECTIONS.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <input value={historyFilters.staff} onChange={(event) => setHistoryFilters((current) => ({ ...current, staff: event.target.value }))} placeholder="Staff member" className="rounded border px-2 py-1 text-sm" />
            <select value={historyFilters.status} onChange={(event) => setHistoryFilters((current) => ({ ...current, status: event.target.value }))} className="rounded border px-2 py-1 text-sm">
              <option value="">All statuses</option>
              {["draft", "submitted", "approved", "posted", "rejected", "reversed"].map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <input type="date" value={historyFilters.dateFrom} onChange={(event) => setHistoryFilters((current) => ({ ...current, dateFrom: event.target.value }))} className="rounded border px-2 py-1 text-sm" />
            <input type="date" value={historyFilters.dateTo} onChange={(event) => setHistoryFilters((current) => ({ ...current, dateTo: event.target.value }))} className="rounded border px-2 py-1 text-sm" />
          </div>
          <button type="button" disabled={busy} onClick={() => run(loadHistory)} className="mt-2 rounded border px-3 py-1 text-xs">Search history</button>
          <ul className="mt-3 space-y-2 text-sm">
            {history.map((item) => (
              <li key={item.workflowRef} className="rounded border px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{item.section} · {item.status} · {item.staff || "staff"} · {String(item.submittedAt || "").slice(0, 19)}</span>
                  <span className="flex gap-2">
                    <button type="button" className="text-xs underline" onClick={() => run(async () => {
                      const record = await getPostedWorkflow(item.workflowRef);
                      setWorkflow(record);
                      setConfirmation({ confirmation: record.confirmation || [] });
                      setMessage(`Viewing ${record.workflowRef} (${record.status}). Posted records are immutable.`);
                    })}>View Posted Transaction</button>
                    {gates.canApprove && item.status === "posted" && (
                      <button type="button" className="text-xs text-red-700 underline" onClick={() => run(async () => {
                        const reason = window.prompt("Reversal reason");
                        if (!reason) throw new Error("A reversal reason is required.");
                        const reversed = await reversePostingWorkflow({ workflowRef: item.workflowRef, reason });
                        setWorkflow(reversed);
                        setMessage(`Reversed ${reversed.workflowRef}.`);
                        await refreshStockBalances();
                        await loadHistory();
                        onSaved?.(reversed);
                      })}>Authorized Reversal</button>
                    )}
                  </span>
                </div>
              </li>
            ))}
            {!history.length && <li className="text-xs text-gray-500">No matching workflow records.</li>}
          </ul>
        </div>
      )}
      {message && <p className="mt-3 text-sm text-gray-700">{message}</p>}
    </section>
  );
}
