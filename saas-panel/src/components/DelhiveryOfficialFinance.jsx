import { useState } from "react";
import { previewDelhiveryOfficialBankReconciliation, previewDelhiveryOfficialFinance } from "../lib/adminApi";
import {
  EMPTY_REMITTANCE,
  EMPTY_ROW_FILTER,
  EMPTY_SESSION_FILTER,
  SESSION_COLUMNS,
  buildPreviewCsv,
  buildSessionCsv,
  filterPreviewRows,
  filterSessionPreviews,
  isNonZero,
  previewCell,
  previewExportName,
  previewRowsWithIssues,
  sessionDocumentRows,
  OFFICIAL_FINANCE_CONTROLS,
  REMITTANCE_FIELDS,
  canPreviewOfficial,
  collectSessionPreviews,
  combineFinanceReports,
  describeFinanceWarning,
  describeDuplicates,
  describeFilenames,
  describeFinanceErrors,
  describeRounding,
  financeLabel,
  financeReportGroups,
  invoiceTotalRows,
  previewColumns,
  remittanceFromPreview,
} from "../lib/delhiveryOfficialFinanceUi";

const ROW_LIMIT = 100;
const inputClass = "mt-1 block w-full rounded border px-2 py-1";
const filterClass = "rounded border px-2 py-1 text-sm";
const diffClass = (value) => (isNonZero(value) ? "font-medium text-amber-800" : "");

function downloadCsv(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FinanceCategoryReport({ report, title }) {
  const groups = financeReportGroups(report);
  if (!groups.length) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {report.officialStorageInstalled === false ? <p className="text-xs text-gray-500">Official finance storage is not installed, so VAS, official credit note and rounding totals stay at 0.00.</p> : null}
      {report.officialScopeNote ? <p className="text-xs text-gray-500">{report.officialScopeNote}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {groups.map((group) => (
          <div key={group.title} className="rounded border p-2 text-sm">
            <p className="font-medium">{group.title}</p>
            {group.note ? <p className="text-xs text-gray-500">{group.note}</p> : null}
            <dl>
              {group.rows.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-2"><dt className="text-gray-600">{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

function Facts({ items }) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
      {items.map(([label, value]) => (
        <div key={label} className="flex flex-wrap gap-2"><dt className="text-gray-500">{label}:</dt><dd className="break-all">{value ?? "Not supplied"}</dd></div>
      ))}
    </dl>
  );
}

function AwbList({ label, awbs }) {
  if (!awbs.length) return null;
  return <p className="break-words text-sm">{label}: {awbs.slice(0, ROW_LIMIT).join(", ")}{awbs.length > ROW_LIMIT ? ` and ${awbs.length - ROW_LIMIT} more` : ""}</p>;
}

function PreviewResult({ preview }) {
  const { kind, totals, awbMatch, note, walletOverlap, settlement, result, rows = [] } = preview;
  const isInvoice = kind === "domestic_invoice" || kind.endsWith("_vas");
  const [filter, setFilter] = useState(EMPTY_ROW_FILTER);
  const columns = previewColumns(kind);
  const shown = filterPreviewRows(previewRowsWithIssues(preview), filter);
  const pdfLines = preview.document?.pdf?.lines || [];
  const hasDifference = Boolean(preview.reconciliation?.differences);
  const rounding = preview.roundingDiscrepancies || [];
  const extraErrors = (preview.validationErrorCount || 0) - (preview.validationErrors || []).length;
  return (
    <div className="space-y-3" data-testid="official-finance-result">
      <p className={`text-sm font-medium ${preview.valid ? "text-emerald-800" : "text-red-700"}`}>
        {preview.valid ? "Validation passed." : `Validation failed with ${preview.validationErrorCount} error${preview.validationErrorCount === 1 ? "" : "s"}.`} {preview.rowCount} row{preview.rowCount === 1 ? "" : "s"}. Preview only, nothing was saved.
      </p>
      {(isInvoice || settlement) && preview.rowCount > rows.length ? <p className="text-sm text-red-700">{preview.rowCount - rows.length} rejected row{preview.rowCount - rows.length === 1 ? " is" : "s are"} left out of the totals and the table. See the validation errors.</p> : null}
      {extraErrors > 0 ? <p className="text-sm text-red-700">{extraErrors} more validation errors are not shown.</p> : null}
      {preview.warnings?.length ? (
        <ul className="list-disc pl-5 text-sm text-amber-800">{preview.warnings.map((w) => <li key={w.code}>{describeFinanceWarning(w)}</li>)}</ul>
      ) : null}

      {isInvoice ? (
        <>
          <Facts items={[["Invoice", preview.document.reference], ["Date", preview.document.date], ["Reconciliation", financeLabel(preview.reconciliation.status)]]} />
          {kind === "domestic_invoice" ? (
            <Facts items={[["Forward freight", totals.csv.freight], ["RTO freight", totals.csv.rto], ["DTO freight", totals.csv.reverse], ["Other charges", totals.csv.other],
              ...Object.entries(totals.csv.surcharges).map(([name, value]) => [name.replace("charge_", "Surcharge "), value])]} />
          ) : (
            <Facts items={[["VAS charge total", `${totals.csv.chargeVas} (${financeLabel(totals.csv.chargeVasBasis)})`], ["AWBs with multiple charges", String(preview.awbsWithMultipleCharges.length)]]} />
          )}
        </>
      ) : null}

      {note ? (
        <Facts items={[["Credit memo", note.memoNumber], ["Date", note.date], ["Type", note.documentTitle], ["Classification", financeLabel(note.classification)],
          ["Amount", note.amount], ["Reason", note.reason], ["Referenced document", note.referencedDocument || "Not stated"], ["Source", note.sourceReference || "Not stated"]]} />
      ) : null}

      {isInvoice || note ? (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th className="p-1">Totals</th>{isInvoice ? <th className="p-1">CSV</th> : null}<th className="p-1">GST rate</th><th className="p-1">PDF</th>{hasDifference ? <th className="p-1">PDF minus CSV</th> : null}</tr></thead>
            <tbody>
              {invoiceTotalRows(preview).map((row) => (
                <tr key={row.label} className="border-t"><td className="p-1">{row.label}</td>{isInvoice ? <td className="p-1">{row.csv}</td> : null}<td className="p-1">{row.rate ?? "—"}</td><td className="p-1">{row.pdf ?? "—"}</td>{hasDifference ? <td className={`p-1 ${diffClass(row.difference)}`}>{row.difference}</td> : null}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {pdfLines.length ? (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500">{["PDF item", "Description", "HSN/SAC", "Quantity", "Line total"].map((h) => <th key={h} className="p-1">{h}</th>)}</tr></thead>
            <tbody>
              {pdfLines.map((line, i) => (
                <tr key={i} className="border-t"><td className="p-1">{line.item}</td><td className="p-1">{line.description}</td><td className="p-1">{line.hsnSac || "—"}</td><td className="p-1">{line.quantity}</td><td className="p-1">{line.lineTotal}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {isInvoice ? (
        <div className="text-sm">
          <p className="font-medium">Rounding differences{preview.reconciliation.totalDifference != null ? `: PDF minus CSV total ${preview.reconciliation.totalDifference}` : ""}</p>
          {rounding.length ? (
            <>
              <ul className="list-disc pl-5 text-amber-800">{rounding.slice(0, ROW_LIMIT).map((item, i) => <li key={i}>{describeRounding(item)}</li>)}</ul>
              {rounding.length > ROW_LIMIT ? <p className="text-xs text-gray-500">{rounding.length - ROW_LIMIT} more differences are in the CSV export.</p> : null}
              <p className="text-xs text-gray-600">Provider amounts are kept as issued. Allowed rounding per GST component: {preview.reconciliation.allowance}.</p>
            </>
          ) : <p>{preview.reconciliation.status === "mismatch" ? "No rounding allowance applies. See the validation errors." : "None."}</p>}
        </div>
      ) : null}

      {walletOverlap ? (
        <div className="text-sm">
          <p className="font-medium">Wallet overlap: {financeLabel(walletOverlap.status)}</p>
          {walletOverlap.candidates.map((c) => (
            <p key={c.walletReference}>{c.walletReference} · {c.amount} · {c.transactionDate || "no date"} · AWB {c.awb || "none"}{c.notes ? ` · ${c.notes}` : ""} · Basis: {c.basis.map(financeLabel).join(", ")}</p>
          ))}
          {walletOverlap.finalMatch ? <p>Final match: {walletOverlap.finalMatch}</p> : null}
          {walletOverlap.candidates.length ? <p className="text-gray-600">The credit is counted once ({walletOverlap.recognizedCredit}). A final match needs verified identity.</p> : null}
        </div>
      ) : null}

      {settlement ? (
        <Facts items={[["Remittance", preview.metadata.remittanceId], ["Date", preview.metadata.remittanceDate], ["Transaction ID", preview.metadata.transactionId],
          ["Provider status", preview.metadata.providerStatus], ["Stated remittance amount", preview.metadata.amount], ["COD amount", totals.csv.codAmount], ["Amount payable", totals.csv.amountPayable], ["Deduction", totals.csv.deduction],
          ["Provider remittance", financeLabel(settlement.providerRemittanceStatus)], ["Bank verification", financeLabel(settlement.bankVerification)],
          ["Verified bank receipt", settlement.verifiedBankReceipt], ["COD settlement", financeLabel(settlement.settlementStatus)]]} />
      ) : null}

      {result ? (
        <>
          <Facts items={[["Remittance", preview.remittance.remittanceId], ["Transaction ID", preview.remittance.transactionId], ["Amount", preview.remittance.amount],
            ["Evidence", financeLabel(result.evidenceStatus)], ["Difference", result.difference ?? "—"], ["Verified bank receipt", result.verifiedBankReceipt],
            ["COD settlement", financeLabel(result.settlementStatus)]]} />
          {(result.errors || []).map((code) => <p key={code} className="text-sm text-amber-800">{code === "unmatched_bank_credit" ? "No bank credit has this transaction ID." : financeLabel(code)}</p>)}
          {preview.unmatchedBankCredits.map((c) => <p key={c.bankReference} className="text-sm">Unmatched bank credit: {c.bankReference} ({c.amount})</p>)}
        </>
      ) : null}

      {awbMatch ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">AWBs: {awbMatch.uniqueAwbs} unique, {awbMatch.matchedCount} matched, {awbMatch.unmatchedCount} unmatched</p>
          <AwbList label="Matched" awbs={awbMatch.matched} />
          <AwbList label="Unmatched" awbs={awbMatch.unmatched} />
          <AwbList label="Protected, review only" awbs={awbMatch.protected.map((p) => `${p.awb} (${p.code})`)} />
        </div>
      ) : null}

      <div className="text-sm">
        <p className={preview.duplicates.count ? "font-medium text-red-700" : "font-medium"}>Duplicate check: {describeDuplicates(preview.duplicates)}</p>
        {preview.duplicates.items.slice(0, ROW_LIMIT).map((d, i) => <p key={i} className="break-all">{d.row ? `Row ${d.row}: ` : ""}{d.identity} ({d.scope})</p>)}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {rows.length ? (
          <>
            <input className={filterClass} aria-label="Search preview rows" placeholder={result ? "Search reference" : "Search AWB, order, ID"} value={filter.search} onChange={(e) => setFilter({ ...filter, search: e.target.value })} />
            {awbMatch ? (
              <select className={filterClass} aria-label="Filter preview match" value={filter.match} onChange={(e) => setFilter({ ...filter, match: e.target.value })}>
                <option value="">All matches</option><option value="matched">Matched</option><option value="unmatched">Unmatched</option>
              </select>
            ) : null}
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={filter.issuesOnly} onChange={(e) => setFilter({ ...filter, issuesOnly: e.target.checked })} />Only rows with issues</label>
            <span className="text-xs text-gray-500">{shown.length} of {rows.length} rows. Totals cover the whole document.</span>
          </>
        ) : null}
        <button className="rounded-lg border px-3 py-1 text-sm" type="button" onClick={() => downloadCsv(previewExportName(preview), buildPreviewCsv(preview, shown))}>Export preview CSV</button>
      </div>

      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500">{columns.map(([label]) => <th key={label} className="whitespace-nowrap p-1">{label}</th>)}</tr></thead>
            <tbody>
              {shown.slice(0, ROW_LIMIT).map((row, i) => (
                <tr key={i} className="border-t">
                  {columns.map(([, key]) => (
                    <td key={key} className={`whitespace-nowrap p-1 ${key === "rowRounding" ? diffClass(row[key]) : key === "issues" && row.issues ? "text-amber-800" : ""}`}>{previewCell(row, key) ?? "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length ? <p className="text-sm text-gray-500">No rows match these filters.</p> : null}
          {shown.length > ROW_LIMIT ? <p className="text-xs text-gray-500">Showing the first {ROW_LIMIT} of {shown.length} rows. The CSV export includes all of them.</p> : null}
        </div>
      ) : null}

      <FinanceCategoryReport report={preview.report} title="Category report for this preview" />
    </div>
  );
}

export default function DelhiveryOfficialFinance({ enabled }) {
  const [kind, setKind] = useState(OFFICIAL_FINANCE_CONTROLS[0].kind);
  const [filesByKind, setFilesByKind] = useState({});
  const [stateByKind, setStateByKind] = useState({});
  const [history, setHistory] = useState([]);
  const [remittance, setRemittance] = useState(EMPTY_REMITTANCE);
  const [bank, setBank] = useState({ bankReference: "", amount: "", creditDate: "" });

  const control = OFFICIAL_FINANCE_CONTROLS.find((item) => item.kind === kind);
  const files = filesByKind[kind] || {};
  const state = stateByKind[kind] || {};
  const isBank = kind === "bank_reconciliation";
  const usesRemittance = isBank || kind === "cod_remittance";
  const [sessionFilter, setSessionFilter] = useState(EMPTY_SESSION_FILTER);
  const session = filterSessionPreviews(history, sessionFilter);
  const combined = combineFinanceReports(session);

  const setState = (target, next) => setStateByKind((all) => ({ ...all, [target]: next }));
  const clearResult = () => setState(kind, {});
  const changeRemittance = (key, value) => {
    setRemittance((current) => ({ ...current, [key]: value }));
    setStateByKind((all) => ({ ...all, cod_remittance: {}, bank_reconciliation: {} }));
  };

  const runPreview = async (event) => {
    event.preventDefault();
    const target = kind;
    const filename = describeFilenames(files);
    setState(target, { loading: true, filename });
    try {
      const preview = isBank
        ? await previewDelhiveryOfficialBankReconciliation({ remittance, bankCredits: Object.values(bank).some((v) => v.trim()) ? [bank] : [] })
        : await previewDelhiveryOfficialFinance(target, files, target === "cod_remittance" ? remittance : {});
      setState(target, { filename, preview, errors: describeFinanceErrors(preview) });
      setHistory((all) => collectSessionPreviews(all, preview));
      const carried = remittanceFromPreview(preview);
      if (carried) setRemittance(carried);
    } catch (error) {
      setState(target, { filename, errors: describeFinanceErrors(error) });
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <h3 className="font-semibold">Official Delhivery finance previews</h3>
      <p className="text-sm text-gray-500">Read-only checks of original Delhivery documents. Nothing is saved, posted or settled.</p>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Official finance previews">
        {OFFICIAL_FINANCE_CONTROLS.map((item) => (
          <button key={item.kind} type="button" role="tab" aria-selected={item.kind === kind} disabled={!enabled}
            className={`rounded-lg border px-3 py-2 text-sm ${item.kind === kind ? "bg-gray-900 text-white" : ""}`}
            onClick={() => setKind(item.kind)}>{item.label}</button>
        ))}
      </div>

      <form key={kind} className="space-y-3" onSubmit={runPreview} role="tabpanel" aria-label={control.label}>
        <div className="grid gap-3 sm:grid-cols-2">
          {control.files.map((slot) => (
            <label key={slot.key} className="block text-sm">
              {slot.label}{slot.required ? "" : " (optional)"}
              <input className="mt-1 block w-full text-sm" type="file" accept={slot.accept} disabled={!enabled || state.loading}
                onChange={(event) => {
                  const file = event.target.files?.[0] || null;
                  setFilesByKind((all) => ({ ...all, [kind]: { ...all[kind], [slot.key]: file } }));
                  clearResult();
                }} />
              {files[slot.key] ? <span className="block break-all text-xs text-gray-600">Selected: {files[slot.key].name}</span> : null}
            </label>
          ))}
        </div>
        {usesRemittance ? (
          <fieldset className="grid gap-3 sm:grid-cols-3" disabled={!enabled || state.loading}>
            <legend className="mb-1 text-sm text-gray-600">Remittance details from the Delhivery portal. Blank fields stay blank.</legend>
            {REMITTANCE_FIELDS.filter((f) => !isBank || f.key !== "providerStatus").map((f) => (
              <label key={f.key} className="block text-sm">{f.label}
                <input className={inputClass} type={f.type} value={remittance[f.key]} onChange={(e) => changeRemittance(f.key, e.target.value)} />
              </label>
            ))}
          </fieldset>
        ) : null}
        {isBank ? (
          <fieldset className="grid gap-3 sm:grid-cols-3" disabled={!enabled || state.loading}>
            <legend className="mb-1 text-sm text-gray-600">Credit seen on the bank statement. Leave blank if none has arrived.</legend>
            {[["bankReference", "Bank reference", "text"], ["amount", "Bank credit amount", "text"], ["creditDate", "Bank credit date", "date"]].map(([key, label, type]) => (
              <label key={key} className="block text-sm">{label}
                <input className={inputClass} type={type} value={bank[key]} onChange={(e) => { setBank({ ...bank, [key]: e.target.value }); clearResult(); }} />
              </label>
            ))}
          </fieldset>
        ) : null}
        <button className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50" type="submit" disabled={!enabled || state.loading || !canPreviewOfficial(control, files)}>
          {state.loading ? "Checking…" : `Preview ${control.label}`}
        </button>
      </form>

      <div aria-live="polite" className="space-y-2">
        {state.filename ? <p className="break-all text-sm">File: {state.filename}</p> : null}
        {state.loading ? <p className="text-sm text-gray-600">Checking {control.label}…</p> : null}
        {state.errors?.length ? (
          <ul role="alert" className="list-disc pl-5 text-sm text-red-700">{state.errors.map((message, i) => <li key={i}>{message}</li>)}</ul>
        ) : null}
        {state.preview ? <PreviewResult key={kind} preview={state.preview} /> : null}
      </div>

      {history.length ? (
        <div className="space-y-2 border-t pt-3" data-testid="official-finance-session">
          <h4 className="text-sm font-semibold">Valid previews in this session</h4>
          <div className="flex flex-wrap items-center gap-2">
            <select className={filterClass} aria-label="Filter session document type" value={sessionFilter.kind} onChange={(e) => setSessionFilter({ ...sessionFilter, kind: e.target.value })}>
              <option value="">All document types</option>
              {OFFICIAL_FINANCE_CONTROLS.filter((item) => item.kind !== "bank_reconciliation").map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)}
            </select>
            <label className="flex items-center gap-1 text-sm">From<input className={filterClass} type="date" aria-label="Session documents from" value={sessionFilter.from} onChange={(e) => setSessionFilter({ ...sessionFilter, from: e.target.value })} /></label>
            <label className="flex items-center gap-1 text-sm">To<input className={filterClass} type="date" aria-label="Session documents to" value={sessionFilter.to} onChange={(e) => setSessionFilter({ ...sessionFilter, to: e.target.value })} /></label>
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={sessionFilter.issuesOnly} onChange={(e) => setSessionFilter({ ...sessionFilter, issuesOnly: e.target.checked })} />Only with rounding, warnings or unmatched AWBs</label>
            <button className="rounded-lg border px-3 py-1 text-sm disabled:opacity-50" type="button" disabled={!session.length} onClick={() => downloadCsv("delhivery-finance-session.csv", buildSessionCsv(session))}>Export session CSV</button>
            <button className="rounded-lg border px-3 py-1 text-sm" type="button" onClick={() => { setHistory([]); setSessionFilter(EMPTY_SESSION_FILTER); }}>Clear combined report</button>
          </div>
          {combined ? (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead><tr className="text-left text-gray-500">{SESSION_COLUMNS.map(([label]) => <th key={label} className="whitespace-nowrap p-1">{label}</th>)}</tr></thead>
                  <tbody>
                    {sessionDocumentRows(session).map((row) => (
                      <tr key={row.key} className="border-t">
                        {SESSION_COLUMNS.map(([, key]) => <td key={key} className={`whitespace-nowrap p-1 ${key === "difference" ? diffClass(row[key]) : ""}`}>{row[key] ?? "—"}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <FinanceCategoryReport report={combined} title={`Combined report for ${combined.documents} valid preview${combined.documents === 1 ? "" : "s"} in this session`} />
            </>
          ) : <p className="text-sm text-gray-500">No previews match these filters.{sessionFilter.from || sessionFilter.to ? " Documents without a date are left out of a date range." : ""}</p>}
        </div>
      ) : null}
    </div>
  );
}
