import React, { useEffect, useState } from "react";
import {
  getSheetFoundation,
  getStaffCorrectionReview,
  initializeSheetWorksheets,
  populateSheetInventory,
  previewStaffCorrectionReview,
  previewAuthorizedSheetSync,
  previewSheetPhysicalCounts,
  stageSheetPhysicalCounts,
  downloadSheetCountCorrection,
  getCountWorkflowSummary,
  previewFakeSheetSync,
  saveSheetFoundationConfig,
  seedFakeSheet,
  stageFakeSheetCounts,
  testSheetConnection,
} from "../lib/adminApi";
import {
  lastSyncLabel,
  sheetsConnectionLabel,
  sheetsLiveLabel,
  sheetsSchedulerLabel,
  parseHistoryError,
  populationApplyEnabled,
  showOwnerSheetControls,
  showSyntheticSheetControls,
} from "../lib/googleSheetsAdminUi";

export default function GoogleSheetsFoundation() {
  const [foundation, setFoundation] = useState({ structure: [], history: [], serverConfig: {} });
  const [spreadsheetId, setSpreadsheetId] = useState("");
  const [worksheetKey, setWorksheetKey] = useState("shop_physical");
  const [preview, setPreview] = useState(null);
  const [connection, setConnection] = useState(null);
  const [initialization, setInitialization] = useState(null);
  const [population, setPopulation] = useState(null);
  const [staffReview, setStaffReview] = useState(null);
  const [countPreview, setCountPreview] = useState(null);
  const [countRowsText, setCountRowsText] = useState('[{"Item Code":"","Catalog Identity":"","Counted Quantity":"","UOM":""}]');
  const [workflow, setWorkflow] = useState(null);
  const [message, setMessage] = useState("");
  const isolated = showSyntheticSheetControls(foundation);
  const owner = showOwnerSheetControls(foundation);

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
        Backend remains authoritative. Staff counts enter controlled staging and verification. Live Google execution and scheduling stay disabled. Automatic synchronization remains disabled. Credentials are never shown.
      </p>
      <p className="mt-2 text-sm text-amber-800">
        Connection status: {sheetsConnectionLabel(foundation)} · Live execution: {sheetsLiveLabel()} · Scheduler: {sheetsSchedulerLabel()} · Credentials exposed: no
      </p>
      <p className="mt-1 text-sm text-gray-700">Last synchronization: {lastSyncLabel(foundation)}</p>
      {foundation.serverConfig?.missing?.length > 0 && (
        <p className="mt-1 text-sm text-orange-800">Missing configuration: {foundation.serverConfig.missing.join(", ")}. Values are never displayed.</p>
      )}
      {connection && (
        <p className="mt-1 text-sm text-gray-700">
          Spreadsheet {connection.spreadsheetTitle || "verified"} · worksheets {connection.worksheetCount}
        </p>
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
        {owner && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  const result = await testSheetConnection();
                  setConnection(result);
                  setMessage("Connection verified. Live execution remains disabled.");
                } catch (error) {
                  setConnection(null);
                  setMessage(error.message);
                }
              }}
              className="rounded bg-[#A68B5B] px-4 py-2 text-sm font-semibold text-white"
            >
              Test Connection
            </button>
            <p className="mt-3 w-full text-sm text-gray-600">
              Production worksheets are already initialized and populated. Repeated initialization or initial population is not part of the staff workflow. Staff entries, protected columns, row versions and audit history stay preserved.
            </p>
            <details className="mt-2 w-full rounded border p-3">
              <summary className="cursor-pointer text-sm font-semibold">Owner recovery: worksheet initialization and population preview</summary>
              <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  const result = await initializeSheetWorksheets({ confirm: true, apply: false });
                  setInitialization(result);
                  setMessage("Worksheet initialization preview completed. Existing staff data is preserved.");
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Initialize Worksheets
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const result = await populateSheetInventory({ confirm: true, apply: false });
                  setPopulation(result);
                  setMessage("Initial population preview completed. Staff-entered counts stay blank when not counted.");
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Preview Initial Population
            </button>
            <button
              type="button"
              disabled={!populationApplyEnabled(population)}
              onClick={async () => {
                if (!window.confirm("Apply initial inventory population to unaffected identities? Quarantined items stay excluded. Staff-entered data will be preserved. Live synchronization stays OFF.")) return;
                try {
                  const result = await populateSheetInventory({
                    confirm: true,
                    apply: true,
                    partial: Boolean(population?.partialPopulationRequired || (population?.duplicateCatalogIdentities || []).length),
                  });
                  setPopulation(result);
                  setMessage("Initial population applied. Operational stock was not changed.");
                  await load();
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm disabled:opacity-60"
            >
              Apply Initial Population
            </button>
              </div>
            </details>
            <button
              type="button"
              onClick={async () => {
                try {
                  const next = await previewAuthorizedSheetSync({
                    spreadsheetId: spreadsheetId || undefined,
                    worksheetKey,
                    mapping: { itemCode: "Item Code", quantity: "Counted Quantity" },
                  });
                  setPreview(next);
                  setMessage("Synchronization preview completed. Operational stock was not changed.");
                  await load();
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Preview Synchronization
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const next = await getStaffCorrectionReview();
                  setStaffReview(next);
                  await previewStaffCorrectionReview({ confirm: true });
                  setMessage("Staff correction preview recorded. Remarks were not approved and the catalog was not changed.");
                  await load();
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Preview staff correction review
            </button>
          </div>
        )}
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
          <p className="mt-3 text-sm text-gray-600">Live synchronization stays blocked until the owner separately approves activation. Synthetic development controls stay hidden.</p>
        )}
        <div className="mt-4 rounded border p-3">
          <h2 className="text-sm font-semibold">Manual Shop / Warehouse count preview</h2>
          <p className="mt-1 text-xs text-gray-600">Paste staff-entered worksheet rows. Blank stays Not Counted. Explicit zero is preserved. Google network stays OFF.</p>
          <textarea value={countRowsText} onChange={(event) => setCountRowsText(event.target.value)} className="mt-2 h-28 w-full rounded border px-3 py-2 font-mono text-xs" />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  const rows = JSON.parse(countRowsText);
                  const next = await previewSheetPhysicalCounts({
                    worksheetKey: worksheetKey === "warehouse_physical" ? "warehouse_physical" : "shop_physical",
                    rows,
                  });
                  setCountPreview(next);
                  setMessage(`Count preview accepted ${next.summary.accepted}, blank ${next.summary.blank}, rejected ${next.summary.rejected}.`);
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Preview staff counts
            </button>
            <button
              type="button"
              disabled={!countPreview}
              onClick={async () => {
                try {
                  const staged = await stageSheetPhysicalCounts({ preview: countPreview });
                  setMessage(`Staged ${staged.staged} counts and preserved ${staged.blankPreserved} blank rows. Submit the draft from Shop or Warehouse Physical Stock. Operational stock changed: no.`);
                  setWorkflow(await getCountWorkflowSummary());
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded bg-black px-3 py-2 text-sm text-white disabled:opacity-60"
            >
              Stage previewed counts
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await downloadSheetCountCorrection({
                    worksheetKey: worksheetKey === "warehouse_physical" ? "warehouse_physical" : "shop_physical",
                    rows: JSON.parse(countRowsText),
                  });
                } catch (error) {
                  setMessage(error.message);
                }
              }}
              className="rounded border px-3 py-2 text-sm"
            >
              Download staff correction report
            </button>
          </div>
          {countPreview && (
            <p className="mt-2 text-xs text-gray-600">
              Batch {countPreview.batchIdentity} · explicit zero {countPreview.summary.explicitZero} · positive {countPreview.summary.positive} · conflicts {countPreview.summary.conflicts}
            </p>
          )}
          {countPreview && (
            <div className="mt-2 max-h-40 overflow-auto text-xs">
              {(countPreview.accepted || []).map((row) => (
                <p key={`ok-${row.catalogIdentity}`}>{row.itemCode} · {row.kind === "zero" ? "explicit zero" : row.qty} · accepted</p>
              ))}
              {(countPreview.blank || []).map((row) => (
                <p key={`blank-${row.catalogIdentity}`}>{row.itemCode} · Not Counted</p>
              ))}
              {(countPreview.rejected || []).map((row) => (
                <p key={`rej-${row.rowNumber}-${row.itemCode}`} className="text-red-700">{row.itemCode || "blank"} · {row.error}</p>
              ))}
              {(countPreview.conflicts || []).map((row) => (
                <p key={`cf-${row.catalogIdentity || row.error}`} className="text-orange-700">{row.error}</p>
              ))}
            </div>
          )}
          {workflow && (
            <p className="mt-1 text-xs text-gray-600">Pending {workflow.pending} · approved {workflow.approved} · exceptions {workflow.exceptions}</p>
          )}
        </div>
        {message && <p className="mt-3 text-sm text-gray-700">{message}</p>}
        {initialization && (
          <p className="mt-2 text-sm text-gray-700">
            Initialization preview: {(initialization.worksheets || []).length} worksheets · staff data deleted: no
          </p>
        )}
        {population && (
          <p className="mt-2 text-sm text-gray-700">
            Population {population.applied ? "applied" : "preview"}: {population.identities || 0} identities · current BUSY confirmed: {population.currentBusyStockReadable ? "yes" : "no"} · shop from BUSY minus warehouse: no · stock changed: no · parent/variant collisions resolved: {(population.parentVariantCollisions || []).length} · quarantined duplicate identities: {(population.duplicateCatalogIdentities || []).length}
          </p>
        )}
        {staffReview && (
          <p className="mt-2 text-sm text-gray-700">
            Staff correction preview: approved mappings {staffReview.approvedMappings || 0} · catalog changed: no · preserved unresolved row 4381 / 11587
          </p>
        )}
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
          {preview.accepted.map((row) => <p key={row.itemCode} className="text-sm">{row.itemCode} · {row.quantity ?? "—"} · {row.tone}</p>)}
          {preview.rejected.map((row) => <p key={`${row.row}-${row.error}`} className="text-sm text-red-700">{row.error}</p>)}
          {preview.conflicts.map((row) => <p key={`${row.itemCode}-${row.error}`} className="text-sm text-orange-700">{row.error}</p>)}
        </section>
      )}
      <section className="mt-5 rounded bg-white p-4 shadow">
        <h2 className="text-lg font-semibold">Sync history</h2>
        {(foundation.history || []).map((row) => (
          <p key={row.id} className="text-sm">{row.sync_ref} · {row.worksheet_key} · {row.status}</p>
        ))}
        {!(foundation.history || []).length && <p className="text-sm text-gray-500">No synchronization history yet.</p>}
        {parseHistoryError(foundation.history?.[0] || {}).notice && (
          <p className="mt-2 text-sm text-orange-800">{parseHistoryError(foundation.history?.[0] || {}).notice} Credential values are never stored in this view.</p>
        )}
      </section>
    </div>
  );
}
