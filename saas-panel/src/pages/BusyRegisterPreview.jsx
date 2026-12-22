import React, { useEffect, useState } from "react";
import {
  confirmBusyRegisterWorkbook,
  downloadBusyRegisterCorrection,
  downloadBusyRegisterExport,
  getBusyRegisterHistory,
  inspectBusyRegisterWorkbook,
  previewBusyRegisterWorkbook,
} from "../lib/adminApi";

const mappingFields = [
  ["date", "Date"],
  ["billNo", "Bill No"],
  ["particulars", "Particulars"],
  ["itemCode", "Item code"],
  ["itemDetails", "Item details"],
  ["materialCentre", "Material centre"],
  ["qty", "Quantity"],
  ["unit", "Unit"],
  ["alternateUnit", "Alternate unit"],
  ["itemAmount", "Item amount"],
  ["billTotal", "Bill total"],
  ["barcode", "Bar code"],
];

const importTypeByView = {
  purchase: "purchase",
  sales: "sales",
  "delivery-challan": "delivery_challan",
};

const PAGE_SIZE = 50;

export default function BusyRegisterPreview({ view }) {
  const importType = importTypeByView[view] || "";
  const [file, setFile] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [worksheetName, setWorksheetName] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);
  const [party, setParty] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [reviewStatus, setReviewStatus] = useState("");
  const [page, setPage] = useState(1);
  const [lineFilter, setLineFilter] = useState("");

  const loadHistory = async () => {
    const response = await getBusyRegisterHistory({
      importType,
      party,
      dateFrom,
      dateTo,
      reviewStatus,
    });
    setHistory(response.history || []);
  };

  useEffect(() => {
    loadHistory().catch(() => setHistory([]));
  }, [importType]);

  const selectedSheet = inspect?.worksheets?.find((sheet) => sheet.name === worksheetName);
  const headers = selectedSheet?.headerSuggestions?.find((item) => Number(item.headerRow) === Number(headerRow))?.headers || [];

  const applySheetSuggestion = (sheet, nextHeaderRow) => {
    const suggestion = sheet?.headerSuggestions?.find((item) => Number(item.headerRow) === Number(nextHeaderRow))
      || sheet?.headerSuggestions?.find((item) => item.mapping?.itemCode)
      || sheet?.headerSuggestions?.[0];
    setHeaderRow(suggestion?.headerRow || nextHeaderRow || 1);
    setMapping(suggestion?.mapping || {});
  };

  return (
    <div>
      <h1 className="text-2xl font-semibold">
        {view === "purchase" ? "Purchase Register" : view === "sales" ? "Sales Register" : "Delivery Challan"} Preview
      </h1>
      <p className="mt-2 text-sm text-gray-600">
        Import type is explicit and is not inferred from the worksheet name. Synthetic fixtures can be confirmed into isolated staging tables. Operational stock posting stays disabled. Main Store is combined BUSY book stock and is not assigned to shop or warehouse.
      </p>
      {view === "delivery-challan" && (
        <p className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Delivery Challan stock impact stays pending until actual transaction samples and business rules are approved.
        </p>
      )}

      <section className="mt-5 rounded bg-white p-4 shadow">
        <input
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={async (event) => {
            const next = event.target.files?.[0];
            if (!next) return;
            setBusy(true);
            try {
              const response = await inspectBusyRegisterWorkbook(next);
              setFile(next);
              setInspect(response);
              setPreview(null);
              const firstUsable = response.worksheets?.find((sheet) => !sheet.incompleteFinancialSheet) || response.worksheets?.[0];
              setWorksheetName(firstUsable?.name || "");
              applySheetSuggestion(firstUsable, 1);
              setMessage("");
            } catch (error) {
              setMessage(error.message || "Unable to inspect workbook");
            } finally {
              setBusy(false);
            }
          }}
        />
        {inspect && (
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <label className="text-sm">Worksheet
              <select
                value={worksheetName}
                onChange={(event) => {
                  const nextName = event.target.value;
                  setWorksheetName(nextName);
                  applySheetSuggestion(inspect.worksheets.find((sheet) => sheet.name === nextName), headerRow);
                  setPreview(null);
                }}
                className="mt-1 w-full rounded border px-3 py-2"
              >
                {inspect.worksheets.map((sheet) => (
                  <option key={sheet.name} value={sheet.name}>
                    {sheet.name}{sheet.incompleteFinancialSheet ? " · not a register" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">Header row
              <input
                type="number"
                min="1"
                value={headerRow}
                onChange={(event) => {
                  const next = Number(event.target.value) || 1;
                  setHeaderRow(next);
                  applySheetSuggestion(selectedSheet, next);
                }}
                className="mt-1 w-full rounded border px-3 py-2"
              />
            </label>
            <div className="text-sm">
              Import type
              <div className="mt-1 rounded border bg-gray-50 px-3 py-2">{importType}</div>
            </div>
          </div>
        )}
        {inspect && (
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {mappingFields.map(([field, label]) => (
              <label key={field} className="text-sm">{label}
                <select
                  value={mapping[field] || ""}
                  onChange={(event) => setMapping((current) => ({ ...current, [field]: event.target.value }))}
                  className="mt-1 w-full rounded border px-3 py-2"
                >
                  <option value="">Not mapped</option>
                  {headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
        <button
          type="button"
          disabled={busy || !file}
          onClick={async () => {
            setBusy(true);
            try {
              const response = await previewBusyRegisterWorkbook(file, {
                worksheetName,
                headerRow,
                mapping,
                importType,
              });
              setPreview(response);
              setPage(1);
              setMessage("");
            } catch (error) {
              setMessage(error.message || "Unable to preview register");
            } finally {
              setBusy(false);
            }
          }}
          className="mt-4 rounded bg-[#A68B5B] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          Preview register
        </button>
        {preview && (
          <div className="mt-3 flex flex-wrap gap-2">
            {preview.previewToken && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const confirmed = await confirmBusyRegisterWorkbook(file, {
                      previewToken: preview.previewToken,
                      fileSha256: preview.fileSha256,
                    });
                    setMessage(`Staged ${confirmed.itemCount} lines. Operational stock posting remains disabled.`);
                    await loadHistory();
                  } catch (error) {
                    setMessage(error.message || "Unable to confirm register staging");
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded border px-4 py-2 text-sm"
              >
                Confirm staging
              </button>
            )}
            <button
              type="button"
              onClick={() => downloadBusyRegisterCorrection(preview.previewToken, file, {
                worksheetName,
                headerRow,
                mapping,
                importType,
                fileSha256: preview.fileSha256,
                itemCount: preview.itemCount,
                matchingSha256: preview.matchingSha256,
              }).catch((error) => setMessage(error.message))}
              className="rounded border px-4 py-2 text-sm"
            >
              Correction workbook
            </button>
          </div>
        )}
        {message && <p className={`mt-3 text-sm ${/Staged/.test(message) ? "text-green-700" : "text-red-700"}`}>{message}</p>}
      </section>

      {preview && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <p className="text-sm text-gray-700">
            {preview.billCount} bills · {preview.itemCount} item rows · posting disabled · {preview.stockImpact}
          </p>
          {preview.combinedBusyBookStockCentres?.length > 0 && (
            <p className="mt-2 text-sm text-amber-800">Combined BUSY book-stock centres: {preview.combinedBusyBookStockCentres.join(", ")}. Physical location requires separate evidence or authorized staff selection.</p>
          )}
          {preview.unresolvedMaterialCentres?.length > 0 && (
            <p className="mt-2 text-sm text-amber-800">Unresolved material centres: {preview.unresolvedMaterialCentres.join(", ")}</p>
          )}
          {preview.snapshotEndDate && (
            <p className="mt-2 text-sm text-gray-700">Snapshot boundary {preview.snapshotEndDate}: pre-snapshot {preview.snapshotBoundaryCounts?.pre_snapshot || 0}, same-day cut-off unknown {preview.snapshotBoundaryCounts?.same_day_cutoff_unknown || 0}, post-snapshot {preview.snapshotBoundaryCounts?.post_snapshot || 0}.</p>
          )}
          <p className="mt-2 text-sm text-gray-600">
            Movement preview only. Website orders already deducted stay at zero movement.
            {preview.unmatchedReviewCount ? ` ${preview.unmatchedReviewCount} lines need manual review.` : ""}
          </p>
          {preview.accountingVouchers && (
            <p className="mt-2 text-sm text-gray-700">
              Accounting voucher history is read-only.
              Schema {preview.accountingVouchers.schemaCompatible ? "verified" : "unverified"}.
              Records {preview.accountingVouchers.recordCount ?? 0}.
              Duplicate identities {(preview.accountingVouchers.duplicateIdentities || []).length}.
              Posting remains disabled.
            </p>
          )}
          {preview.lines.some((line) => line.reviewStatus === "manual_review_required") && (
            <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              Unmatched transaction review is required before any later posting. Website order identity that cannot be established stays in manual review.
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <input value={lineFilter} onChange={(event) => { setLineFilter(event.target.value); setPage(1); }} placeholder="Filter bill, item code, or review" className="rounded border px-3 py-2 text-sm" />
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th className="px-2 py-2">Row</th>
                  <th className="px-2 py-2">Date</th>
                  <th className="px-2 py-2">Bill</th>
                  <th className="px-2 py-2">Item code</th>
                  <th className="px-2 py-2">SKU match</th>
                  <th className="px-2 py-2">Qty</th>
                  <th className="px-2 py-2">Unit</th>
                  <th className="px-2 py-2">Mapped UOM</th>
                  {view === "sales" && <th className="px-2 py-2">Sale source</th>}
                  <th className="px-2 py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines
                  .filter((line) => {
                    const query = lineFilter.trim().toLowerCase();
                    if (!query) return true;
                    return `${line.billNo} ${line.itemCode} ${line.reviewStatus} ${(line.errors || []).join(" ")}`.toLowerCase().includes(query);
                  })
                  .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
                  .map((line) => (
                  <tr key={`${line.rowNumber}-${line.itemCode}`} className="border-b">
                    <td className="px-2 py-2">{line.rowNumber}</td>
                    <td className="px-2 py-2">{line.date || ""}</td>
                    <td className="px-2 py-2">{line.billNo}</td>
                    <td className="px-2 py-2">{line.itemCode}</td>
                    <td className="px-2 py-2">{line.matchStatus}</td>
                    <td className="px-2 py-2">{line.qty}</td>
                    <td className="px-2 py-2">{line.unit}</td>
                    <td className="px-2 py-2">{line.mappedUom || "Not mapped"}</td>
                    {view === "sales" && <td className="px-2 py-2">{line.saleSource || "Unverified"}</td>}
                    <td className="px-2 py-2">{line.errors?.length ? line.errors.join("; ") : `${line.reviewStatus === "manual_review_required" ? "Manual review required" : (line.reviewStatus || line.matchStatus)} · stock effect ${line.movementPreviewQty ?? "blocked"}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} className="rounded border px-3 py-2 text-sm">Previous</button>
            <span className="px-2 py-2 text-sm">Page {page}</span>
            <button type="button" onClick={() => setPage((current) => current + 1)} className="rounded border px-3 py-2 text-sm">Next</button>
          </div>
        </section>
      )}

      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">{view === "purchase" ? "Purchase history" : view === "sales" ? "Sales history" : "Delivery challan history"}</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <input value={party} onChange={(event) => setParty(event.target.value)} placeholder={view === "purchase" ? "Supplier" : "Customer"} className="rounded border px-3 py-2 text-sm" />
          <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="rounded border px-3 py-2 text-sm" />
          <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="rounded border px-3 py-2 text-sm" />
          <select value={reviewStatus} onChange={(event) => setReviewStatus(event.target.value)} className="rounded border px-3 py-2 text-sm">
            <option value="">All review states</option>
            <option value="staged">Staged</option>
            <option value="manual_review_required">Manual review required</option>
          </select>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => loadHistory().catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Apply filters</button>
          <button type="button" onClick={() => downloadBusyRegisterExport(importType).catch((error) => setMessage(error.message))} className="rounded border px-3 py-2 text-sm">Export Excel</button>
        </div>
        <div className="mt-3 max-h-64 overflow-auto text-sm">
          {history.map((row) => (
            <p key={`${row.batch_id}-${row.bill_id || row.id}`}>
              {row.historical
                ? `#${row.id || row.batch_id} · ${row.status || row.review_status} · hash ${row.fileSha256 || "unverified"} · staged ${row.stagedCount ?? row.item_count ?? "unverified"} · posting disabled`
                : `${row.bill_date} · ${row.bill_no} · ${row.particulars || "—"} · ${row.item_count} items · ${row.review_status}`}
            </p>
          ))}
          {!history.length && <p className="text-gray-500">No staged register bills yet.</p>}
        </div>
      </section>
    </div>
  );
}
