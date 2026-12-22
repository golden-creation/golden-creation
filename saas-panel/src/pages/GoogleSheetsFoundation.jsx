import React, { useEffect, useState } from "react";
import {
  getSheetFoundation,
  previewFakeSheetSync,
  saveSheetFoundationConfig,
  seedFakeSheet,
  stageFakeSheetCounts,
} from "../lib/adminApi";

export default function GoogleSheetsFoundation() {
  const [foundation, setFoundation] = useState({ structure: [], history: [], serverConfig: {} });
  const [spreadsheetId, setSpreadsheetId] = useState("");
  const [worksheetKey, setWorksheetKey] = useState("shop_physical");
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const isolated = Boolean(foundation.isolatedFakeControls);

  const load = async () => {
    setFoundation(await getSheetFoundation());
  };

  useEffect(() => {
    load().catch((error) => setMessage(error.message));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-semibold">Google Sheets</h1>
      <p className="mt-2 text-sm text-gray-600">
        Preparation only. Isolated fake transport is used for testing. Real service-account connectivity is not active. Backend remains authoritative. Live Google execution, scheduling, and credentials stay disabled. Historical inventory quantities stay unverified until current BUSY coverage and physical counts exist.
      </p>
      <p className="mt-2 text-sm text-amber-800">
        Server configuration: {foundation.serverConfig?.configured ? "present" : "pending owner setup"} · Live execution: off · Scheduler: off · Credentials exposed: no
      </p>
      {foundation.serverConfig?.missing?.length > 0 && (
        <p className="mt-1 text-sm text-orange-800">Missing configuration: {foundation.serverConfig.missing.join(", ")}. Values are never displayed.</p>
      )}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <div className="grid gap-3 md:grid-cols-3">
          <input
            value={spreadsheetId}
            onChange={(event) => setSpreadsheetId(event.target.value)}
            placeholder="Spreadsheet ID after owner setup"
            className="rounded border px-3 py-2 text-sm"
          />
          <select value={worksheetKey} onChange={(event) => setWorksheetKey(event.target.value)} className="rounded border px-3 py-2 text-sm">
            {(foundation.structure || []).map((sheet) => <option key={sheet.key} value={sheet.key}>{sheet.title}</option>)}
          </select>
          <button
            type="button"
            onClick={async () => {
              try {
                await saveSheetFoundationConfig({
                  spreadsheetId,
                  worksheetKey,
                  worksheetId: worksheetKey,
                  mapping: { itemCode: "Item Code", quantity: "Quantity" },
                });
                setMessage("Configuration saved. Live execution remains disabled.");
              } catch (error) {
                setMessage(error.message);
              }
            }}
            className="rounded border px-3 py-2 text-sm"
          >
            Save configuration
          </button>
        </div>
        {isolated && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  await seedFakeSheet({
                    spreadsheetId: spreadsheetId || "fake-gc-inventory",
                    worksheetId: worksheetKey,
                    worksheetKey,
                    rows: [
                      { "Item Code": "001242", Quantity: 2, UOM: "PCS" },
                      { "Item Code": "43UI-MATCH", Quantity: 4, UOM: "PCS" },
                    ],
                  });
                  const next = await previewFakeSheetSync({
                    spreadsheetId: spreadsheetId || "fake-gc-inventory",
                    worksheetKey,
                    worksheetId: worksheetKey,
                    mapping: { itemCode: "Item Code", quantity: "Quantity" },
                  });
                  setPreview(next);
                  setMessage("Isolated fake preview completed. No live Google API call was made.");
                  await load();
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white"
            >
              Preview isolated fake synchronization
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const staged = await stageFakeSheetCounts({
                    spreadsheetId: spreadsheetId || "fake-gc-inventory",
                    worksheetKey,
                    worksheetId: worksheetKey,
                    bucket: worksheetKey === "warehouse_physical" ? "warehouse" : "shop",
                    mapping: { itemCode: "Item Code", quantity: "Quantity" },
                  });
                  setMessage(`Staged ${staged.staged} count rows. Operational stock changed: no.`);
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Stage staff counts
            </button>
          </div>
        )}
        {!isolated && (
          <p className="mt-3 text-sm text-gray-600">Live synchronization stays blocked until the owner completes setup and separately approves activation.</p>
        )}
        {message && <p className="mt-3 text-sm text-gray-700">{message}</p>}
      </section>
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Proposed worksheets</h2>
        <div className="mt-3 grid gap-2 text-sm">
          {(foundation.structure || []).map((sheet) => (
            <p key={sheet.key}>{sheet.title} · {sheet.role === "staff_input_staging" ? "Staff count input" : "Reporting or controlled input"} · protected {sheet.protectedFields.join(", ")}</p>
          ))}
        </div>
        <p className="mt-3 text-sm text-gray-600">Green: verified matching stock · Orange: verified discrepancy · Red: missing or unresolved information.</p>
      </section>
      {preview && (
        <section className="mt-5 rounded bg-white p-4 shadow">
          <h2 className="text-lg font-semibold">Preview {preview.syncRef}</h2>
          <p className="text-sm">Accepted {preview.accepted.length} · rejected {preview.rejected.length} · conflicts {preview.conflicts.length}</p>
          {preview.accepted.map((row) => <p key={row.itemCode} className="text-sm">{row.itemCode} · {row.quantity ?? "—"}</p>)}
          {preview.rejected.map((row) => <p key={`${row.row}-${row.error}`} className="text-sm text-red-700">{row.error}</p>)}
        </section>
      )}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Sync history</h2>
        {(foundation.history || []).map((row) => (
          <p key={row.id} className="text-sm">{row.sync_ref} · {row.worksheet_key} · {row.status}</p>
        ))}
        {!(foundation.history || []).length && <p className="text-sm text-gray-500">No synchronization history yet.</p>}
      </section>
    </div>
  );
}
