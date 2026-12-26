import React, { useEffect, useState } from "react";
import {
  confirmBusyStockWorkbook,
  downloadBusyStockCorrection,
  getBusyItemMaps,
  getBusyMappingProfiles,
  getBusyStockImportDetail,
  getBusyStockImportHistory,
  inspectBusyStockWorkbook,
  previewBusyStockWorkbook,
  saveBusyItemMap,
  saveBusyMappingProfile,
  previewVerifiedBusySnapshot,
  stageVerifiedBusySnapshot,
  getVerifiedBusySnapshotHistory,
  getVerifiedBusySnapshot,
  approveVerifiedBusySnapshot,
  downloadVerifiedBusySnapshotReport,
} from "../lib/adminApi";
import InventoryManualEntryGrid from "../components/InventoryManualEntryGrid";

const PAGE_SIZE = 50;

const mappingFields = [
  ["itemCode", "Item code"],
  ["itemName", "Item name"],
  ["openingQty", "Opening quantity"],
  ["closingQty", "Closing quantity"],
  ["uom", "Inventory UOM"],
  ["snapshotDate", "Snapshot date"],
];

export default function BusyStockImport() {
  const [file, setFile] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [worksheetName, setWorksheetName] = useState("");
  const [headerRow, setHeaderRow] = useState(2);
  const [mapping, setMapping] = useState({});
  const [snapshotDate, setSnapshotDate] = useState("2026-12-21");
  const [preview, setPreview] = useState(null);
  const [history, setHistory] = useState([]);
  const [detail, setDetail] = useState(null);
  const [profiles, setProfiles] = useState([]);
  const [maps, setMaps] = useState([]);
  const [profileName, setProfileName] = useState("");
  const [mapForm, setMapForm] = useState({ itemCode: "", productSku: "", variantSku: "", inventoryUom: "" });
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [rowFilter, setRowFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [verifiedPreview, setVerifiedPreview] = useState(null);
  const [verifiedHistory, setVerifiedHistory] = useState([]);
  const [verifiedDetail, setVerifiedDetail] = useState(null);

  const loadHistory = async () => {
    try {
      const [historyResponse, profileResponse, mapResponse] = await Promise.all([
        getBusyStockImportHistory(),
        getBusyMappingProfiles(),
        getBusyItemMaps(),
      ]);
      setHistory(historyResponse.history || []);
      setProfiles(profileResponse.profiles || []);
      setMaps(mapResponse.maps || []);
      const verifiedResponse = await getVerifiedBusySnapshotHistory().catch(() => ({ history: [] }));
      setVerifiedHistory(verifiedResponse.history || []);
    } catch (error) {
      setMessage(error.message || "Unable to load import history");
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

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
      <h1 className="text-2xl font-semibold">BUSY Stock Import</h1>
      <p className="mt-2 text-sm text-gray-600">
        Configurable column mapping only. Genuine BUSY Stock Status uses Cl. Qty as combined Main Store book stock. Synthetic fixtures are development files. Genuine workbooks stay preview-only. Confirming a synthetic snapshot writes BUSY book stock only. Manual book-stock entry is stored separately and does not overwrite an authoritative BUSY snapshot.
      </p>
      <InventoryManualEntryGrid section="busy-import" />
      {inspect?.syntheticFixture && (
        <p className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Synthetic/test workbook. Do not treat this as a genuine BUSY export.</p>
      )}
      {inspect?.worksheets?.some((sheet) => sheet.genuineStockStatusFormat) && (
        <p className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Genuine BUSY Stock Status detected. Preview only. Combined Main Store book stock is not shop or warehouse physical stock.</p>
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
              const response = await inspectBusyStockWorkbook(next);
              setFile(next);
              setInspect(response);
              setPreview(null);
              const first = response.worksheets?.[0];
              setWorksheetName(first?.name || "");
              applySheetSuggestion(first, first?.detectedHeaderRow || 2);
              if (first?.reportPeriod?.snapshotDate) setSnapshotDate(first.reportPeriod.snapshotDate);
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
                {inspect.worksheets.map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name}</option>)}
              </select>
            </label>
            <label className="text-sm">Header row
              <input
                type="number"
                min="1"
                value={headerRow}
                onChange={(event) => {
                  const nextRow = event.target.value;
                  setHeaderRow(nextRow);
                  applySheetSuggestion(selectedSheet, nextRow);
                  setPreview(null);
                }}
                className="mt-1 w-full rounded border px-3 py-2"
              />
            </label>
            <label className="text-sm">Snapshot date
              <input type="date" value={snapshotDate} onChange={(event) => { setSnapshotDate(event.target.value); setPreview(null); }} className="mt-1 w-full rounded border px-3 py-2" />
            </label>
          </div>
        )}
        {inspect && (
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {mappingFields.map(([field, label]) => (
              <label key={field} className="text-sm">{label}
                <select value={mapping[field] || ""} onChange={(event) => { setMapping((current) => ({ ...current, [field]: event.target.value })); setPreview(null); }} className="mt-1 w-full rounded border px-3 py-2">
                  <option value="">Not mapped</option>
                  {headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
        {inspect && (
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <label className="text-sm">Mapping profile
              <input value={profileName} onChange={(event) => setProfileName(event.target.value)} className="mt-1 rounded border px-3 py-2" />
            </label>
            <button
              type="button"
              className="rounded bg-white px-4 py-2 text-sm shadow"
              onClick={async () => {
                try {
                  await saveBusyMappingProfile({ profileName, worksheetName, headerRow, mapping });
                  await loadHistory();
                  setMessage(`Saved mapping profile ${profileName}`);
                } catch (error) {
                  setMessage(error.message || "Unable to save mapping profile");
                }
              }}
            >
              Save mapping profile
            </button>
            <select
              className="rounded border px-3 py-2 text-sm"
              defaultValue=""
              onChange={(event) => {
                const profile = profiles.find((item) => String(item.id) === event.target.value);
                if (!profile) return;
                const parsed = typeof profile.mapping_json === "string" ? JSON.parse(profile.mapping_json) : profile.mapping_json;
                setWorksheetName(profile.worksheet_name || worksheetName);
                setHeaderRow(profile.header_row || headerRow);
                setMapping(parsed || {});
                setPreview(null);
              }}
            >
              <option value="">Load mapping profile</option>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.profile_name}</option>)}
            </select>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!file || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const response = await previewBusyStockWorkbook(file, { worksheetName, headerRow, mapping, snapshotDate });
                setPreview(response);
                setPage(1);
                setMessage(`Preview ready: ${response.summary.accepted} accepted, ${response.summary.rejected} rejected`);
              } catch (error) {
                setMessage(error.message || "Unable to preview workbook");
              } finally {
                setBusy(false);
              }
            }}
            className="rounded bg-[#A68B5B] px-4 py-2 text-sm text-white disabled:opacity-50"
          >
            Preview rows
          </button>
          {preview && (
            <>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await downloadBusyStockCorrection(file, {
                      worksheetName,
                      headerRow,
                      mapping,
                      snapshotDate,
                      fileSha256: preview.fileSha256,
                      semanticSha256: preview.semanticSha256,
                      acceptedCount: preview.summary?.accepted,
                      rejectedCount: preview.summary?.rejected,
                      previewToken: preview.previewToken,
                    });
                    setMessage("Correction workbook downloaded");
                  } catch (error) {
                    setMessage(error.message || "Unable to download correction workbook");
                  }
                }}
                className="rounded bg-white px-4 py-2 text-sm shadow"
              >
                Download correction workbook
              </button>
              <button
                type="button"
                disabled={busy || !preview.summary.accepted || preview.genuineWorkbookPreviewOnly}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const response = await confirmBusyStockWorkbook(file, { previewToken: preview.previewToken, fileSha256: preview.fileSha256 });
                    setMessage(`Snapshot ${response.snapshotId} confirmed. Website and physical stock were not changed.`);
                    await loadHistory();
                  } catch (error) {
                    setMessage(error.message || "Unable to confirm snapshot");
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-50"
              >
                Confirm valid snapshot
              </button>
            </>
          )}
        </div>
      </section>

      {message && <p className="mt-4 rounded border border-[#D6BE8C] bg-[#FFF9E6] p-3 text-sm text-[#6E4D13]">{message}</p>}

      {preview && (
        <section className="mt-4 overflow-x-auto rounded bg-white shadow">
          <div className="border-b px-4 py-3 text-sm">
            Total {preview.summary.totalRows} · Accepted {preview.summary.accepted} · Rejected {preview.summary.rejected} · Unmatched {preview.summary.unmatched} · Duplicate {preview.summary.duplicate} · Ambiguous {preview.summary.ambiguous}
          </div>
          <div className="flex flex-wrap gap-2 px-4 py-3">
            <input value={rowFilter} onChange={(event) => { setRowFilter(event.target.value); setPage(1); }} placeholder="Filter item code, name, or error" className="rounded border px-3 py-2 text-sm" />
            <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }} className="rounded border px-3 py-2 text-sm">
              <option value="">All match states</option>
              <option value="mapped">Mapped</option>
              <option value="unmatched">Unmatched</option>
              <option value="ambiguous">Ambiguous</option>
              <option value="invalid">Invalid</option>
            </select>
          </div>
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-gray-50 text-left text-gray-500">
              <tr>
                <th className="p-3">Row</th>
                <th>Item code</th>
                <th>Name</th>
                <th>Opening</th>
                <th>Closing</th>
                <th>UOM</th>
                <th>Status</th>
                <th>Errors</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows
                .filter((row) => {
                  if (statusFilter && row.matchStatus !== statusFilter) return false;
                  const query = rowFilter.trim().toLowerCase();
                  if (!query) return true;
                  return `${row.itemCode} ${row.itemName} ${(row.errors || []).join(" ")}`.toLowerCase().includes(query);
                })
                .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
                .map((row) => (
                <tr key={`${row.rowNumber}-${row.itemCode}`} className="border-t">
                  <td className="p-3">{row.rowNumber}</td>
                  <td className="font-mono text-xs">{row.itemCode}</td>
                  <td>{row.itemName}</td>
                  <td>{row.openingQty ?? "Missing"}</td>
                  <td>{row.closingQty ?? "Missing"}</td>
                  <td>{row.uom || "Missing"}</td>
                  <td>{row.matchStatus}</td>
                  <td>{(row.errors || []).join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex gap-2 px-4 py-3">
            <button type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} className="rounded border px-3 py-2 text-sm">Previous</button>
            <span className="px-2 py-2 text-sm">Page {page}</span>
            <button type="button" onClick={() => setPage((current) => current + 1)} className="rounded border px-3 py-2 text-sm">Next</button>
          </div>
        </section>
      )}

      <section className="mt-4 rounded bg-white p-4 shadow">
        <h2 className="font-semibold">Unit mapping review</h2>
        <p className="mt-1 text-sm text-gray-600">Historical unit configuration is read-only. Use this when a BUSY item code differs from the website SKU. Matching never uses product name. Invalid or blocked conversions stay red and are not saved as verified mappings.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <input placeholder="BUSY item code" value={mapForm.itemCode} onChange={(event) => setMapForm((current) => ({ ...current, itemCode: event.target.value }))} className="rounded border px-3 py-2 text-sm" />
          <input placeholder="Product SKU" value={mapForm.productSku} onChange={(event) => setMapForm((current) => ({ ...current, productSku: event.target.value }))} className="rounded border px-3 py-2 text-sm" />
          <input placeholder="Variant SKU optional" value={mapForm.variantSku} onChange={(event) => setMapForm((current) => ({ ...current, variantSku: event.target.value }))} className="rounded border px-3 py-2 text-sm" />
          <input placeholder="Inventory UOM" value={mapForm.inventoryUom} onChange={(event) => setMapForm((current) => ({ ...current, inventoryUom: event.target.value }))} className="rounded border px-3 py-2 text-sm" />
        </div>
        <button
          type="button"
          className="mt-3 rounded bg-white px-4 py-2 text-sm shadow"
          onClick={async () => {
            try {
              await saveBusyItemMap(mapForm);
              await loadHistory();
              setMessage(`Saved explicit map for ${mapForm.itemCode}`);
            } catch (error) {
              setMessage(error.message || "Unable to save item map");
            }
          }}
        >
          Save explicit mapping
        </button>
        <ul className="mt-3 space-y-1 text-sm">
          {maps.map((item) => <li key={item.id || `${item.item_code}-${item.product_id}`}>{item.item_code} → product {item.product_id}{item.variant_id ? ` / variant ${item.variant_id}` : ""} · {item.inventory_uom || "Not Configured"} · {item.mapping_status || "unverified"}</li>)}
        </ul>
      </section>

      <section className="mt-4 rounded bg-white shadow">
        <div className="border-b px-4 py-3 font-semibold">Import history</div>
        {history.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={async () => setDetail(await getBusyStockImportDetail(item.id))}
            className="block w-full border-b px-4 py-3 text-left text-sm"
          >
            #{item.id} {item.file_name || item.source_name} · {String(item.snapshot_date || item.effectiveCutoff || "").slice(0, 19)} · {item.status} · lines {item.row_count ?? item.accepted_count}
            {item.integrityException ? " · integrity exception" : ""}
            {item.excludedFromCurrentStock ? " · excluded from current stock" : ""}
            {item.coverageStatus ? ` · ${item.coverageStatus}` : ""}
            {Number(item.synthetic_fixture) ? " · SYNTHETIC" : ""}
          </button>
        ))}
        {!history.length && <p className="p-4 text-sm text-gray-500">No confirmed snapshots yet.</p>}
      </section>

      <section className="mt-6 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Verified BUSY snapshot approval</h2>
        <p className="mt-2 text-sm text-gray-600">
          Fresh Stock Status uploads are validated for cutoff, item code, closing quantity and inventory UOM. Conversion uses verified historical factors and never assumes factor 1. Historical snapshots stay preserved. Approval records evidence only and does not change operational stock.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded border px-3 py-2 text-sm"
            disabled={!file}
            onClick={async () => {
              try {
                const next = await previewVerifiedBusySnapshot(file, { worksheetName, headerRow, mapping, snapshotDate });
                setVerifiedPreview(next);
                setMessage("");
              } catch (error) {
                setMessage(error.message);
              }
            }}
          >
            Preview verified snapshot
          </button>
          <button
            type="button"
            className="rounded border px-3 py-2 text-sm"
            disabled={!file}
            onClick={async () => {
              try {
                const next = await stageVerifiedBusySnapshot(file, { worksheetName, headerRow, mapping, snapshotDate });
                setVerifiedDetail(next);
                setMessage("Snapshot staged. Current verified evidence still requires authorized approval.");
                await loadHistory();
              } catch (error) {
                setMessage(error.message);
              }
            }}
          >
            Stage snapshot
          </button>
          <button
            type="button"
            className="rounded border px-3 py-2 text-sm"
            onClick={() => downloadVerifiedBusySnapshotReport(verifiedDetail?.snapshot?.id).catch((error) => setMessage(error.message))}
          >
            Download verification report
          </button>
        </div>
        {verifiedPreview && (
          <p className="mt-3 text-sm text-gray-700">
            Cutoff {verifiedPreview.snapshotDate} · coverage {verifiedPreview.coverage} · accepted {verifiedPreview.summary?.accepted || 0} · rejected {verifiedPreview.summary?.rejected || 0} · missing conversions {verifiedPreview.blocking?.missingConversions || 0} · approval {verifiedPreview.approvalBlocked ? "blocked" : "available after staging"}
          </p>
        )}
        <ul className="mt-3 space-y-2 text-sm">
          {verifiedHistory.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              <button type="button" className="underline" onClick={() => getVerifiedBusySnapshot(item.id).then(setVerifiedDetail).catch((error) => setMessage(error.message))}>
                {item.snapshotRef}
              </button>
              <span>{item.snapshotDate} · {item.coverage} · {item.status}</span>
              {item.status === "busy_snapshot_staged" && (
                <button
                  type="button"
                  className="rounded border px-2 py-1 text-xs"
                  onClick={async () => {
                    try {
                      const next = await approveVerifiedBusySnapshot(item.id);
                      setVerifiedDetail(next);
                      setMessage("Snapshot approved as current verified BUSY evidence. Operational stock was not changed.");
                      await loadHistory();
                    } catch (error) {
                      setMessage(error.message);
                    }
                  }}
                >
                  Approve snapshot
                </button>
              )}
            </li>
          ))}
        </ul>
        {verifiedDetail?.audit?.length > 0 && (
          <p className="mt-3 text-xs text-gray-500">
            Audit: {verifiedDetail.audit.map((entry) => `${entry.action} ${entry.at || ""}`).join(" · ")}
          </p>
        )}
      </section>

      {detail && (
        <section className="mt-4 rounded bg-white p-4 shadow">
          <h2 className="font-semibold">Snapshot #{detail.snapshot.id} rejected and unmatched rows</h2>
          <ul className="mt-3 space-y-1 text-sm">
            {(detail.lines || []).filter((line) => line.match_status !== "mapped").map((line) => (
              <li key={line.id}>{line.item_code} · {line.match_status}</li>
            ))}
            {(detail.errors || []).map((error) => (
              <li key={`error-${error.id}`}>{error.item_code} · {error.error_message}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
