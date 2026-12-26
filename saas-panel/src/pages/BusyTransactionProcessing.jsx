import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  approveBusyTransactionBatch,
  downloadBusyTransactionReport,
  getBusyTransactionHistory,
  inspectBusyTransactions,
  previewBusyTransactions,
  reverseBusyTransactionBatch,
  simulateBusyTransactionPosting,
  stageBusyTransactions,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const mappingFields = [
  ["date", "Date"],
  ["billNo", "Bill No"],
  ["particulars", "Particulars"],
  ["itemCode", "Item code"],
  ["itemDetails", "Item details"],
  ["materialCentre", "Material centre"],
  ["qty", "Quantity"],
  ["unit", "Unit"],
];

const STATUS_FILTERS = ["all", "new", "eligible", "duplicate", "already_accounted", "ambiguous", "rejected"];

export default function BusyTransactionProcessing({ view }) {
  const importType = view === "sales" ? "sales" : "purchase";
  const [file, setFile] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [worksheetName, setWorksheetName] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [batch, setBatch] = useState(null);
  const [history, setHistory] = useState([]);
  const [filter, setFilter] = useState("all");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");

  const loadHistory = useCallback(async () => {
    const response = await getBusyTransactionHistory({ importType });
    setHistory(response.history || []);
  }, [importType]);

  useEffect(() => {
    loadHistory().catch(() => setHistory([]));
  }, [loadHistory]);

  const selectedSheet = inspect?.worksheets?.find((sheet) => sheet.name === worksheetName);
  const headers = selectedSheet?.headerSuggestions?.find((item) => Number(item.headerRow) === Number(headerRow))?.headers || [];
  const rows = useMemo(() => {
    const source = preview?.transactions || batch?.transactions || [];
    if (filter === "all") return source;
    return source.filter((row) => row.status === filter);
  }, [preview, batch, filter]);

  const applySheetSuggestion = (sheet, nextHeaderRow) => {
    const suggestion = sheet?.headerSuggestions?.find((item) => Number(item.headerRow) === Number(nextHeaderRow))
      || sheet?.headerSuggestions?.find((item) => item.mapping?.itemCode)
      || sheet?.headerSuggestions?.[0];
    setHeaderRow(suggestion?.headerRow || nextHeaderRow || 1);
    setMapping(suggestion?.mapping || {});
  };

  const fields = { importType, worksheetName, headerRow, mapping };

  return (
    <div>
      <h1 className="text-2xl font-semibold">
        {importType === "sales" ? "Sales Register" : "Purchase Register"} Processing
      </h1>
      <p className="mt-2 text-sm text-gray-600">
        Excel is the active source. Future BUSY API records use the same transaction engine. Operational posting, scheduler, Google synchronization and website stock writes stay off. Website sales are matched only by authoritative order references and verified line identity.
      </p>
      <InventoryManualEntryGrid section={importType} onSaved={() => loadHistory().catch(() => {})} />

      <section className="mt-5 rounded bg-white p-4 shadow">
        <input
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={async (event) => {
            const next = event.target.files?.[0];
            if (!next) return;
            setBusy(true);
            try {
              const response = await inspectBusyTransactions(next);
              setFile(next);
              setInspect(response);
              setPreview(null);
              setBatch(null);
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
                {(inspect.worksheets || []).map((sheet) => (
                  <option key={sheet.name} value={sheet.name}>{sheet.name}</option>
                ))}
              </select>
            </label>
            <label className="text-sm">Header row
              <input
                type="number"
                min="1"
                value={headerRow}
                onChange={(event) => setHeaderRow(Number(event.target.value) || 1)}
                className="mt-1 w-full rounded border px-3 py-2"
              />
            </label>
            {mappingFields.map(([field, label]) => (
              <label key={field} className="text-sm">{label}
                <select
                  value={mapping[field] || ""}
                  onChange={(event) => setMapping({ ...mapping, [field]: event.target.value })}
                  className="mt-1 w-full rounded border px-3 py-2"
                >
                  <option value="">Not mapped</option>
                  {headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!file || busy}
            className="rounded bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-50"
            onClick={async () => {
              setBusy(true);
              try {
                const response = await previewBusyTransactions(file, fields);
                setPreview(response);
                setBatch(null);
                setMessage("Preview ready. Operational posting stays disabled.");
              } catch (error) {
                setMessage(error.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Preview
          </button>
          <button
            type="button"
            disabled={!file || busy}
            className="rounded bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-50"
            onClick={async () => {
              setBusy(true);
              try {
                const response = await stageBusyTransactions(file, fields);
                setBatch(response);
                setPreview(null);
                await loadHistory();
                setMessage("Batch staged as evidence only.");
              } catch (error) {
                setMessage(error.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Stage
          </button>
        </div>
        {message && <p className="mt-3 text-sm text-slate-700">{message}</p>}
      </section>

      {(preview || batch) && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Transaction review</h2>
            <select value={filter} onChange={(event) => setFilter(event.target.value)} className="rounded border px-3 py-2 text-sm">
              {STATUS_FILTERS.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </div>
          <p className="mt-2 text-sm text-gray-600">
            Source: {(preview || batch?.batch)?.source || "excel"}. Snapshot cutoff: {(preview || batch?.batch)?.snapshotDate || "Not approved"}.
            Counts: {JSON.stringify((preview || batch?.batch)?.counts || {})}
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th className="py-2 pr-3">Voucher</th>
                  <th className="py-2 pr-3">Item</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Sale source</th>
                  <th className="py-2 pr-3">Stock impact</th>
                  <th className="py-2 pr-3">Notes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.voucherIdentity}-${row.sourceRow}-${row.originalItemCode}`} className="border-b align-top">
                    <td className="py-2 pr-3">{row.voucherIdentity}<div className="text-xs text-gray-500">{row.transactionDate} · {row.voucherLineId || "line id missing"}</div></td>
                    <td className="py-2 pr-3">{row.originalItemCode}</td>
                    <td className="py-2 pr-3">{row.quantity} {row.uom}</td>
                    <td className="py-2 pr-3">{row.status}</td>
                    <td className="py-2 pr-3">{row.saleSource || "—"}{row.website?.websiteOrderNumber ? ` · ${row.website.websiteOrderNumber}` : ""}</td>
                    <td className="py-2 pr-3">{row.stockImpactPreview}</td>
                    <td className="py-2 pr-3">{(row.errors || []).join("; ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {batch?.batch?.id && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="rounded bg-emerald-700 px-3 py-2 text-sm text-white" onClick={async () => {
                try {
                  setBatch(await approveBusyTransactionBatch(batch.batch.id));
                  await loadHistory();
                  setMessage("Batch approved as evidence. Stock was not posted.");
                } catch (error) {
                  setMessage(error.message);
                }
              }}>Approve evidence</button>
              <button type="button" className="rounded bg-slate-700 px-3 py-2 text-sm text-white" onClick={async () => {
                try {
                  const simulation = await simulateBusyTransactionPosting(batch.batch.id);
                  setMessage(`Posting simulation complete. Posting enabled: ${simulation.postingEnabled}.`);
                } catch (error) {
                  setMessage(error.message);
                }
              }}>Simulate posting</button>
              <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reversal reason" className="rounded border px-3 py-2 text-sm" />
              <button type="button" className="rounded bg-amber-700 px-3 py-2 text-sm text-white" onClick={async () => {
                try {
                  setBatch(await reverseBusyTransactionBatch(batch.batch.id, reason));
                  await loadHistory();
                  setMessage("Batch reversed as evidence. Stock was not changed.");
                } catch (error) {
                  setMessage(error.message);
                }
              }}>Reverse</button>
              <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => downloadBusyTransactionReport(batch.batch.id)}>Download transactions</button>
              <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => downloadBusyTransactionReport(batch.batch.id, true)}>Download exceptions</button>
            </div>
          )}
        </section>
      )}

      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">History</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {history.map((item) => (
            <li key={item.id}>{item.createdAt} · {item.source} · {item.fileName} · {item.status}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
