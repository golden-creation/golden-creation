import React, { useEffect, useState } from "react";
import {
  bulkAssignPackagingEligibility,
  exportPackagingMeasurementWorkbook,
  getPackagingReadinessReport,
  importPackagingMeasurementWorkbook,
} from "../../lib/adminApi";
import { canManagePackagingUi } from "../../lib/packagingMasterUi";
import { downloadSampleWorkbook, readSpreadsheetRows, SPREADSHEET_ACCEPT } from "../../lib/spreadsheetImport";

export default function PackagingReadinessPanel({ admin }) {
  const canManage = canManagePackagingUi(admin);
  const [report, setReport] = useState(null);
  const [packagingId, setPackagingId] = useState("");
  const [preview, setPreview] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const [pendingImportRows, setPendingImportRows] = useState([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadReport = async () => {
    setError("");
    try {
      const next = await getPackagingReadinessReport();
      setReport(next);
    } catch (err) {
      setReport(null);
      setError(err?.message || "Packaging readiness report is unavailable.");
    }
  };

  useEffect(() => {
    loadReport();
  }, []);

  const downloadMeasurements = async () => {
    setError("");
    setMessage("");
    try {
      const exported = await exportPackagingMeasurementWorkbook();
      const headers = exported.headers || [];
      const rows = (exported.rows || []).map((row) => headers.map((header) => row[header] ?? ""));
      await downloadSampleWorkbook("golden-creation-staff-measurements.xlsx", headers, rows);
      setMessage(`Exported ${rows.length} incomplete measurement rows. Staff cells stay blank until measured.`);
    } catch (err) {
      setError(err?.message || "Measurement export failed.");
    }
  };

  const previewMeasurementFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setMessage("");
    try {
      const rows = await readSpreadsheetRows(file, { requiredAny: ["Product ID"] });
      const result = await importPackagingMeasurementWorkbook({ rows, confirm: false });
      setPendingImportRows(rows);
      setImportPreview(result);
      setMessage(
        result.ok
          ? `Preview only: ${(result.preview || []).filter((row) => !row.skipped).length} staff-measured rows are ready. Blank staff cells are skipped.`
          : "Measurement preview found problems. Catalog was not changed."
      );
    } catch (err) {
      setImportPreview(null);
      setPendingImportRows([]);
      setError(err?.message || "Measurement preview failed.");
    }
  };

  const confirmMeasurementImport = async () => {
    setError("");
    setMessage("");
    try {
      const result = await importPackagingMeasurementWorkbook({
        rows: pendingImportRows,
        confirm: true,
      });
      setImportPreview(result);
      setMessage(`Imported ${result.updated || 0} staff-measured rows. No measurements were invented.`);
      if (result.confirmed) await loadReport();
    } catch (err) {
      setError(err?.message || "Measurement import failed.");
    }
  };

  const runBulk = async (confirm) => {
    setError("");
    setMessage("");
    try {
      const result = await bulkAssignPackagingEligibility({
        packagingId,
        confirm,
      });
      setPreview(result);
      setMessage(
        confirm
          ? `Assigned ${result.assigned?.length || 0} fit-gated scopes. No measurements were invented.`
          : `Preview only: ${result.eligible?.length || 0} scopes fit this verified packaging within its stored quantity limit.`
      );
      if (confirm) await loadReport();
    } catch (err) {
      setError(err?.message || "Bulk assignment failed.");
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div>
        <h2 className="text-lg font-semibold">Measurement and assignment readiness</h2>
        <p className="text-sm text-gray-500">
          Reports use stored product and variant measurements only. Bulk assignment writes a default only when those measurements exist, the item physically fits the selected verified packaging, and the stored quantity capacity is at least one.
        </p>
      </div>
      {error ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
      {message ? <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p> : null}
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-lg border p-3">
          <p className="text-xs uppercase text-gray-500">Missing measurements</p>
          <p className="text-2xl font-semibold">{report?.missingMeasurements?.length ?? "—"}</p>
        </div>
        <div className="rounded-lg border p-3">
          <p className="text-xs uppercase text-gray-500">Missing assignments</p>
          <p className="text-2xl font-semibold">{report?.missingAssignments?.length ?? "—"}</p>
        </div>
        <div className="rounded-lg border p-3">
          <p className="text-xs uppercase text-gray-500">Fit-gated bulk candidates</p>
          <p className="text-2xl font-semibold">{report?.bulkEligible?.length ?? "—"}</p>
        </div>
      </div>
      {report?.missingMeasurements?.length ? (
        <ul className="max-h-40 overflow-auto text-sm text-gray-700">
          {report.missingMeasurements.slice(0, 20).map((row) => (
            <li key={`${row.productId}:${row.variantId || 0}`}>
              Product {row.productId}
              {row.variantId ? ` / variant ${row.variantId}` : ""}: {(row.missing || []).join(", ")}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={downloadMeasurements}>
          Export measurement workbook
        </button>
        {canManage ? (
          <>
            <label className="text-sm">
              Import staff measurements
              <input
                className="mt-1 block text-sm"
                type="file"
                accept={SPREADSHEET_ACCEPT}
                onChange={previewMeasurementFile}
              />
            </label>
            <button
              type="button"
              className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white"
              onClick={confirmMeasurementImport}
              disabled={!importPreview?.ok || !(importPreview.preview || []).some((row) => !row.skipped)}
            >
              Confirm staff measurement import
            </button>
          </>
        ) : (
          <p className="text-sm text-gray-500">Measurement import stays unavailable without shipping permission.</p>
        )}
      </div>
      {importPreview?.problems?.length ? (
        <ul className="max-h-32 overflow-auto text-sm text-red-700">
          {importPreview.problems.slice(0, 20).map((row) => (
            <li key={`${row.line}:${row.reason}`}>Line {row.line}: {row.reason}</li>
          ))}
        </ul>
      ) : null}
      {canManage ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">
            Verified packaging ID
            <input
              className="mt-1 block rounded-lg border p-2"
              value={packagingId}
              onChange={(event) => setPackagingId(event.target.value)}
            />
          </label>
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => runBulk(false)}>
            Preview fit-gated bulk assignment
          </button>
          <button
            type="button"
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white"
            onClick={() => runBulk(true)}
            disabled={!preview?.eligible?.length}
          >
            Confirm eligible assignments
          </button>
        </div>
      ) : (
        <p className="text-sm text-gray-500">Verification staff can read this report. Assignment stays unavailable without shipping permission.</p>
      )}
    </section>
  );
}
