import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  activatePackagingMaster,
  deactivatePackagingEligibility,
  deactivatePackagingMaster,
  getPackagingMaster,
  listPackagingAuditLog,
  listPackagingEligibility,
  listPackagingMaster,
  listPackagingMeasurementHistory,
  removePackagingMaster,
  savePackagingMaster,
  submitPackagingMeasurements,
  unverifyPackagingMeasurements,
  upsertPackagingEligibility,
  verifyPackagingMeasurements,
} from "../../lib/adminApi";
import { getStoredAdmin } from "../../lib/api";
import {
  activateControlBlockedReason,
  deactivateControlBlockedReason,
  buildActivatePayload,
  buildCreateDraftPayload,
  buildEligibilityPayload,
  buildJsonSavePayload,
  buildMeasurementPayload,
  buildRowVersionPayload,
  buildVerifyPayload,
  canManagePackagingUi,
  canVerifyPackagingUi,
  createSubmissionGuard,
  emptyEligibilityForm,
  emptyPackagingDraftForm,
  isMysqlPackagingBackend,
  mapPackagingApiError,
  packagingOperationalState,
  packagingToForm,
  resolvePackagingBackend,
  shouldAllowHardDelete,
  shouldShowMysqlWorkflowControls,
  verifyControlBlockedReason,
} from "../../lib/packagingMasterUi";

function toneClass(tone) {
  if (tone === "green") return "bg-emerald-50 text-emerald-800 border-emerald-200";
  if (tone === "amber") return "bg-amber-50 text-amber-900 border-amber-200";
  if (tone === "red") return "bg-red-50 text-red-800 border-red-200";
  return "bg-slate-50 text-slate-700 border-slate-200";
}

function StatusBadge({ packaging, checkoutEligible }) {
  const state = packagingOperationalState({ ...packaging, checkoutEligible });
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${toneClass(state.tone)}`}>
      {state.label}
    </span>
  );
}

/**
 * Staff Packaging Master panel — dual-mode JSON (flag OFF) / MySQL workflow (flag ON).
 * mode="verify" hides manage writes for packaging_verify-only staff.
 */
export default function PackagingMasterPanel({ admin: adminProp = null, onNotice, mode = "full" } = {}) {
  const admin = useMemo(() => adminProp || getStoredAdmin() || {}, [adminProp]);
  const settingsMode = mode === "settings";
  const canManage = mode !== "verify" && canManagePackagingUi(admin);
  const canVerify = !settingsMode && canVerifyPackagingUi(admin);
  const verifyOnly = !settingsMode && (mode === "verify" || (canVerify && !canManagePackagingUi(admin)));

  const [backend, setBackend] = useState("json");
  const [items, setItems] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState(null);
  const [checkoutEligible, setCheckoutEligible] = useState(false);
  const [form, setForm] = useState(emptyPackagingDraftForm());
  const [eligibilityForm, setEligibilityForm] = useState(emptyEligibilityForm());
  const [eligibilityRows, setEligibilityRows] = useState([]);
  const [history, setHistory] = useState([]);
  const [audit, setAudit] = useState([]);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [modeNote, setModeNote] = useState("");
  const submitGuardRef = useRef(createSubmissionGuard());

  const mysqlMode = shouldShowMysqlWorkflowControls(backend);
  const allowDelete = shouldAllowHardDelete(backend) && canManage && !verifyOnly;

  const notify = useCallback(
    (text, { ok = false } = {}) => {
      if (ok) {
        setSuccess(text);
        setMessage("");
      } else {
        setMessage(text);
        setSuccess("");
      }
      if (typeof onNotice === "function") onNotice(text, { ok });
    },
    [onNotice]
  );

  const applyError = useCallback(
    (error, { action = "", reload } = {}) => {
      const mapped = mapPackagingApiError(error, { action });
      notify(mapped.message, { ok: false });
      return Boolean(mapped.reload || reload);
    },
    [notify]
  );

  const loadEligibility = useCallback(
    async (id) => {
      if (!id || !canManage) {
        setEligibilityRows([]);
        return [];
      }
      try {
        const result = await listPackagingEligibility(id);
        const rows = Array.isArray(result.items) ? result.items : [];
        setEligibilityRows(rows);
        return rows;
      } catch (error) {
        setEligibilityRows([]);
        const mapped = mapPackagingApiError(error, { action: "eligibility-list" });
        if (!mapped.mysqlUnavailable) notify(mapped.message);
        return [];
      }
    },
    [canManage, notify]
  );

  const loadList = useCallback(async () => {
    const result = await listPackagingMaster();
    const nextBackend = resolvePackagingBackend(result);
    setBackend(nextBackend);
    setItems(Array.isArray(result.items) ? result.items : []);
    setModeNote(
      nextBackend === "mysql"
        ? settingsMode
          ? "Common packaging is stored in MySQL. Hard delete is disabled; use deactivate. Checkout quotes do not require a box assignment."
          : verifyOnly
          ? "MySQL Packaging Master — verification workspace. Manage/eligibility controls are hidden without shipping manage permission."
          : "MySQL Packaging Master admin is active for this session response. Hard delete is disabled; use deactivate."
        : "JSON Packaging Master mode (MySQL admin flag OFF). Measure / verify / eligibility / history endpoints stay unavailable until the backend flag is enabled."
    );
    return result;
  }, [settingsMode, verifyOnly]);

  const loadDetail = useCallback(
    async (id, { preserveMessage = false } = {}) => {
      if (!id) {
        setDetail(null);
        setHistory([]);
        setAudit([]);
        setEligibilityRows([]);
        setCheckoutEligible(false);
        return null;
      }
      const result = await getPackagingMaster(id);
      const packaging = result.packaging || result;
      setDetail(packaging);
      setCheckoutEligible(Boolean(result.checkoutEligible));
      setForm(packagingToForm(packaging));
      if (result.backend) setBackend(resolvePackagingBackend(result));
      if (!preserveMessage) setMessage("");

      const effectiveBackend = result.backend || backend;
      if (isMysqlPackagingBackend(effectiveBackend)) {
        try {
          const [hist, aud] = await Promise.all([
            listPackagingMeasurementHistory(id),
            listPackagingAuditLog(id),
          ]);
          setHistory(Array.isArray(hist.items) ? hist.items : []);
          setAudit(Array.isArray(aud.items) ? aud.items : []);
        } catch (error) {
          setHistory([]);
          setAudit([]);
          const mapped = mapPackagingApiError(error, { action: "history/audit" });
          if (!mapped.mysqlUnavailable) notify(mapped.message);
        }
        if (canManage) await loadEligibility(id);
        else setEligibilityRows([]);
      } else {
        setHistory([]);
        setAudit([]);
        setEligibilityRows([]);
      }
      return packaging;
    },
    [backend, canManage, loadEligibility, notify]
  );

  useEffect(() => {
    setLoading(true);
    loadList()
      .catch((error) => applyError(error, { action: "list" }))
      .finally(() => setLoading(false));
  }, [loadList, applyError]);

  const selectItem = async (id) => {
    setSelectedId(id);
    setBusy(true);
    setLoading(true);
    try {
      await loadDetail(id);
    } catch (error) {
      applyError(error, { action: "detail" });
    } finally {
      setBusy(false);
      setLoading(false);
    }
  };

  const refreshSelected = async () => {
    await loadList();
    if (selectedId) await loadDetail(selectedId, { preserveMessage: true });
  };

  const run = async (actionName, fn) => {
    if (!canManage && actionName !== "verify" && actionName !== "unverify" && actionName !== "reload") {
      notify("Packaging manage permission required (shipping, or Super Admin / Technical Developer).");
      return;
    }
    if (!submitGuardRef.current.tryAcquire()) {
      notify("Please wait — a packaging request is already in progress.");
      return;
    }
    setBusy(true);
    setSuccess("");
    try {
      await fn();
      await refreshSelected();
    } catch (error) {
      const shouldReload = applyError(error, { action: actionName });
      if (shouldReload) {
        try {
          await refreshSelected();
        } catch {
          /* ignore secondary reload errors — no silent retry of the failed mutation */
        }
      }
    } finally {
      setBusy(false);
      submitGuardRef.current.release();
    }
  };

  const verifyBlocked = useMemo(
    () => verifyControlBlockedReason({ admin, packaging: detail }),
    [admin, detail]
  );
  const activateBlocked = useMemo(() => activateControlBlockedReason(detail || {}), [detail]);
  const deactivateBlocked = useMemo(() => deactivateControlBlockedReason(detail || {}), [detail]);

  const onCreateDraft = (event) => {
    event.preventDefault();
    if (!canManage) return;
    run("create", async () => {
      const payload = mysqlMode
        ? buildCreateDraftPayload(form)
        : buildJsonSavePayload(form, { canVerify });
      const result = await savePackagingMaster(payload);
      const id = result.packaging?.id || payload.id;
      setSelectedId(id);
      notify(`Saved packaging draft ${id}`, { ok: true });
      await loadDetail(id);
    });
  };

  const onSubmitMeasurements = (event) => {
    event.preventDefault();
    if (!canManage) return;
    if (!mysqlMode) {
      notify("Measurement submission requires MySQL Packaging Master admin (feature flag ON).");
      return;
    }
    if (!selectedId) {
      notify("Select a packaging record first.");
      return;
    }
    run("measure", async () => {
      await submitPackagingMeasurements(selectedId, buildMeasurementPayload(form, detail || {}));
      notify(`Measurements submitted for ${selectedId}. Verification is a separate step.`, { ok: true });
    });
  };

  const onJsonSave = (event) => {
    event.preventDefault();
    if (!canManage) return;
    run("json-save", async () => {
      const payload = buildJsonSavePayload(form, { canVerify });
      if (!canVerify && form.measurementStatus === "verified") {
        notify("Verified status was not applied — packaging_verify is required.");
      }
      const result = await savePackagingMaster(payload);
      const id = result.packaging?.id || payload.id;
      setSelectedId(id);
      notify(`Saved packaging ${id} (JSON mode)`, { ok: true });
    });
  };

  const onVerify = () => {
    if (verifyBlocked) {
      notify(verifyBlocked);
      return;
    }
    if (!mysqlMode) {
      notify("Dedicated verify endpoint is MySQL-only. In JSON mode use Save with measurement status (requires packaging_verify).");
      return;
    }
    run("verify", async () => {
      if (!canVerifyPackagingUi(admin)) {
        throw Object.assign(new Error("packaging_verify permission required"), {
          status: 403,
          code: "PACKAGING_VERIFY_DENIED",
        });
      }
      await verifyPackagingMeasurements(selectedId, buildVerifyPayload(detail || {}));
      notify(`Verified ${selectedId}`, { ok: true });
    });
  };

  const onUnverify = () => {
    if (!canVerify) {
      notify("Revoking verification requires explicit packaging_verify.");
      return;
    }
    if (!mysqlMode) {
      notify("Unverify endpoint is MySQL-only.");
      return;
    }
    run("unverify", async () => {
      await unverifyPackagingMeasurements(selectedId, buildRowVersionPayload(detail || {}));
      notify(`Verification revoked for ${selectedId}`, { ok: true });
    });
  };

  const onActivate = () => {
    if (!mysqlMode || !canManage) return;
    if (activateBlocked) {
      notify(activateBlocked);
      return;
    }
    run("activate", async () => {
      await activatePackagingMaster(selectedId, buildActivatePayload(detail || {}));
      notify(`Activated ${selectedId}`, { ok: true });
    });
  };

  const onDeactivate = () => {
    if (!mysqlMode || !canManage) return;
    if (deactivateBlocked) {
      notify(deactivateBlocked);
      return;
    }
    run("deactivate", async () => {
      await deactivatePackagingMaster(selectedId, buildRowVersionPayload(detail || {}));
      notify(`Deactivated ${selectedId}`, { ok: true });
    });
  };

  const onUpsertEligibility = (event) => {
    event.preventDefault();
    if (!mysqlMode || !canManage) {
      notify("Eligibility management requires MySQL Packaging Master admin and manage permission.");
      return;
    }
    run("eligibility", async () => {
      const payload = buildEligibilityPayload(selectedId, eligibilityForm);
      const result = await upsertPackagingEligibility(selectedId, payload);
      const elig = result.eligibility || result;
      if (elig.id != null) {
        setEligibilityForm((prev) => ({ ...prev, eligibilityId: String(elig.id) }));
      }
      notify("Eligibility saved", { ok: true });
      await loadEligibility(selectedId);
    });
  };

  const onDeactivateEligibility = (eligibilityId) => {
    if (!mysqlMode || !canManage) return;
    const eid = eligibilityId || eligibilityForm.eligibilityId;
    if (!eid) {
      notify("Select an eligibility mapping to deactivate.");
      return;
    }
    run("eligibility-deactivate", async () => {
      await deactivatePackagingEligibility(eid);
      notify(`Eligibility ${eid} deactivated`, { ok: true });
      await loadEligibility(selectedId);
    });
  };

  const onRemove = () => {
    if (!allowDelete) {
      notify("Hard delete is not supported in MySQL mode. Use Deactivate instead.");
      return;
    }
    const id = selectedId || form.id;
    if (!id) {
      notify("Select a packaging record to remove.");
      return;
    }
    run("remove", async () => {
      await removePackagingMaster(id);
      setSelectedId("");
      setDetail(null);
      setForm(emptyPackagingDraftForm());
      notify(`Removed packaging ${id} (JSON mode only)`, { ok: true });
    });
  };

  const onNewDraft = () => {
    if (!canManage) return;
    setSelectedId("");
    setDetail(null);
    setForm(emptyPackagingDraftForm());
    setHistory([]);
    setAudit([]);
    setEligibilityRows([]);
    setEligibilityForm(emptyEligibilityForm());
    setCheckoutEligible(false);
    setSuccess("");
    setMessage("");
  };

  return (
    <section className="space-y-4 rounded-xl border p-4" data-testid="packaging-master-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{settingsMode ? "Packaging configuration" : "Packaging Master"}</h2>
          <p className="text-sm text-gray-500">
            {settingsMode
              ? "Save complete box measurements, then activate packaging that is ready for automatic checkout selection."
              : verifyOnly
              ? "Approve or revoke measurements. Self-approval is blocked. Backend packaging_verify is mandatory."
              : "Measurement submission and verification are separate steps. Self-approval is blocked."}
          </p>
        </div>
        <div className="text-right text-xs text-gray-500">
          <p>
            Backend: <span className="font-semibold text-gray-800">{backend}</span>
          </p>
          <p>
            Manage: {canManage ? "yes" : "no"}
            {settingsMode ? "" : ` · Verify: ${canVerify ? "yes (packaging_verify)" : "no"}`}
            {verifyOnly ? " · verify-only" : ""}
          </p>
        </div>
      </div>

      {modeNote ? <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{modeNote}</p> : null}
      {loading ? <p className="text-sm text-gray-500" data-testid="packaging-loading">Loading packaging…</p> : null}
      {message ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{message}</p> : null}
      {success ? <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{success}</p> : null}

      <div className="flex flex-wrap gap-2">
        {canManage ? (
          <button type="button" className="rounded-lg border px-3 py-1.5 text-sm" disabled={busy} onClick={onNewDraft}>
            New draft
          </button>
        ) : null}
        <button
          type="button"
          className="rounded-lg border px-3 py-1.5 text-sm"
          disabled={busy}
          onClick={() => run("reload", async () => notify("Reloaded packaging list", { ok: true }))}
        >
          Reload
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Packaging list</h3>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`flex w-full flex-col gap-1 rounded-lg border p-3 text-left text-sm transition ${
                selectedId === item.id ? "border-black bg-slate-50" : "hover:bg-slate-50"
              }`}
              onClick={() => selectItem(item.id)}
            >
              <span className="font-medium">
                {item.id} — {item.name}
              </span>
              <span className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
                <StatusBadge packaging={item} />
                <span>
                  measure v{item.measurementVersion ?? "?"} · row v{item.rowVersion ?? item.row_version ?? "?"}
                </span>
              </span>
            </button>
          ))}
          {!loading && !items.length ? <p className="text-sm text-gray-500">No packaging definitions yet.</p> : null}
        </div>

        <div className="space-y-4">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            {selectedId ? `Detail · ${selectedId}` : canManage ? "Create / edit" : "Select a packaging record"}
          </h3>

          {detail ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <StatusBadge packaging={detail} checkoutEligible={checkoutEligible} />
              <span className="text-gray-600">
                measurement v{detail.measurementVersion} · row v{detail.rowVersion}
              </span>
              {checkoutEligible ? (
                <span className="text-emerald-700">Checkout eligible</span>
              ) : (
                <span className="text-amber-700">Not checkout eligible</span>
              )}
            </div>
          ) : null}

          {canManage ? (
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={mysqlMode && selectedId ? onSubmitMeasurements : mysqlMode ? onCreateDraft : onJsonSave}
            >
              {[
                ["id", "Packaging ID", !mysqlMode || !selectedId],
                ["name", "Name", true],
                ["innerLength", "Inner L", true],
                ["innerWidth", "Inner W", true],
                ["innerHeight", "Inner H", true],
                ["outerLength", "Outer L", true],
                ["outerWidth", "Outer W", true],
                ["outerHeight", "Outer H", true],
                ["emptyWeight", "Empty weight", true],
              ].map(([key, label, editable]) => (
                <label key={key} className="text-sm">
                  {label}
                  <input
                    className="mt-1 w-full rounded-lg border p-2"
                    value={form[key]}
                    disabled={!editable || (Boolean(selectedId) && key === "id") || busy}
                    onChange={(event) => setForm({ ...form, [key]: event.target.value })}
                  />
                </label>
              ))}
              <label className="text-sm">
                Dimension unit
                <input
                  className="mt-1 w-full rounded-lg border p-2"
                  value={form.dimensionUnit}
                  disabled={busy}
                  onChange={(event) => setForm({ ...form, dimensionUnit: event.target.value })}
                />
              </label>
              <label className="text-sm">
                Weight unit
                <input
                  className="mt-1 w-full rounded-lg border p-2"
                  value={form.weightUnit}
                  disabled={busy}
                  onChange={(event) => setForm({ ...form, weightUnit: event.target.value })}
                />
              </label>
              {!mysqlMode ? (
                <>
                  <label className="text-sm">
                    Status
                    <select
                      className="mt-1 w-full rounded-lg border p-2"
                      value={form.status}
                      disabled={busy}
                      onChange={(event) => setForm({ ...form, status: event.target.value })}
                    >
                      <option value="inactive">inactive</option>
                      <option value="active">active</option>
                    </select>
                  </label>
                  <label className="text-sm">
                    Measurement status
                    <select
                      className="mt-1 w-full rounded-lg border p-2"
                      value={form.measurementStatus}
                      disabled={busy}
                      onChange={(event) => setForm({ ...form, measurementStatus: event.target.value })}
                    >
                      <option value="incomplete">incomplete</option>
                      <option value="unverified">unverified</option>
                      <option value="verified" disabled={!canVerify}>
                        verified{!canVerify ? " (needs packaging_verify)" : ""}
                      </option>
                    </select>
                  </label>
                </>
              ) : (
                <label className="text-sm">
                  Expected row version
                  <input
                    className="mt-1 w-full rounded-lg border p-2"
                    value={form.expectedRowVersion}
                    disabled={busy}
                    onChange={(event) => setForm({ ...form, expectedRowVersion: event.target.value })}
                  />
                </label>
              )}
              <label className="text-sm sm:col-span-2">
                Notes
                <textarea
                  className="mt-1 w-full rounded-lg border p-2"
                  rows={2}
                  value={form.notes}
                  disabled={busy}
                  onChange={(event) => setForm({ ...form, notes: event.target.value })}
                />
              </label>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                {mysqlMode && !selectedId ? (
                  <button className="rounded-lg bg-black px-4 py-2 text-white" type="submit" disabled={busy}>
                    Create draft
                  </button>
                ) : null}
                {mysqlMode && selectedId ? (
                  <button className="rounded-lg bg-black px-4 py-2 text-white" type="submit" disabled={busy}>
                    Submit measurements
                  </button>
                ) : null}
                {!mysqlMode ? (
                  <button className="rounded-lg bg-black px-4 py-2 text-white" type="submit" disabled={busy}>
                    Save packaging
                  </button>
                ) : null}
              </div>
            </form>
          ) : null}

          {mysqlMode && selectedId && canManage ? (
            <div className="space-y-3 rounded-lg border border-dashed p-3">
              <h4 className="text-sm font-semibold">Workflow actions</h4>
              <p className="text-xs text-gray-500">
                {settingsMode
                  ? "Activation requires complete valid measurements for the current measurement version."
                  : "Activation requires complete valid measurements and independent verification of the current measurement version. Unverified packaging cannot be activated."}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded-lg border px-3 py-1.5 text-sm"
                  disabled={busy || Boolean(activateBlocked)}
                  title={activateBlocked || "Activate verified packaging"}
                  onClick={onActivate}
                >
                  Activate
                </button>
                <button
                  type="button"
                  className="rounded-lg border px-3 py-1.5 text-sm"
                  disabled={busy || Boolean(deactivateBlocked)}
                  title={deactivateBlocked || "Deactivate packaging"}
                  onClick={onDeactivate}
                >
                  Deactivate
                </button>
              </div>
              {activateBlocked ? <p className="text-xs text-amber-800">{activateBlocked}</p> : null}
              {deactivateBlocked ? <p className="text-xs text-amber-800">{deactivateBlocked}</p> : null}
            </div>
          ) : null}

          {!settingsMode && mysqlMode && selectedId && canVerify ? (
            <div className="space-y-3 rounded-lg border border-emerald-200 p-3">
              <h4 className="text-sm font-semibold">Verification</h4>
              <p className="text-xs text-gray-500">Requires explicit packaging_verify. Role names never grant approval.</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-emerald-600 px-3 py-1.5 text-sm text-emerald-800"
                  disabled={busy || Boolean(verifyBlocked)}
                  title={verifyBlocked || "Verify measurements"}
                  onClick={onVerify}
                >
                  Verify measurements
                </button>
                <button type="button" className="rounded-lg border px-3 py-1.5 text-sm" disabled={busy} onClick={onUnverify}>
                  Revoke verification
                </button>
              </div>
              {verifyBlocked ? <p className="text-xs text-amber-800">{verifyBlocked}</p> : null}
            </div>
          ) : null}

          {!settingsMode && !canVerify && mysqlMode && selectedId ? (
            <p className="text-xs text-amber-800">
              Verification controls hidden — session lacks explicit packaging_verify (Super Admin / Technical Developer alone is not enough).
            </p>
          ) : null}

          {!settingsMode && mysqlMode && selectedId && canManage ? (
            <div className="space-y-3 rounded-lg border p-3">
              <h4 className="text-sm font-semibold">Product / variant eligibility</h4>
              <ul className="space-y-2 text-sm">
                {eligibilityRows.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
                    <span>
                      #{row.id} · product {row.productId}
                      {row.variantId != null ? ` · variant ${row.variantId}` : " · product default"}
                      {" · "}
                      <span className={row.status === "active" ? "text-emerald-700" : "text-slate-500"}>{row.status}</span>
                      {row.isDefault ? " · default" : ""}
                    </span>
                    {row.status === "active" ? (
                      <button
                        type="button"
                        className="text-xs underline"
                        disabled={busy}
                        onClick={() => onDeactivateEligibility(row.id)}
                      >
                        Deactivate
                      </button>
                    ) : null}
                  </li>
                ))}
                {!eligibilityRows.length ? (
                  <li className="text-sm text-gray-500">No eligibility mappings for this packaging yet.</li>
                ) : null}
              </ul>
              <form className="grid gap-2 sm:grid-cols-2" onSubmit={onUpsertEligibility}>
                <label className="text-sm">
                  Product ID
                  <input
                    className="mt-1 w-full rounded-lg border p-2"
                    value={eligibilityForm.productId}
                    disabled={busy}
                    onChange={(event) => setEligibilityForm({ ...eligibilityForm, productId: event.target.value })}
                  />
                </label>
                <label className="text-sm">
                  Variant ID (optional)
                  <input
                    className="mt-1 w-full rounded-lg border p-2"
                    value={eligibilityForm.variantId}
                    disabled={busy}
                    onChange={(event) => setEligibilityForm({ ...eligibilityForm, variantId: event.target.value })}
                  />
                </label>
                <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
                  <button type="submit" className="rounded-lg border px-3 py-1.5 text-sm" disabled={busy}>
                    Save eligibility
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {allowDelete ? (
            <button type="button" className="text-sm text-red-700 underline" disabled={busy} onClick={onRemove}>
              Remove packaging (JSON mode only)
            </button>
          ) : mysqlMode && canManage ? (
            <p className="text-xs text-gray-500">Hard delete disabled in MySQL mode — use Deactivate.</p>
          ) : null}
        </div>
      </div>

      {mysqlMode && selectedId ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Measurement history (read-only)</h3>
            <ul className="max-h-64 space-y-2 overflow-auto text-sm">
              {history.map((row) => (
                <li key={row.id} className="rounded-lg border p-2">
                  <p className="font-medium">
                    v{row.measurementVersion} · {row.action} · {row.measurementStatus}
                  </p>
                  <p className="text-xs text-gray-500">
                    {row.actorName || row.actorAdminId} · {row.createdAt || ""}
                  </p>
                </li>
              ))}
              {!history.length ? <li className="text-sm text-gray-500">No history loaded.</li> : null}
            </ul>
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">Audit timeline (read-only)</h3>
            <ul className="max-h-64 space-y-2 overflow-auto text-sm">
              {audit.map((row) => (
                <li key={row.id} className="rounded-lg border p-2">
                  <p className="font-medium">
                    #{row.id} · {row.actionName}
                  </p>
                  <p className="text-xs text-gray-500">
                    actor {row.actorAdminId} · {row.createdAt || ""}
                  </p>
                </li>
              ))}
              {!audit.length ? <li className="text-sm text-gray-500">No audit entries loaded.</li> : null}
            </ul>
          </div>
        </div>
      ) : null}
    </section>
  );
}
