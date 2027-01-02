import React, { useEffect, useRef, useState } from "react";
import DelhiveryOfficialFinance, { FinanceCategoryReport } from "../components/DelhiveryOfficialFinance";
import { calculateDelhiveryWeight, checkDelhiveryPins, getDelhiveryAudit, getDelhiveryStatus, listDelhiveryShipments, previewDelhiveryBooking, bookDelhiveryShipment, bookMockDelhiveryShipment, cancelDelhiveryShipment, listDelhiveryCancellations, listDelhiveryNdrActions, submitDelhiveryNdrAction, reconcileDelhiveryNdrAction, listReturnOperations, reconcileDelhiveryRto, recordRtoPhysicalReceipt, getAdminOrders, getAdminOrderDetail, getOrderPacking, saveOrderPacking, downloadDelhiveryLabel, openOfficialLabelBlob, listDelhiveryReconciliation, reviewDelhiveryReconciliation, previewDelhiveryLabels, previewDelhiveryManifest, previewDelhiveryPickup, submitDelhiveryPickup, listDelhiveryPickupRequests, previewDelhiveryPickupReconciliation, reconcileDelhiveryPickup, previewDelhiveryAccounts, previewDelhiveryLifecycle, listDelhiveryNotifications, retryDelhiveryNotification, previewDelhiveryPolicy, previewDelhiveryReturns, previewDelhiveryReverseBooking, bookDelhiveryReversePickup, previewDelhiveryTracking, quoteDelhiveryAdminShipping, reportDelhiveryExpenses, listCourierExpenses, saveCourierExpense, updateCourierExpense, saveDelhiveryManifest, listDelhiveryManifests, previewDelhiveryWalletImport, previewDelhiveryWalletReportUpload, listDelhiveryWalletTransactions, previewDelhiverySettlementImport, listDelhiveryCodReceivables, listDelhiverySettlementDiscrepancies, previewDelhiveryInvoiceImport, getDelhiveryFinanceDashboard, previewDelhiveryBankCreditMatch } from "../lib/adminApi";
import { API_BASE_URL, getAdminToken, getStoredAdmin } from "../lib/api";
import { readSpreadsheetRows, SPREADSHEET_ACCEPT } from "../lib/spreadsheetImport";
import {
  createDelhiveryPackingViewSession,
  describeAwbDisplay,
  describeBookingAuthorization,
  describeBookingStatus,
  canReconcileCourierAccounts,
  describeWalletReportUploadFeedback,
  describeBusyActionFeedback,
  describeHistoricalHold,
  describeNotificationCapabilities,
  describePickupReconciliationRow,
  describeReturnsLifecycleSection,
  describeRtoPhaseLabel,
  describeShippingEligibility,
  describeTrackingCapabilities,
  evaluateCancelShipmentUi,
  evaluateNdrActionUi,
  evaluateReverseBookingUi,
  emptyPackingForm,
  evaluateBookShipmentUi,
  evaluatePickupReconciliationUi,
  buildPickupRequestPayload,
  evaluateSubmitPickupUi,
  executeBookShipmentHandler,
  filterNotificationRows,
  formatIstTimestamp,
  isPackingSaveBlocked,
  mapPackingResponseToForm,
  mergeBookedPreview,
  packingFormsEqual,
  resolveReadOnlyOrderIdentity,
} from "../lib/delhiveryAdminUi";

function Value({ label, value }) {
  return <div className="rounded-lg border p-3"><p className="text-xs text-gray-500">{label}</p><p className="font-medium break-words">{value === undefined || value === null || value === "" ? "Unknown" : String(value)}</p></div>;
}

function ActionToolbar({ children }) {
  return <div className="overflow-x-auto"><div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">{children}</div></div>;
}

function trackingNeedsReconciliation(tracking = {}) {
  if (tracking.reconciliationRequired === true || tracking.reviewRequired === true) return true;
  const events = [...(Array.isArray(tracking.timeline) ? tracking.timeline : []), ...(Array.isArray(tracking.events) ? tracking.events : [])];
  let sawDelivered = false;
  for (const event of events) {
    const raw = String(event.rawStatus || event.status || "").trim().toLowerCase();
    const type = String(event.statusType || "").trim().toUpperCase();
    if (type === "DL" && (raw === "delivered" || raw === "shipment delivered" || raw === "delivered to consignee")) sawDelivered = true;
    if (sawDelivered && /(lost|damag|missing|undeliver|not delivered|ndr|rto|cancel)/.test(raw)) return true;
  }
  return false;
}

export default function DelhiveryManagement() {
  const [status, setStatus] = useState(null);
  const [message, setMessage] = useState("");
  const [pin, setPin] = useState("");
  const [service, setService] = useState(null);
  const [weightForm, setWeightForm] = useState({ weight: "", weightUnit: "g", quantity: 1, packagingWeight: "", length: "", width: "", height: "", unit: "cm" });
  const [weight, setWeight] = useState(null);
  const [quoteForm, setQuoteForm] = useState({ originPin: "", destinationPin: "", destinationState: "", mode: "surface", paymentMode: "prepaid", shipmentType: "forward", codDue: "", chargeableWeightGrams: "", customerShippingCharge: "" });
  const [quote, setQuote] = useState(null);
  const [audit, setAudit] = useState({ rows: [], total: 0, page: 1 });
  const [filters, setFilters] = useState({ q: "", issue: "" });
  const [previewOrder, setPreviewOrder] = useState("");
  const [bookingMode, setBookingMode] = useState("");
  const [preview, setPreview] = useState(null);
  const [shipmentQuery, setShipmentQuery] = useState({ q: "", status: "" });
  const [shipments, setShipments] = useState([]);
  const [documents, setDocuments] = useState(null);
  const [tracking, setTracking] = useState(null);
  const [selected, setSelected] = useState([]);
  const [manifests, setManifests] = useState([]);
  const [pickup, setPickup] = useState({ pickupDate: "", pickupTime: "", manifestReference: "" });
  const [pickupPreview, setPickupPreview] = useState(null);
  const [trackingPreview, setTrackingPreview] = useState(null);
  const [returnsPreview, setReturnsPreview] = useState(null);
  const [accountsPreview, setAccountsPreview] = useState(null);
  const [lifecyclePreview, setLifecyclePreview] = useState(null);
  const [notificationRows, setNotificationRows] = useState([]);
  const [notificationFilter, setNotificationFilter] = useState({ channel: "", status: "", q: "" });
  const [notificationMeta, setNotificationMeta] = useState(null);
  const [policyPreview, setPolicyPreview] = useState(null);
  const [expenseReport, setExpenseReport] = useState(null);
  const [expenseFilter, setExpenseFilter] = useState({ state: "", mode: "", awb: "", orderNumber: "" });
  const [expenseForm, setExpenseForm] = useState({ id: "", state: "", mode: "surface", paymentMode: "prepaid", estimated: "0.00", actual: "", customerShipping: "0.00", codHandling: "0.00", weightAdjustment: "0.00", fuel: "0.00", rto: "0.00", reverse: "0.00", gst: "0.00", awbNumber: "", orderNumber: "", invoiceReference: "", expenseDate: "" });
  const [expenseRows, setExpenseRows] = useState([]);
  const [walletRows, setWalletRows] = useState([]);
  const [walletPreview, setWalletPreview] = useState(null);
  const [walletReportUpload, setWalletReportUpload] = useState({ loading: false, filename: "", error: null, preview: null });
  const [codReceivableRows, setCodReceivableRows] = useState([]);
  const [settlementPreview, setSettlementPreview] = useState(null);
  const [discrepancyRows, setDiscrepancyRows] = useState([]);
  const [invoicePreview, setInvoicePreview] = useState(null);
  const [financeDashboard, setFinanceDashboard] = useState(null);
  const [financeFilter, setFinanceFilter] = useState({ settlementStatus: "", collectionStatus: "", paymentMode: "", awb: "", orderNumber: "" });
  const [bankMatchPreview, setBankMatchPreview] = useState(null);
  const [reconciliation, setReconciliation] = useState([]);
  const [pickupRequests, setPickupRequests] = useState([]);
  const [pickupPortalWorkflow, setPickupPortalWorkflow] = useState(null);
  const [pickupReconcileForm, setPickupReconcileForm] = useState({
    pickupRequestId: "",
    outcome: "unresolved_insufficient_evidence",
    evidenceType: "operator_attestation",
    evidenceRef: "",
    reason: "",
    authorizedReviewConfirmed: false,
  });
  const [pickupReconcilePreview, setPickupReconcilePreview] = useState(null);
  const [reverseForm, setReverseForm] = useState({ returnRequestId: "", orderNumber: "", orderItemId: "", quantity: "1", reason: "", confirm: false });
  const [reversePreview, setReversePreview] = useState(null);
  const [cancellationHistory, setCancellationHistory] = useState({ rows: [], schemaReady: false });
  const [ndrHistory, setNdrHistory] = useState({ rows: [], schemaReady: false });
  const [returnOperations, setReturnOperations] = useState({ schemaReady: false, rto: [] });
  const [ndrForm, setNdrForm] = useState({ action: "RE-ATTEMPT", confirm: false, reconcileId: "" });
  const [actionResult, setActionResult] = useState("");
  const [bookingFeedback, setBookingFeedback] = useState("");
  const [pending, setPending] = useState("");
  const [loading, setLoading] = useState("");
  const [orderView, setOrderView] = useState(null);
  const [packingView, setPackingView] = useState(null);
  const [packingForm, setPackingForm] = useState(() => emptyPackingForm());
  const [packingMeta, setPackingMeta] = useState({ hasSavedPacking: false, statusLabel: "", orderId: null, dirty: false });
  const shipmentsRef = useRef(shipments);
  const selectedRef = useRef(selected);
  const previewOrderRef = useRef(previewOrder);
  const packingSessionRef = useRef(null);
  if (!packingSessionRef.current) {
    packingSessionRef.current = createDelhiveryPackingViewSession({
      getTypedOrderNumber: () => previewOrderRef.current,
      getSelectedShipment: () => {
        const selectedId = selectedRef.current?.[0];
        if (selectedId == null) return null;
        return (shipmentsRef.current || []).find((item) => item.id === selectedId) || null;
      },
      listOrders: () => getAdminOrders("all"),
      loadOrderDetail: getAdminOrderDetail,
      loadPacking: getOrderPacking,
      applyOrder: (response) => {
        setOrderView(response?.order || response);
      },
      applyPacking: (response) => {
        const mapped = mapPackingResponseToForm(response);
        setPackingView(response);
        setPackingForm(mapped.form);
        setPackingMeta({
          hasSavedPacking: mapped.hasSavedPacking,
          statusLabel: mapped.statusLabel,
          orderId: mapped.orderId,
          dirty: false,
        });
      },
      clearPacking: () => {
        setPackingForm(emptyPackingForm());
        setPackingView(null);
        setPackingMeta({ hasSavedPacking: false, statusLabel: "", orderId: null, dirty: false });
      },
      clearOrder: () => setOrderView(null),
      clearPreviewAuthorization: () => setPreview(null),
      setViewPackingPending: (active) => {
        setPending((current) => {
          if (active) return current || "view-packing";
          return current === "view-packing" ? "" : current;
        });
      },
      setViewOrderPending: (active) => {
        setPending((current) => {
          if (active) return current || "view-order";
          return current === "view-order" ? "" : current;
        });
      },
    });
  }
  shipmentsRef.current = shipments;
  selectedRef.current = selected;
  previewOrderRef.current = previewOrder;
  const productionClosed = status?.productionBookingClosed !== false || status?.productionBookingPathOpen !== true;
  const allEligibleBookingEnabled = status?.allEligibleOrdersBookingEnabled === true;
  const singleOrderBookingEnabled = status?.singleOrderBookingEnabled === true;
  const blockedBookingOrderNumbers = Array.isArray(status?.blockedBookingOrderNumbers) ? status.blockedBookingOrderNumbers.map(String) : [];
  const previewOrderText = String(previewOrder || "").trim();
  const previewOrderBlocked = blockedBookingOrderNumbers.includes(previewOrderText);
  const previewOrderAuthorized = !previewOrderBlocked && (
    allEligibleBookingEnabled
      ? Boolean(previewOrderText)
      : (singleOrderBookingEnabled && previewOrderText === String(status?.authorizedBookingOrderNumber || ""))
  );
  const trackingCapabilities = describeTrackingCapabilities(status);
  const notificationCapabilities = describeNotificationCapabilities(status);
  const visibleNotifications = filterNotificationRows(notificationRows, notificationFilter);
  const bookingAuthorization = describeBookingAuthorization({ status, orderNumber: previewOrderText, preview });
  const shippingEligibility = describeShippingEligibility(preview);
  const bookShipmentUi = evaluateBookShipmentUi({
    productionClosed,
    previewOrderAuthorized,
    pending: Boolean(pending),
    authorization: bookingAuthorization,
    preview,
    selectedOrderNumber: previewOrderText,
    shippingMode: bookingMode,
    hasSavedPacking: packingMeta.hasSavedPacking === true,
  });
  const bookShipmentDisabled = bookShipmentUi.disabled === true;
  const workflow = status?.adminWorkflow;
  const selectedShipment = shipments.find((item) => item.id === selected[0]);
  const officialLabelReason = status?.labelExecutionEnabled !== true
    ? "Official label execution is disabled. Thermal 4R and A4 download, preview, print, and reprint stay unavailable."
    : !selectedShipment
      ? "Select a booked shipment with a persisted real AWB."
      : String(selectedShipment.awbNumber || "").startsWith("MOCK-")
        ? "A mock AWB cannot use the official Delhivery label path."
        : selectedShipment.bookingStatus !== "booked"
          ? "A confirmed booking with a persisted real AWB is required."
          : "";
  const trackingReason = status?.trackingExecutionEnabled !== true
    ? "Provider tracking execution is disabled. Stored status can be viewed without a provider refresh."
    : "";
  const officialLabelDisabled = Boolean(pending) || status?.labelExecutionEnabled !== true || !selectedShipment || String(selectedShipment.awbNumber || "").startsWith("MOCK-") || selectedShipment.bookingStatus !== "booked";
  const selectedPickupShipments = shipments.filter((item) => selected.includes(item.id));
  const submitPickupUi = evaluateSubmitPickupUi({
    pending: Boolean(pending),
    pickupExecutionEnabled: status?.pickupExecutionEnabled === true,
    pickupFacilityMatched: status?.pickupFacilityMatched,
    pickupDate: pickup.pickupDate,
    pickupTime: pickup.pickupTime,
    manifestReference: pickup.manifestReference,
    selectedShipments: selectedPickupShipments,
  });
  const submitPickupDisabled = submitPickupUi.disabled === true;
  const cancelShipmentUi = evaluateCancelShipmentUi({
    pending: Boolean(pending),
    shipment: selectedShipment,
    cancellationExecutionEnabled: status?.cancellationExecutionEnabled === true,
  });
  const ndrActionUi = evaluateNdrActionUi({
    pending: Boolean(pending),
    shipment: selectedShipment,
    ndrExecutionEnabled: status?.ndrExecutionEnabled === true,
    action: ndrForm.action,
    confirm: ndrForm.confirm,
  });
  const financeAccess = canReconcileCourierAccounts(getStoredAdmin());
  const walletReportFeedback = describeWalletReportUploadFeedback(walletReportUpload);
  const selectedHold = selectedPickupShipments.map((item) => describeHistoricalHold(item)).find((item) => item.held);
  const selectedPickupRequest = pickupRequests.find((row) => String(row.id) === String(pickupReconcileForm.pickupRequestId));
  const pickupReconcileUi = evaluatePickupReconciliationUi({
    pending: Boolean(pending),
    pickupReconciliationWriteEnabled: status?.pickupReconciliationWriteEnabled === true,
    requestStatus: selectedPickupRequest?.requestStatus
      || (pickupReconcileForm.pickupRequestId ? "reconciliation_required" : ""),
    outcome: pickupReconcileForm.outcome,
    evidenceType: pickupReconcileForm.evidenceType,
    evidenceRef: pickupReconcileForm.evidenceRef,
    reason: pickupReconcileForm.reason,
    protectedHold: selectedPickupRequest?.actions?.protectedHold === true,
    authorizedReconciliationTarget: selectedPickupRequest
      ? selectedPickupRequest.actions?.authorizedReconciliationTarget === true
      : true,
  });
  const packingSaveBlocked = isPackingSaveBlocked({
    pending,
    packingFrozen: packingView?.packingFrozen === true,
  });

  function clearPackingState() {
    setPackingForm(emptyPackingForm());
    setPackingView(null);
    setPackingMeta({ hasSavedPacking: false, statusLabel: "", orderId: null, dirty: false });
  }

  function applyPackingResponse(response) {
    const mapped = mapPackingResponseToForm(response);
    setPackingView(response);
    setPackingForm(mapped.form);
    setPackingMeta({
      hasSavedPacking: mapped.hasSavedPacking,
      statusLabel: mapped.statusLabel,
      orderId: mapped.orderId,
      dirty: false,
    });
  }

  async function loadAudit(page = 1, nextFilters = filters) {
    const result = await getDelhiveryAudit({ ...nextFilters, page, limit: 25 });
    setAudit(result);
  }

  useEffect(() => {
    getDelhiveryStatus().then(setStatus).catch((error) => setMessage(error.message));
    listDelhiveryCancellations().then(setCancellationHistory).catch(() => setCancellationHistory({ rows: [], schemaReady: false }));
    listDelhiveryNdrActions().then(setNdrHistory).catch(() => setNdrHistory({ rows: [], schemaReady: false }));
    listReturnOperations().then(setReturnOperations).catch(() => setReturnOperations({ schemaReady: false, rto: [] }));
    getDelhiveryAudit({ page: 1, limit: 25 }).then(setAudit).catch((error) => setMessage(error.message));
  }, []);

  useEffect(() => {
    // Invalidate outstanding loads and drop stale measurements when shipment selection changes.
    packingSessionRef.current?.invalidateOutstanding();
    packingSessionRef.current?.clearIdentityState?.();
    clearPackingState();
    setOrderView(null);
  }, [selected[0]]);

  useEffect(() => {
    // Typed order identity changed: drop packing/order preview authorization tied to the previous order.
    packingSessionRef.current?.invalidateOutstanding();
    clearPackingState();
    setOrderView(null);
    setPreview(null);
    setBookingFeedback("");
  }, [previewOrder]);

  useEffect(() => () => {
    packingSessionRef.current?.invalidateOutstanding();
  }, []);

  async function run(action, key = "") {
    if (key && pending) {
      const busy = describeBusyActionFeedback(pending, key);
      if (key === "book") setBookingFeedback(busy);
      else setMessage(busy);
      return;
    }
    if (key === "book") setBookingFeedback("Booking request in progress…");
    else setMessage("");
    if (key) setPending(key);
    else setLoading("Loading");
    try {
      await action();
    } catch (error) {
      const text = error.code ? `${error.code}: ${error.message || "Request failed"}` : (error.message || "Request failed");
      if (key === "book") setBookingFeedback(text);
      else setMessage(text);
      if (key === "preview-pickup" || key === "submit-pickup") setPickupPreview({ pickupError: text });
    } finally {
      if (key) setPending("");
      else setLoading("");
    }
  }

  async function downloadLabel(id, mock) {
    const result = await downloadDelhiveryLabel(id);
    if (result.kind !== "pdf" || result.mock !== true || mock !== true) throw new Error(result.code || "LABEL_UNAVAILABLE");
    const url = URL.createObjectURL(result.blob);
    const preview = window.open(url, "_blank", "noopener");
    if (!preview) {
      const link = document.createElement("a");
      link.href = url;
      link.download = `mock-label-${id}.pdf`;
      link.click();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    setActionResult("TEST ONLY label opened for print preview. This is not a Delhivery label.");
  }

  async function downloadOfficialLabel(id, size, action) {
    if (status?.labelExecutionEnabled !== true) throw Object.assign(new Error("Provider label execution is disabled."), { code: "LABEL_EXECUTION_DISABLED" });
    const result = await downloadDelhiveryLabel(id, { size, action });
    openOfficialLabelBlob(result, { id, size, action });
    setActionResult(action === "reprint" ? "Official Delhivery PDF label reopened. No new AWB was created." : "Official Delhivery PDF label opened from the authenticated admin endpoint.");
  }

  async function downloadManifest(id, reprint) {
    const response = await fetch(`${API_BASE_URL}/admin/delhivery/manifests/${id}/pdf${reprint ? "?reprint=1" : ""}`, { headers: { Authorization: `Bearer ${getAdminToken()}` } });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `internal-manifest-${id}.pdf`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function downloadExpenses() {
    const response = await fetch(`${API_BASE_URL}/admin/delhivery/expenses/export?state=${encodeURIComponent(expenseFilter.state)}&mode=${encodeURIComponent(expenseFilter.mode)}`, {
      headers: { Authorization: `Bearer ${getAdminToken()}` },
    });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "courier-expenses.xlsx";
    link.click();
    URL.revokeObjectURL(url);
  }
  async function downloadFinanceCsv(path, filename) {
    const response = await fetch(`${API_BASE_URL}${path}`, { headers: { Authorization: `Bearer ${getAdminToken()}` } });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }
  async function downloadAudit() {
    const response = await fetch(`${API_BASE_URL}/admin/delhivery/audit?format=csv&q=${encodeURIComponent(filters.q)}&issue=${encodeURIComponent(filters.issue)}`, {
      headers: { Authorization: `Bearer ${getAdminToken()}` },
    });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "shipping-weight-data-audit.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const row = service?.results?.[0];
  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Delhivery Management</h1>
        <p className="text-sm text-gray-500">Courier estimates only. Customer shipping charges and Porter are unchanged.</p>
      </div>
      {message ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p> : null}
      {loading ? <p className="text-sm text-gray-500">{loading}</p> : null}
      {pending ? <p className="text-sm text-gray-500">Action in progress. Repeated submission is blocked.</p> : null}
      <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">B107–B112 release candidate: manual Book Shipment is enabled for eligible genuine customer orders when the booking path is open. Automatic pickup, cancellation, NDR, reverse booking, finance persist, customer notifications, and live checkout shipping stay gated. Order 108 / pickup PU-1797419946890-1 remains on HOLD. Order 106 remains independently blocked.</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-sm">
        <Value label="Pickup execution" value={status?.pickupExecutionEnabled ? "ON" : "OFF"} />
        <Value label="Pickup source" value={status?.pickupSourceGateEnabled ? "ON" : "OFF"} />
        <Value label="Pickup runtime" value={status?.pickupRuntimeEnabled ? "ON" : "OFF"} />
        <Value label="Pickup kill-switch" value={status?.pickupGateClosed ? "CLOSED" : "clear"} />
        <Value label="Automatic pickup" value={status?.automaticPickupEnabled ? "ON" : "OFF"} />
        <Value label="Tracking scheduler" value={status?.trackingEnabled ? "runtime ON" : "runtime OFF"} />
        <Value label="Cancellation" value={status?.cancellationExecutionEnabled ? "ON" : "OFF"} />
        <Value label="Cancellation source" value={status?.cancellationSourceGateEnabled ? "ON" : "OFF"} />
        <Value label="Cancellation runtime" value={status?.cancellationRuntimeEnabled ? "ON" : "OFF"} />
        <Value label="Cancellation kill-switch" value={status?.cancellationGateClosed ? "CLOSED" : "clear"} />
        <Value label="NDR" value={status?.ndrExecutionEnabled ? "ON" : "OFF"} />
        <Value label="NDR source" value={status?.ndrSourceGateEnabled ? "ON" : "OFF"} />
        <Value label="NDR runtime" value={status?.ndrRuntimeEnabled ? "ON" : "OFF"} />
        <Value label="NDR kill-switch" value={status?.ndrGateClosed ? "CLOSED" : "clear"} />
        <Value label="Reverse pickup" value={status?.reverseExecutionEnabled ? "ON" : "OFF"} />
        <Value label="Reverse runtime" value={status?.reverseRuntimeEnabled ? "ON" : "OFF"} />
        <Value label="Reverse kill-switch" value={status?.reverseGateClosed ? "CLOSED" : "clear"} />
        <Value label="Checkout shipping" value={status?.checkoutShippingReadiness?.checkoutShippingLiveEnabled ? "ON" : "OFF"} />
        <Value label="Notifications" value="HOLD / OFF" />
      </div>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Shipment workflow</h2>
        <p className="text-sm text-gray-500">Manual booking uses the saved parcel measurements. Checkout quotes estimate weight and dimensions from stored product measurements. Checkout shipping, automatic booking, cancellation, and returns stay off.</p>
        <ol className="space-y-2 text-sm">
          {(workflow?.steps || []).map((step, index) => (
            <li key={step.id} className="rounded-lg border p-3">
              <p className="font-medium">{index + 1}. {step.label}</p>
              <p className={step.available ? "text-gray-700" : "text-amber-800"}>{step.available ? "Available" : "Unavailable"}{step.reason ? `. ${step.reason}` : ""}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">API configuration</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Value label="Integration" value={status ? (status.enabled ? "Enabled" : "Disabled") : "Loading"} />
          <Value label="Environment" value={status?.environment} />
          <Value label="Token" value={status?.tokenConfigured ? "Configured" : "Not configured"} />
          <Value label="Pickup location" value={status?.pickupConfigured ? "Configured" : "Not configured"} />
          <Value label="Volumetric divisor" value={status?.volumetricDivisorConfigured ? "Configured" : "Not configured"} />
          <Value label="Credential editing" value="Not available" />
        </div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Pincode serviceability</h2>
        <form className="flex flex-col gap-3 sm:flex-row" onSubmit={(event) => { event.preventDefault(); run(async () => setService(await checkDelhiveryPins(pin))); }}>
          <input aria-label="PIN code" className="rounded-lg border p-2" value={pin} onChange={(event) => setPin(event.target.value)} placeholder="Six-digit PIN" />
          <button className="rounded-lg bg-black px-4 py-2 text-white" type="submit">Check PIN</button>
        </form>
        {row ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Value label="Prepaid" value={row.prepaid} /><Value label="COD" value={row.cod} /><Value label="Pickup" value={row.pickup} /><Value label="Reverse pickup" value={row.reversePickup} /><Value label="Embargo" value={row.embargo} /><Value label="Documented PIN result" value={row.documentedPinServiceable ? "PIN serviceable according to documented remarks" : "Documented PIN serviceability is not established"} /><Value label="Shipment booking" value={row.authorizesShipment ? "Authorized" : "Shipment booking not authorized"} /><Value label="Restriction metadata" value={row.covidZone === "G" ? "Undocumented covid_zone G preserved" : row.restrictionMetadataUnresolved ? "Unresolved provider restriction metadata" : row.temporaryRestriction} /><Value label="Route verification" value={row.routeVerified ? "Verified" : "Full route unverified"} /><Value label="Checked" value={row.checkedAt} /><Value label="Environment" value={row.environment} /></div> : null}
        {service?.mock ? <p className="text-sm text-amber-700">This is a mock result, not a live provider estimate.</p> : null}
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Weight calculator</h2>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => { event.preventDefault(); run(async () => setWeight(await calculateDelhiveryWeight({ items: [{ weight: weightForm.weight, weightUnit: weightForm.weightUnit, quantity: weightForm.quantity }], packagingWeight: weightForm.packagingWeight, packedDimensions: { length: weightForm.length, width: weightForm.width, height: weightForm.height, unit: weightForm.unit } }))); }}>
          {[["weight", "Item weight"], ["packagingWeight", "Packaging weight"], ["length", "Length"], ["width", "Width"], ["height", "Height"]].map(([key, label]) => <label key={key} className="text-sm">{label}<input className="mt-1 w-full rounded-lg border p-2" value={weightForm[key]} onChange={(event) => setWeightForm({ ...weightForm, [key]: event.target.value })} /></label>)}
          <label className="text-sm">Weight unit<select className="mt-1 w-full rounded-lg border p-2" value={weightForm.weightUnit} onChange={(event) => setWeightForm({ ...weightForm, weightUnit: event.target.value })}><option>g</option><option>kg</option><option>lb</option><option>oz</option></select></label>
          <label className="text-sm">Dimension unit<select className="mt-1 w-full rounded-lg border p-2" value={weightForm.unit} onChange={(event) => setWeightForm({ ...weightForm, unit: event.target.value })}><option>cm</option><option>mm</option><option>m</option><option>in</option></select></label>
          <button className="rounded-lg bg-black px-4 py-2 text-white sm:col-span-2" type="submit">Calculate weight</button>
        </form>
        {weight ? <div className="grid gap-3 sm:grid-cols-3"><Value label="Actual grams" value={weight.actualWeightGrams} /><Value label="Volumetric grams" value={weight.volumetricWeightGrams} /><Value label="Chargeable grams" value={weight.chargeableWeightGrams} />{weight.errors?.length ? <p className="text-sm text-amber-700 sm:col-span-3">{weight.errors.join(" ")}</p> : null}</div> : null}
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Shipping rate estimate</h2>
        <p className="text-sm text-amber-700">Rates are estimates. COD amount-dependent charges are not verified because the documented invoice API does not accept an outstanding COD amount. DTO is a Deliver to Origin return estimate, not a booked reverse pickup.</p>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => { event.preventDefault(); run(async () => setQuote(await quoteDelhiveryAdminShipping(quoteForm))); }}>
          {[["originPin", "Origin PIN"], ["destinationPin", "Destination PIN"], ["destinationState", "Destination state"], ["chargeableWeightGrams", "Chargeable grams"], ["codDue", "Partial COD outstanding"], ["customerShippingCharge", "Current customer shipping"]].map(([key, label]) => <label key={key} className="text-sm">{label}<input className="mt-1 w-full rounded-lg border p-2" value={quoteForm[key]} onChange={(event) => setQuoteForm({ ...quoteForm, [key]: event.target.value })} /></label>)}
          <label className="text-sm">Mode<select className="mt-1 w-full rounded-lg border p-2" value={quoteForm.mode} onChange={(event) => setQuoteForm({ ...quoteForm, mode: event.target.value })}><option value="surface">Surface</option><option value="express">Express</option></select></label>
          <label className="text-sm">Payment<select className="mt-1 w-full rounded-lg border p-2" value={quoteForm.paymentMode} onChange={(event) => setQuoteForm({ ...quoteForm, paymentMode: event.target.value })}><option value="prepaid">Prepaid</option><option value="cod">COD</option><option value="partial-cod">Partial COD</option></select></label>
          <label className="text-sm">Operation<select className="mt-1 w-full rounded-lg border p-2" value={quoteForm.shipmentType} onChange={(event) => setQuoteForm({ ...quoteForm, shipmentType: event.target.value })}><option value="forward">Forward</option><option value="rto">RTO</option><option value="reverse">DTO return estimate</option></select></label>
          <button className="rounded-lg bg-black px-4 py-2 text-white" type="submit">Estimate courier cost</button>
        </form>
        {quote ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Value label="Estimate" value={quote.estimate ? "Provider estimate" : "Not an estimate"} /><Value label="Total courier cost" value={quote.totalAmount} /><Value label="GST" value={quote.gst} /><Value label="Zone" value={quote.zone} /><Value label="State" value={quote.state} /><Value label="Customer shipping" value={quote.customerShippingCharge} /><Value label="Estimated cost borne" value={quote.difference} /><Value label="Quoted" value={quote.quotedAt} />{quote.codWarning ? <p className="text-sm text-amber-700 sm:col-span-2">{quote.codWarning}</p> : null}{quote.reverseWarning ? <p className="text-sm text-amber-700 sm:col-span-2">{quote.reverseWarning}</p> : null}</div> : null}
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Product shipping data</h2>
        <p className="text-sm text-gray-500">One PIN does not set the rate for a whole state. This report does not change customer shipping rules or product records.</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input aria-label="Search audit" className="rounded-lg border p-2" value={filters.q} onChange={(event) => setFilters({ ...filters, q: event.target.value })} placeholder="Search ID, PRD serial, SKU, barcode" />
          <input aria-label="Issue filter" className="rounded-lg border p-2" value={filters.issue} onChange={(event) => setFilters({ ...filters, issue: event.target.value })} placeholder="Issue" />
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => loadAudit(1)}>Filter</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={downloadAudit}>Export CSV</button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead><tr>{["Product", "PRD serial", "SKU", "Barcode", "Issue"].map((heading) => <th key={heading} className="p-2">{heading}</th>)}</tr></thead>
            <tbody>{audit.rows?.map((item) => <tr key={`${item.recordType}-${item.productId}-${item.variantId}`}><td className="p-2">{item.productId}</td><td className="p-2">{item.serialNumber}</td><td className="p-2">{item.sku}</td><td className="p-2">{item.barcode}</td><td className="p-2">{item.issues?.join("; ")}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="flex gap-2"><button className="rounded border px-3 py-1" type="button" onClick={() => loadAudit(Math.max(1, audit.page - 1))}>Previous</button><span className="text-sm">Page {audit.page} of {Math.max(1, Math.ceil((audit.total || 0) / 25))}</span><button className="rounded border px-3 py-1" type="button" onClick={() => loadAudit(audit.page + 1)}>Next</button></div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Shipment booking preview</h2>
        <p className="text-sm text-gray-500">Save packing, review serviceability and shipping charges, book the shipment, generate the AWB, print the shipping label, then track the shipment. {allEligibleBookingEnabled ? "Real booking is enabled for eligible genuine customer orders only." : status?.productionBookingPathOpen === true ? `Real booking is currently restricted to order number ${status?.authorizedBookingOrderNumber || "108"}.` : "Controlled production booking is currently closed."}{blockedBookingOrderNumbers.includes("106") ? " Order 106 booking is temporarily blocked until genuine packing is verified." : ""}</p>
        <ActionToolbar>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending)} aria-busy={pending === "view-order"} onClick={() => {
            if (pending) return;
            setMessage("");
            (async () => {
              try {
                await packingSessionRef.current.viewOrder();
              } catch (error) {
                setMessage(error.code ? `${error.code}: ${error.message || "Request failed"}` : (error.message || "Request failed"));
              }
            })();
          }}>View order</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending)} aria-busy={pending === "view-packing"} onClick={() => {
            if (pending) return;
            setMessage("");
            (async () => {
              try {
                await packingSessionRef.current.viewPacking();
              } catch (error) {
                setMessage(error.code ? `${error.code}: ${error.message || "Request failed"}` : (error.message || "Request failed"));
              }
            })();
          }}>View packing</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={packingSaveBlocked} onClick={() => run(async () => {
            const selectedShipment = shipments.find((item) => item.id === selected[0]) || null;
            let orderId = packingMeta.orderId;
            if (!orderId) {
              const listed = String(previewOrder || "").trim() ? await getAdminOrders("all") : { orders: [] };
              const identity = resolveReadOnlyOrderIdentity({
                typedOrderNumber: previewOrder,
                selectedShipment,
                orders: listed.orders || listed || [],
              });
              if (!identity.ok) throw Object.assign(new Error(identity.message), { code: identity.code });
              orderId = identity.orderId;
            }
            const saved = await saveOrderPacking(orderId, packingForm);
            applyPackingResponse(saved);
            setActionResult("Packing details saved.");
          }, "packing")}>Save packing</button>
        </ActionToolbar>
        {orderView ? <p className="text-sm">Order {orderView.orderNumber || orderView.order_number}. Customer {orderView.customerName || orderView.customer_name}. PIN {orderView.zip_code || orderView.pin || "Unknown"}.</p> : null}
        <div className="grid gap-2 sm:grid-cols-4">
          <label className="text-sm">Packed weight (grams)<input aria-label="Packed weight grams" className="mt-1 w-full rounded-lg border p-2" value={packingForm.packedWeightGrams} onChange={(event) => { setPackingForm({ ...packingForm, packedWeightGrams: event.target.value }); setPackingMeta((current) => ({ ...current, dirty: true, statusLabel: current.hasSavedPacking ? "Unsaved edits over saved packing" : "Unsaved packing edits" })); }} placeholder="grams" /></label>
          <label className="text-sm">Length (cm)<input aria-label="Parcel length cm" className="mt-1 w-full rounded-lg border p-2" value={packingForm.lengthCm} onChange={(event) => { setPackingForm({ ...packingForm, lengthCm: event.target.value }); setPackingMeta((current) => ({ ...current, dirty: true, statusLabel: current.hasSavedPacking ? "Unsaved edits over saved packing" : "Unsaved packing edits" })); }} placeholder="cm" /></label>
          <label className="text-sm">Width (cm)<input aria-label="Parcel width cm" className="mt-1 w-full rounded-lg border p-2" value={packingForm.widthCm} onChange={(event) => { setPackingForm({ ...packingForm, widthCm: event.target.value }); setPackingMeta((current) => ({ ...current, dirty: true, statusLabel: current.hasSavedPacking ? "Unsaved edits over saved packing" : "Unsaved packing edits" })); }} placeholder="cm" /></label>
          <label className="text-sm">Height (cm)<input aria-label="Parcel height cm" className="mt-1 w-full rounded-lg border p-2" value={packingForm.heightCm} onChange={(event) => { setPackingForm({ ...packingForm, heightCm: event.target.value }); setPackingMeta((current) => ({ ...current, dirty: true, statusLabel: current.hasSavedPacking ? "Unsaved edits over saved packing" : "Unsaved packing edits" })); }} placeholder="cm" /></label>
        </div>
        <p className="text-sm">{packingMeta.statusLabel || "No packing loaded. View packing to load saved measurements for the selected order."}{packingMeta.dirty ? " Edits are not saved until Save packing." : ""}{packingView?.packingLockMessage ? ` ${packingView.packingLockMessage}` : ""}</p>
        {packingMeta.hasSavedPacking ? <p className="text-sm text-gray-600">Saved packing: {packingForm.packedWeightGrams || "—"} g · {packingForm.lengthCm || "—"} × {packingForm.widthCm || "—"} × {packingForm.heightCm || "—"} cm{packingMeta.dirty && packingView?.packing && !packingFormsEqual(packingForm, {
          packedWeightGrams: String(packingView.packing.packedWeightGrams ?? ""),
          lengthCm: String(packingView.packing.lengthCm ?? ""),
          widthCm: String(packingView.packing.widthCm ?? ""),
          heightCm: String(packingView.packing.heightCm ?? ""),
        }) ? " (inputs differ from last loaded saved packing)" : ""}</p> : null}
        <form className="overflow-x-auto" onSubmit={(event) => { event.preventDefault(); run(async () => setPreview(await previewDelhiveryBooking(previewOrder, { parcel: "1", mode: bookingMode, weightGrams: packingForm.packedWeightGrams || undefined, lengthCm: packingForm.lengthCm || undefined, widthCm: packingForm.widthCm || undefined, heightCm: packingForm.heightCm || undefined }))); }}>
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap">
          <input aria-label="Preview order number" className="rounded-lg border p-2" value={previewOrder} onChange={(event) => { setPreviewOrder(event.target.value); setPreview(null); setBookingFeedback(""); }} placeholder="Order number" />
          <select aria-label="Shipping mode" className="rounded-lg border p-2" value={bookingMode} onChange={(event) => setBookingMode(event.target.value)}><option value="">Mode</option><option value="surface">Surface</option><option value="express">Express</option></select>
          <button className="rounded-lg border px-4 py-2" type="submit">Preview eligibility</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={bookShipmentDisabled} title={bookShipmentUi.reason || ""} aria-describedby="book-shipment-feedback" onClick={() => run(async () => {
            const booked = await executeBookShipmentHandler({ bookingMode, previewOrderBlocked, previewOrderAuthorized, previewOrder, bookShipment: bookDelhiveryShipment });
            const merged = mergeBookedPreview(preview, booked);
            setPreview(merged);
            const shipmentId = Number(booked.shipmentId || booked.id);
            if (Number.isInteger(shipmentId) && shipmentId > 0) {
              const listed = await listDelhiveryShipments({ q: booked.orderNumber || previewOrder || "", status: "booked" });
              setShipments(listed.rows || []);
              setSelected([shipmentId]);
            }
            const ok = `Booking ${booked.bookingStatus}. AWB ${booked.awbNumber}. Shipment ${shipmentId || "n/a"}.`;
            setActionResult(ok);
            setBookingFeedback(ok);
          }, "book")}>Book shipment</button>
          {status?.mockControlsVisible === true ? <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending)} onClick={() => run(async () => { if (!bookingMode) throw new Error("Select Surface or Express."); const booked = await bookMockDelhiveryShipment(previewOrder, bookingMode); if (!String(booked.awbNumber || "").startsWith("MOCK-")) throw new Error(booked.code || "Mock booking was not confirmed."); setPreview(mergeBookedPreview(preview, booked)); setActionResult(`TEST ONLY. Mock booking ${booked.bookingStatus}. AWB ${booked.awbNumber}.`); }, "book-mock")}>Book mock shipment</button> : null}
          </div>
        </form>
        <p
          id="book-shipment-feedback"
          className={`text-sm ${pending === "book" || bookShipmentDisabled || (bookingFeedback && !/^Booking\b.+\bAWB\b/i.test(bookingFeedback))
            ? "text-amber-800"
            : "text-gray-700"}`}
          role="status"
        >
          {pending === "book"
            ? (bookingFeedback || "Booking request in progress…")
            : (bookingFeedback || bookShipmentUi.reason || "")}
        </p>
        {actionResult && actionResult !== bookingFeedback ? <p className="text-sm">{actionResult}</p> : null}
        {preview ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Value label="Order" value={preview.orderNumber} /><Value label="Customer" value={preview.customerName} /><Value label="Delivery" value={preview.address} /><Value label="Payment" value={preview.paymentMethod} /><Value label="COD amount" value={preview.codAmount} /><Value label="Parcel" value={`${preview.parcel?.weightGrams || preview.packedWeightGrams || preview.actualPackedWeightGrams || ""} g`} /><Value label="PIN serviceability" value={preview.documentedPinServiceable ? "PIN serviceable according to documented remarks" : "Documented PIN serviceability is not established"} /><Value label="Payment mode support" value={preview.paymentModeSupported ? "Supported" : "Not confirmed"} /><Value label="Restriction metadata" value={preview.covidZone === "G" ? "Undocumented covid_zone G preserved" : preview.restrictionMetadataUnresolved ? "Unresolved" : "None reported"} /><Value label="Shipping eligibility" value={shippingEligibility.label} /><Value label="Booking permission" value={bookingAuthorization.label} /><Value label="Authorization reason" value={bookingAuthorization.reason || ""} /><Value label="Estimated courier cost" value={preview.estimatedCourierCost} /><Value label="Shipment booking status" value={describeBookingStatus(preview)} /><Value label="AWB" value={describeAwbDisplay({ awbNumber: preview.awbNumber, bookingStatus: preview.bookingStatus })} />{preview.warnings?.length ? <p className="text-sm text-amber-700 sm:col-span-2">{preview.warnings.join(" ")}</p> : null}{preview.message ? <p className="text-sm text-amber-700 sm:col-span-2">{preview.message}</p> : null}<p className="text-sm text-amber-800 sm:col-span-2">Shipping eligibility is not permission to execute shipment booking.</p></div> : null}
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Labels and handover manifest</h2>
        <p className="text-sm text-gray-500">TEST ONLY mock labels stay separate. {status?.labelExecutionEnabled === true ? "Official Delhivery PDF download, preview, print, and reprint are available for booked shipments with a persisted real AWB." : "Official Delhivery PDF download, preview, print, and reprint use the authenticated admin endpoint and remain disabled while label execution is off."} Thermal 4R and A4 are explicit sizes. Label actions do not create a shipment or change packing, payment, inventory, or order status.</p>
        {officialLabelReason ? <p className="text-sm text-amber-800">{officialLabelReason}</p> : null}
        {trackingReason ? <p className="text-sm text-amber-800">{trackingReason}</p> : null}
        <p className="text-sm text-amber-800">Automatic shipment cancellation is not available in Phase 1. Cancellation request is supported by the documented API. Cancellation execution is currently disabled. Cancellation confirmation is unavailable. Return to Origin in progress is not a completed return. Provider-reported cancellation is not shown as confirmed success. Order 108 stays on HOLD and order 106 stays blocked. Existing labels for held shipments remain viewable.</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input aria-label="Shipment search" className="rounded-lg border p-2" value={shipmentQuery.q} onChange={(event) => setShipmentQuery({ ...shipmentQuery, q: event.target.value })} placeholder="Order number or AWB" />
          <input aria-label="Booking status" className="rounded-lg border p-2" value={shipmentQuery.status} onChange={(event) => setShipmentQuery({ ...shipmentQuery, status: event.target.value })} placeholder="Booking status" />
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => { const result = await listDelhiveryShipments(shipmentQuery); setShipments(result.rows || []); })}>Search shipments</button>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead><tr>{["Select", "Order", "Customer", "PIN", "Payment", "Mode", "Weight", "Parcel", "AWB", "Status", "Tracking", "Actions"].map((heading) => <th key={heading} className="p-2">{heading}</th>)}</tr></thead>
            <tbody>{shipments.map((item) => <tr key={item.id}><td className="p-2"><input aria-label={`Select ${item.awbNumber || item.orderNumber}`} type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} /></td><td className="p-2">{item.orderNumber}</td><td className="p-2">{item.customerName}</td><td className="p-2">{item.destinationPin}</td><td className="p-2">{item.paymentMode}</td><td className="p-2">{item.shippingMode}</td><td className="p-2">{item.packedWeightGrams} g · {item.lengthCm} x {item.widthCm} x {item.heightCm}</td><td className="p-2">{item.parcelReference}</td><td className="p-2">{item.awbNumber}{String(item.awbNumber || "").startsWith("MOCK-") ? " · TEST ONLY" : ""}</td><td className="p-2">{item.bookingStatus}{item.bookingStatus === "reconciliation_required" ? " · reconciliation required" : ""}</td><td className="p-2">{item.currentStatus || "Unavailable"} {item.lastUpdate || ""}</td><td className="p-2"><button type="button" className="underline" disabled={!item.awbNumber || Boolean(pending) || String(item.awbNumber || "").startsWith("MOCK-")} title={trackingReason || "View stored tracking"} onClick={() => run(async () => { const token = getAdminToken(); const response = await fetch(`${API_BASE_URL}/admin/delhivery/shipments/${item.id}/tracking`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); const next = await response.json().catch(() => ({})); if (response.status === 409 && next.storedTracking === true) { setTracking(next); setActionResult(next.message || trackingReason); return; } if (!response.ok || next.ok === false || next.trackingAvailable === false) throw Object.assign(new Error(next.message || "Tracking unavailable"), { code: next.code }); setTracking(next); })}>View stored tracking</button> <button type="button" className="underline disabled:text-gray-400" disabled={cancelShipmentUi.disabled || selected[0] !== item.id} title={cancelShipmentUi.reason || "Request gated cancellation"} onClick={() => run(async () => { const result = await cancelDelhiveryShipment(item.id, { confirm: true }); setActionResult(result?.message || result?.code || "Cancellation was not confirmed."); if (result?.cancelled === true) throw new Error("Cancellation was not confirmed."); }, "cancel")}>Cancel shipment</button> {String(item.awbNumber || "").startsWith("MOCK-") ? <button type="button" className="underline" title="A mock AWB cannot use official tracking." disabled>Cancel mock shipment</button> : null}</td></tr>)}</tbody>
          </table>
        </div>
        <ActionToolbar>
          {status?.mockControlsVisible === true ? <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending) || !String(shipments.find((item) => item.id === selected[0])?.awbNumber || "").startsWith("MOCK-")} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a mock shipment."); const row = shipments.find((item) => item.id === id); setActionResult(`TEST ONLY. Mock AWB ${row?.awbNumber || "none"}.`); await downloadLabel(id, true); }, "label")}>Download test label</button> : null}
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "A4", "download"); }, "official-download")}>Download Shipping Label – PDF</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "4R", "preview"); }, "official-preview-4r")}>Preview Thermal Label – 4R</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "A4", "preview"); }, "official-preview-a4")}>Preview A4 Label</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "4R", "print"); }, "official-thermal")}>Print Thermal Label – 4x6</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "A4", "print"); }, "official-a4")}>Print A4 Label</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={officialLabelDisabled} title={officialLabelReason} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a booked shipment."); await downloadOfficialLabel(id, "4R", "reprint"); }, "official-reprint")}>Reprint Shipping Label</button>
          {status?.mockControlsVisible === true ? <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending) || !String(shipments.find((item) => item.id === selected[0])?.awbNumber || "").startsWith("MOCK-")} onClick={() => run(async () => { const id = selected[0]; if (!id) throw new Error("Select a mock shipment."); await downloadLabel(id, true); }, "print-label")}>Print TEST ONLY label</button> : null}
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setDocuments(await previewDelhiveryLabels(selected, "A4")))}>Combined labels</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setDocuments(await previewDelhiveryManifest(selected)))}>Manifest preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => { setDocuments(await saveDelhiveryManifest(selected)); setManifests((await listDelhiveryManifests()).rows || []); })}>Save dispatch manifest</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => { const saved = await saveDelhiveryManifest(selected, { testOnly: true, reference: "TEST-MF-LOCAL" }); setDocuments(saved); setManifests((await listDelhiveryManifests()).rows || []); setActionResult(saved.manifestReference ? "TEST ONLY — NOT FOR COURIER DISPATCH" : saved.message); })}>Save test manifest</button>
          <button className="rounded-lg border px-4 py-2 text-gray-400" type="button" disabled>Submit to Delhivery</button>
        </ActionToolbar>
        {documents?.message ? <p className="text-sm text-amber-700">{documents.message}</p> : null}
        {documents?.labels ? <p className="text-sm">TEST ONLY. {documents.labels.length} label preview(s). Provider request: no.</p> : null}
        {tracking ? <div className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm"><p className="font-medium">{tracking.liveFetch ? "Live provider tracking" : tracking.mock ? "TEST ONLY mock tracking" : "Stored shipment tracking"}</p>{tracking.reconciliationRequired === true || tracking.reviewRequired === true || trackingNeedsReconciliation(tracking) ? <p className="font-semibold text-red-700">Admin reconciliation required. A previously delivered or conflicting provider status needs review. Order status, payment, and inventory were not reversed.</p> : null}<p>Order {tracking.orderNumber}. AWB {tracking.awb}. Status {tracking.displayStatus || tracking.currentStatus || "Unavailable"}. Type {tracking.statusType || "Unavailable"}. Updated {formatIstTimestamp(tracking.lastUpdate) || tracking.lastUpdate || "Unavailable"}. {tracking.providerRefresh === true ? "Provider refresh performed." : "No provider refresh."} {tracking.returnInProgress ? "Return to Origin in progress." : ""} {tracking.cancellationConfirmed ? "" : "Cancellation is not confirmed."} NDR {tracking.ndr ? "Yes" : "No"}. RTO {tracking.rto ? "Yes" : "No"}.</p>{tracking.timeline?.map((event) => <p key={`${event.scannedAt}-${event.status}`}>{formatIstTimestamp(event.scannedAt) || event.scannedAt} {event.status} {event.statusType || ""} {event.location}</p>)}{tracking.events?.map((event) => <p key={`${event.scannedAt}-${event.rawStatus}`}>{formatIstTimestamp(event.scannedAt) || event.scannedAt} {event.rawStatus} {event.statusType || ""} {event.location}</p>)}</div> : null}
        {documents?.manifestReference ? <p className="text-sm">Manifest {documents.manifestReference}. Orders {documents.totalOrders}, parcels {documents.totalParcels}, weight {documents.totalPackedWeightGrams} g, COD {documents.totalCodAmount}. Internal dispatch document. Not dispatched.</p> : null}
        {manifests.map((item) => <p className="text-sm" key={item.id}>{item.manifestReference}{item.createdAt ? ` · ${formatIstTimestamp(item.createdAt)}` : ""} <a className="underline" href={`${API_BASE_URL}/admin/delhivery/manifests/${item.id}/pdf`} onClick={(event) => { event.preventDefault(); run(() => downloadManifest(item.id, false)); }}>Download</a> <button className="underline" type="button" onClick={() => run(() => downloadManifest(item.id, true))}>Reprint</button></p>)}
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Pickup and tracking</h2>
        <p className="text-sm text-gray-500">Controlled pickup submission uses the server authorized scope. Pickup uniqueness is facility plus IST date. A requested pickup is not a completed pickup. Pickup execution stays off. Held request PU-1797419946890-1 / order 108 remains on HOLD and does not block labels, tracking, checkout policy, notification preview, returns preview, or finance preview. Mock tracking preview is separate from Fetch Live Tracking.</p>
        <p className="text-sm">Pickup claim uniqueness: {status?.pickupClaimUniqueness || "facility_ist_date"}. Claim-scope migration required before production pickup: {status?.pickupClaimScopeMigrationRequired === false ? "no" : "yes"}.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-sm">
          <p>Manual tracking execution: {trackingCapabilities.manualTrackingExecution}</p>
          <p>Automatic tracking scheduler: {trackingCapabilities.automaticTrackingScheduler}</p>
          <p>Tracking persistence: {trackingCapabilities.trackingPersistence}</p>
          <p>Automatic order status sync: {trackingCapabilities.automaticOrderStatusSync}</p>
          <p>Label execution: {trackingCapabilities.labelExecution}</p>
          <p>Pickup execution: {trackingCapabilities.pickupExecution}</p>
          <p>Pickup reconciliation write: {trackingCapabilities.pickupReconciliationWrite}</p>
          <p>Cancellation execution: {trackingCapabilities.cancellationExecution}</p>
          <p>NDR execution: {trackingCapabilities.ndrExecution}</p>
          <p>Reverse execution: {trackingCapabilities.reverseExecution}</p>
        </div>
        <p className="text-sm">Registered pickup facility: {status?.pickupFacilityMatched == null ? "Not verified" : (status.pickupFacilityMatched ? "Matched" : "Not matched")}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <input aria-label="Pickup date" className="rounded-lg border p-2" type="date" value={pickup.pickupDate} onChange={(event) => setPickup({ ...pickup, pickupDate: event.target.value })} />
          <input aria-label="Pickup time" className="rounded-lg border p-2" placeholder="HH:MM:SS" value={pickup.pickupTime} onChange={(event) => setPickup({ ...pickup, pickupTime: event.target.value })} />
          <input aria-label="Manifest reference" className="rounded-lg border p-2" placeholder="Internal manifest reference" value={pickup.manifestReference} onChange={(event) => setPickup({ ...pickup, manifestReference: event.target.value })} />
        </div>
        <ActionToolbar>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
            setPickupPreview(null);
            setPickupPreview(await previewDelhiveryPickup(buildPickupRequestPayload({ pickup, selectedShipments: selectedPickupShipments })));
          }, "preview-pickup")}>Pickup preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => { setTracking(null); setTrackingPreview(await previewDelhiveryTracking([{ awb: shipments.find((item) => selected.includes(item.id))?.awbNumber || "TEST", statusType: "UD", rawStatus: "In Transit", scannedAt: "2026-12-03T10:00:00", location: "Delhi hub" }])); })}>Mock tracking preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending) || !selected[0] || !String(shipments.find((item) => item.id === selected[0])?.awbNumber || "") || String(shipments.find((item) => item.id === selected[0])?.awbNumber || "").startsWith("MOCK-")} title={trackingReason || "Fetch live provider tracking for the selected real AWB"} onClick={() => run(async () => {
            const id = selected[0];
            if (!id) throw new Error("Select a booked shipment with a real AWB.");
            setTrackingPreview(null);
            const token = getAdminToken();
            const response = await fetch(`${API_BASE_URL}/admin/delhivery/shipments/${id}/tracking?live=1`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
            const next = await response.json().catch(() => ({}));
            if (!response.ok || next.ok === false) throw Object.assign(new Error(next.message || "Live tracking unavailable"), { code: next.code });
            setTracking({ ...next, liveFetch: true, mock: false });
            setActionResult(`Live tracking fetched for AWB ${next.awb || ""}. Persistence ${next.persisted ? "on" : "off"}.`);
          }, "live-track")}>Fetch Live Tracking</button>
          <button
            className={`rounded-lg border px-4 py-2 ${submitPickupDisabled ? "text-gray-400" : ""}`}
            type="button"
            disabled={submitPickupDisabled}
            title={submitPickupUi.reason || ""}
            aria-describedby="submit-pickup-feedback"
            onClick={() => run(async () => {
              if (submitPickupUi.disabled) throw Object.assign(new Error(submitPickupUi.reason || "Pickup submit is blocked."), { code: submitPickupUi.code });
              if (!selectedPickupShipments.length) throw new Error("Select one or more booked shipments.");
              if (selectedHold?.held) throw Object.assign(new Error(selectedHold.reason), { code: selectedHold.code });
              const payload = buildPickupRequestPayload({ pickup, selectedShipments: selectedPickupShipments });
              setPickupPreview(null);
              const result = await submitDelhiveryPickup(payload);
              setPickupPreview(result);
              if (result?.ok === false || result?.pickedUp === true) {
                throw Object.assign(new Error(result.message || result.code || "Pickup request was not accepted."), { code: result.code });
              }
              const base = result?.requestStatus === "requested"
                ? `Pickup requested. Provider reference ${result.providerReference || "none"}. Shipment not marked picked up.`
                : `Pickup requires reconciliation (${result?.code || result?.requestStatus || "unknown"}). No automatic retry.`;
              setActionResult(result?.closeGateAfterAttempt
                ? `${base} Close the pickup gate immediately after this attempt.`
                : base);
            }, "submit-pickup")}
          >
            Submit pickup
          </button>
        </ActionToolbar>
        <p id="submit-pickup-feedback" className="text-sm text-amber-800" role="status">
          {submitPickupDisabled
            ? (submitPickupUi.reason || "Submit pickup is disabled.")
            : "Ready to submit. Server will re-check authorized scope and duplicates."}
        </p>
        {pickupPreview?.pickupError ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{pickupPreview.pickupError}</p> : null}
        {pickupPreview?.pickup_date ? <p className="text-sm">Pickup {pickupPreview.pickup_date} {pickupPreview.pickup_time}. Packages {pickupPreview.expected_package_count}. Requested pickup is not picked up.</p> : null}
        {pickupPreview?.eligible === true && Array.isArray(pickupPreview.shipments) ? <p className="text-sm">Verified on the server for manifest {pickupPreview.manifestReference}: {pickupPreview.shipments.map((item) => `Order ${item.orderNumber} (AWB ${item.awbNumber})`).join(", ")}.</p> : null}
        {pickupPreview?.requestStatus ? <p className="text-sm">Last pickup request status: {pickupPreview.requestStatus}. Provider reference: {pickupPreview.providerReference || "none"}. Picked up: {pickupPreview.pickedUp ? "yes" : "no"}.</p> : null}
        {trackingPreview?.current ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><p className="font-medium">Mock tracking preview only</p><p>Mock status {trackingPreview.current.rawStatus || trackingPreview.current.statusType} at {formatIstTimestamp(trackingPreview.current.scannedAt) || trackingPreview.current.scannedAt}. Scheduler {trackingPreview.scheduler?.reason || "not running"}. This is not a provider scan.</p></div> : null}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <h3 className="font-medium">Pickup reconciliation (manual Delhivery One portal)</h3>
          <p className="text-sm text-gray-600">No verified provider pickup lookup API. Confirm existence or absence in Delhivery One, then record evidence for failed claim PU-1798875745887-1 only. Persistence stays disabled until verified provider evidence and owner approval. Order 108 / pickup PU-1797419946890-1 remains on HOLD. Never duplicate a pickup while a claim remains active.</p>
          <ActionToolbar>
            <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
              const listed = await listDelhiveryPickupRequests({ status: "reconciliation_required" });
              setPickupRequests(listed.rows || []);
              setPickupPortalWorkflow(listed.portalWorkflow || null);
              if ((listed.rows || [])[0]) {
                setPickupReconcileForm((prior) => ({ ...prior, pickupRequestId: String(listed.rows[0].id) }));
              }
            })}>Load pickup requests</button>
            <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
              const previewResult = await previewDelhiveryPickupReconciliation({
                ...pickupReconcileForm,
                pickupRequestId: pickupReconcileForm.pickupRequestId,
              });
              setPickupReconcilePreview(previewResult);
              setPickupPortalWorkflow(previewResult.portalWorkflow || pickupPortalWorkflow);
            })}>Preview reconciliation</button>
            <button
              className={`rounded-lg border px-4 py-2 ${pickupReconcileUi.disabled ? "text-gray-400" : ""}`}
              type="button"
              disabled={pickupReconcileUi.disabled}
              title={pickupReconcileUi.reason || ""}
              onClick={() => run(async () => {
                if (pickupReconcileUi.disabled) {
                  throw Object.assign(new Error(pickupReconcileUi.reason || "Reconciliation blocked."), { code: pickupReconcileUi.code });
                }
                const result = await reconcileDelhiveryPickup(pickupReconcileForm.pickupRequestId, pickupReconcileForm);
                setPickupReconcilePreview(result);
                setActionResult(result?.ok
                  ? `Pickup ${result.pickupRequestId} → ${result.requestStatus}. History preserved. Picked up: no.`
                  : (result?.message || result?.code || "Reconciliation not persisted."));
                const listed = await listDelhiveryPickupRequests({ status: "all" });
                setPickupRequests(listed.rows || []);
              }, "pickup-reconcile")}
            >
              Persist reconciliation
            </button>
          </ActionToolbar>
          <p className="text-sm text-amber-800" role="status">{pickupReconcileUi.reason}</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <input aria-label="Pickup request id" className="rounded-lg border p-2" placeholder="Pickup request id" value={pickupReconcileForm.pickupRequestId} onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, pickupRequestId: event.target.value })} />
            <select aria-label="Reconciliation outcome" className="rounded-lg border p-2" value={pickupReconcileForm.outcome} onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, outcome: event.target.value })}>
              <option value="provider_confirmed_exists">Provider confirmed pickup exists</option>
              <option value="provider_confirmed_absent">Provider confirmed pickup does not exist</option>
              <option value="unresolved_insufficient_evidence">Unresolved / insufficient evidence</option>
            </select>
            <select aria-label="Evidence type" className="rounded-lg border p-2" value={pickupReconcileForm.evidenceType} onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, evidenceType: event.target.value })}>
              <option value="provider_reference">Provider reference</option>
              <option value="portal_pickup_id">Portal pickup id</option>
              <option value="portal_screen_ref">Portal screen reference</option>
              <option value="portal_support_ticket">Portal support ticket</option>
              <option value="operator_attestation">Operator attestation</option>
            </select>
            <input aria-label="Evidence reference" className="rounded-lg border p-2" placeholder="Evidence / pickup_id / ticket" value={pickupReconcileForm.evidenceRef} onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, evidenceRef: event.target.value })} />
            <input aria-label="Reconciliation reason" className="rounded-lg border p-2 sm:col-span-2" placeholder="Reconciliation reason" value={pickupReconcileForm.reason} onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, reason: event.target.value })} />
            <label className="flex items-center gap-2 text-sm sm:col-span-3">
              <input
                type="checkbox"
                checked={pickupReconcileForm.authorizedReviewConfirmed === true}
                onChange={(event) => setPickupReconcileForm({ ...pickupReconcileForm, authorizedReviewConfirmed: event.target.checked })}
              />
              Authorized review confirmed (required to release claim on confirmed absence; empty portal search is insufficient)
            </label>
          </div>
          {pickupPortalWorkflow?.steps ? (
            <ol className="list-decimal pl-5 text-sm text-gray-700">
              {pickupPortalWorkflow.steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
          ) : null}
          {pickupRequests.map((row) => {
            const view = describePickupReconciliationRow(row);
            return (
              <div className="rounded border bg-white p-2 text-sm" key={row.id}>
                <p className="font-medium">Request {view.id} · {view.requestReference} · {view.statusLabel}</p>
                <p>Manifest {view.manifestReference || "none"}. AWB {(view.awbs || []).join(", ") || "none"}. Packages {view.packageCount}. IST {view.scheduleIst} ({view.timezone}).</p>
                <p>Provider reference: {view.providerReference || "none"}. Attempts: {view.attemptSummary}.</p>
                <p>Evidence: {view.evidence.outcome || "none"} {view.evidence.type} {view.evidence.ref}</p>
                <p>Next: {(view.nextActions || []).join(" · ") || "none"}</p>
                <button type="button" className="underline" onClick={() => setPickupReconcileForm((prior) => ({ ...prior, pickupRequestId: String(row.id) }))}>Select for reconciliation</button>
              </div>
            );
          })}
          {pickupReconcilePreview?.code || pickupReconcilePreview?.nextStatus ? (
            <p className="text-sm">Preview: {pickupReconcilePreview.ok ? "valid" : "blocked"} · {pickupReconcilePreview.code || pickupReconcilePreview.outcome || ""} → {pickupReconcilePreview.nextStatus || "n/a"}. Write {pickupReconcilePreview.wouldWrite ? "would persist" : "preview only"}.</p>
          ) : null}
        </div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Cancellation, NDR, RTO, reverse and returns</h2>
        <p className="text-sm text-gray-500">F80 consolidated lifecycle previews. Live cancellation, NDR, reverse booking, refunds, and stock restoration stay disabled until separately approved. Order 106 blocked; Order 108 / AWB 48351010003194 protected.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-sm">
          {(returnsPreview?.sections || [
            { id: "cancellation", title: "Cancellation", disabledReason: "Cancellation execution gate is closed." },
            { id: "ndr", title: "NDR cases and actions", disabledReason: "NDR execution gate is closed." },
            { id: "rto", title: "RTO shipments", disabledReason: "RTO tracking-derived; inspection required before stock." },
            { id: "returns", title: "Customer return requests", disabledReason: "Preview only." },
            { id: "reverse", title: "Reverse pickup", disabledReason: "Reverse execution gate is closed." },
            { id: "inspection", title: "Return inspection", disabledReason: "Physical receipt and inspection are required before refund or stock restoration." },
            { id: "refund", title: "Return refunds", disabledReason: "Refund runtime stays OFF." },
            { id: "stock", title: "Stock restoration", disabledReason: "Stock restoration runtime stays OFF." },
          ]).map((section) => {
            const view = describeReturnsLifecycleSection(section, status);
            return (
              <div className="rounded border bg-slate-50 p-2" key={view.id}>
                <p className="font-medium">{view.title}</p>
                <p>Mode: {view.mode}</p>
                <p className="text-amber-800">{view.disabledReason || "Ready when gate is open."}</p>
              </div>
            );
          })}
        </div>
        <ActionToolbar>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setReconciliation((await listDelhiveryReconciliation()).rows || []))}>Load booking reconciliation</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
            const shipment = shipments.find((item) => selected.includes(item.id));
            setReturnsPreview(await previewDelhiveryReturns({
              ndr: { action: "RE-ATTEMPT", awb: shipment?.awbNumber || "TESTAWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" },
              tracking: { statusType: "RTO", rawStatus: "RTO In Transit" },
              reverse: {
                order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: shipment?.orderNumber || "" },
                adminApproved: false,
                pickupAddress: "12 Market Road",
                returnLocation: "Warehouse",
                forwardAwb: shipment?.awbNumber || "",
                items: [{ quantity: 1, deliveredQuantity: 1 }],
                packedWeightGrams: shipment?.packedWeightGrams || 500,
                lengthCm: shipment?.lengthCm || 10,
                widthCm: shipment?.widthCm || 10,
                heightCm: shipment?.heightCm || 10,
              },
              cancellation: {
                shipmentId: shipment?.id,
                orderNumber: shipment?.orderNumber,
                awb: shipment?.awbNumber,
                bookingStatus: shipment?.bookingStatus || "booked",
                shipmentType: "forward",
                providerStatus: shipment?.providerStatus || "",
                rawStatus: "Manifested",
                confirm: false,
                reason: "",
              },
              inspection: { physicalReceived: false, outcome: "accepted" },
              cost: { forward: 99, rto: 40, reverse: 0, rtoIncludesForward: true },
            }));
          })}>Lifecycle returns preview</button>
        </ActionToolbar>
        {reconciliation.map((item) => <p className="text-sm" key={item.id}>Shipment {item.id} {item.orderNumber} {item.bookingStatus}. Attempts {item.attempts?.map((attempt) => `${attempt.attemptStatus} ${attempt.errorCode}`).join(", ") || item.latestAttempt || "none"}. <button type="button" className="underline" onClick={() => run(async () => { const reviewed = await reviewDelhiveryReconciliation(item.id); setActionResult(`Review ${reviewed.bookingStatus}. Retried: ${reviewed.retried ? "yes" : "no"}.`); setReconciliation((await listDelhiveryReconciliation()).rows || []); })}>Review reconciliation</button></p>)}
        {returnsPreview?.cancellation ? <p className="text-sm">Cancellation ({returnsPreview.cancellation.kind?.kind || "n/a"}): {returnsPreview.cancellation.ok ? "preview valid" : returnsPreview.cancellation.code}. Live: {returnsPreview.gates?.cancellationExecutionEnabled ? "ON" : "OFF"}. Refunded: no. Stock restored: no.</p> : null}
        <div className="space-y-2 rounded border bg-slate-50 p-3">
          <p className="font-medium">Cancellation status and audit history</p>
          <p className="text-sm text-gray-500">Effective cancellation is {status?.cancellationExecutionEnabled ? "ON" : "OFF"} (source {status?.cancellationSourceGateEnabled ? "ON" : "OFF"}, runtime {status?.cancellationRuntimeEnabled ? "ON" : "OFF"}, kill-switch {status?.cancellationGateClosed ? "CLOSED" : "clear"}). Provider acknowledgement is not terminal cancellation. Refunds and stock restoration stay OFF. History storage {cancellationHistory?.schemaReady === true ? "ready" : "not installed"}.</p>
          {(cancellationHistory?.rows || []).length === 0 ? <p className="text-sm text-gray-500">No cancellation attempts recorded.</p> : (cancellationHistory.rows || []).map((row) => (
            <p className="text-sm" key={row.operationId}>Shipment {row.shipmentId} AWB {row.awbNumber || "n/a"} · {row.operationStatus} · outcome {row.providerOutcome || "pending"} · cancelled no · refund no · stock no</p>
          ))}
        </div>
        {returnsPreview?.ndrPreview || returnsPreview?.ndr ? <p className="text-sm">NDR preview action {returnsPreview.ndr?.act || returnsPreview.ndrPreview?.act || "n/a"}. Official actions: RE-ATTEMPT, PICKUP_RESCHEDULE. Execution {returnsPreview.gates?.ndrExecutionEnabled ? "ON" : "OFF"}. Provider request: no.</p> : null}
        <div className="space-y-2 rounded border bg-slate-50 p-3">
          <p className="font-medium">Authorized NDR actions</p>
          <p className="text-sm text-gray-500">Effective NDR is {status?.ndrExecutionEnabled ? "ON" : "OFF"} (source {status?.ndrSourceGateEnabled ? "ON" : "OFF"}, runtime {status?.ndrRuntimeEnabled ? "ON" : "OFF"}, kill-switch {status?.ndrGateClosed ? "CLOSED" : "clear"}). RE-ATTEMPT and PICKUP_RESCHEDULE use the selected shipment AWB from the database. Submission acknowledgement is not final success. UPL reconciliation is required. History storage {ndrHistory?.schemaReady === true ? "ready" : "not installed"}.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <select aria-label="NDR action" className="rounded-lg border p-2" value={ndrForm.action} onChange={(event) => setNdrForm({ ...ndrForm, action: event.target.value })}>
              <option value="RE-ATTEMPT">RE-ATTEMPT</option>
              <option value="PICKUP_RESCHEDULE">PICKUP_RESCHEDULE</option>
            </select>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ndrForm.confirm} onChange={(event) => setNdrForm({ ...ndrForm, confirm: event.target.checked })} /> Confirm NDR action</label>
            <input aria-label="NDR action id" className="rounded-lg border p-2" placeholder="NDR action id" value={ndrForm.reconcileId} onChange={(event) => setNdrForm({ ...ndrForm, reconcileId: event.target.value })} />
          </div>
          <ActionToolbar>
            <button className={`rounded-lg border px-4 py-2 ${ndrActionUi.disabled ? "text-gray-400" : ""}`} type="button" disabled={ndrActionUi.disabled} title={ndrActionUi.reason || ""} onClick={() => run(async () => {
              if (ndrActionUi.disabled) throw Object.assign(new Error(ndrActionUi.reason || "NDR action is blocked."), { code: ndrActionUi.code });
              const id = selected[0];
              if (!id) throw new Error("Select a booked shipment.");
              const result = await submitDelhiveryNdrAction(id, { action: ndrForm.action, confirm: true });
              setNdrHistory(await listDelhiveryNdrActions());
              setActionResult(result?.acknowledged
                ? `NDR acknowledged. UPL ${result.providerReference || "none"}. Final success: no.`
                : (result?.message || result?.code || "NDR action was not accepted."));
            })}>Submit NDR action</button>
            <button className="rounded-lg border px-4 py-2" type="button" disabled={Boolean(pending) || !ndrForm.reconcileId} onClick={() => run(async () => {
              const result = await reconcileDelhiveryNdrAction(ndrForm.reconcileId);
              setNdrHistory(await listDelhiveryNdrActions());
              setActionResult(`NDR ${result.actionId || ndrForm.reconcileId} status ${result.actionStatus || result.code}. Final success: ${result.finalSuccess ? "yes" : "no"}.`);
            })}>Reconcile NDR UPL</button>
            <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setNdrHistory(await listDelhiveryNdrActions()))}>Load NDR history</button>
          </ActionToolbar>
          <p className="text-sm text-amber-800">{ndrActionUi.reason}</p>
          {(ndrHistory?.rows || []).length === 0 ? <p className="text-sm text-gray-500">No NDR actions recorded.</p> : (ndrHistory.rows || []).map((row) => (
            <p className="text-sm" key={row.actionId}>Action {row.actionId} shipment {row.shipmentId} AWB {row.awbNumber || "n/a"} · {row.action} · {row.actionStatus} · UPL {row.providerReference || "none"} · acknowledged {row.acknowledged ? "yes" : "no"} · final success {row.finalSuccess ? "yes" : "no"}</p>
          ))}
        </div>
        {returnsPreview?.rto ? <p className="text-sm">RTO: {describeRtoPhaseLabel(returnsPreview.rto.phase)}. Customer delivery: {returnsPreview.rto.customerDelivery ? "yes" : "no"}. Stock restored: no. Refunded: no.</p> : null}
        <div className="space-y-2 rounded border bg-slate-50 p-3">
          <p className="font-medium">RTO, refund and stock restoration</p>
          <p className="text-sm text-gray-500">RTO is reconciled from stored tracking and does not restore stock or issue a refund. Refund runtime is {status?.refundExecutionEnabled ? "ON" : "OFF"}. Stock restoration runtime is {status?.stockExecutionEnabled ? "ON" : "OFF"}. Operation storage {returnOperations?.schemaReady === true ? "ready" : "not installed"}.</p>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setReturnOperations(await listReturnOperations()))}>Load return operations</button>
          <button className="ml-2 rounded-lg border px-4 py-2" type="button" disabled={!selectedShipment?.id} onClick={() => run(async () => { await reconcileDelhiveryRto(selectedShipment.id); setReturnOperations(await listReturnOperations()); })}>Reconcile selected RTO</button>
          {(returnOperations.rto || []).length === 0 ? <p className="text-sm text-gray-500">No RTO records.</p> : returnOperations.rto.map((row) => <p className="text-sm" key={row.id}>AWB {row.awb_number} · {describeRtoPhaseLabel(row.phase)} · {row.reconciliation_status} · inspection {row.inspection_required ? "required" : "not required"} {row.inspection_required ? <button className="ml-2 rounded border px-2 py-0.5" type="button" onClick={() => run(async () => { await recordRtoPhysicalReceipt(row.id); setReturnOperations(await listReturnOperations()); })}>Record physical receipt</button> : null}</p>)}
        </div>
        {returnsPreview?.reverse ? <p className="text-sm">Reverse eligible: {returnsPreview.reverse.eligible || returnsPreview.reverse.ok ? "yes/preview" : "no"}. Separate reverse identity: yes. Execution {returnsPreview.gates?.reverseExecutionEnabled ? "ON" : "OFF"}.</p> : null}
        {returnsPreview?.inspection ? <p className="text-sm">Inspection: {returnsPreview.inspection.ok ? returnsPreview.inspection.outcome : returnsPreview.inspection.code}. Refunded: no. Inventory write: off.</p> : null}
        {returnsPreview?.message ? <p className="text-sm text-amber-700">{returnsPreview.message}</p> : null}
        <div className="space-y-2 rounded border bg-slate-50 p-3">
          <p className="font-medium">Authorized reverse pickup</p>
          <p className="text-sm text-gray-500">Loads the approved return and delivered order from the database. Confirmation is required. Reverse pickup is scheduled by booking. Do not request a second pickup. Physical receipt, refunds, and stock restoration stay separate and OFF. Effective reverse execution is {status?.reverseExecutionEnabled ? "ON" : "OFF"} (source {status?.reverseSourceGateEnabled ? "ON" : "OFF"}, runtime {status?.reverseRuntimeEnabled ? "ON" : "OFF"}, kill-switch {status?.reverseGateClosed ? "CLOSED" : "clear"}). Execution remains closed until separately approved.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <input aria-label="Approved return request id" className="rounded-lg border p-2" placeholder="Approved return request id" value={reverseForm.returnRequestId} onChange={(event) => setReverseForm({ ...reverseForm, returnRequestId: event.target.value })} />
            <input aria-label="Reverse order number" className="rounded-lg border p-2" placeholder="Order number" value={reverseForm.orderNumber} onChange={(event) => setReverseForm({ ...reverseForm, orderNumber: event.target.value })} />
            <input aria-label="Returned order item id" className="rounded-lg border p-2" placeholder="Order item id" value={reverseForm.orderItemId} onChange={(event) => setReverseForm({ ...reverseForm, orderItemId: event.target.value })} />
            <input aria-label="Returned quantity" className="rounded-lg border p-2" placeholder="Quantity" value={reverseForm.quantity} onChange={(event) => setReverseForm({ ...reverseForm, quantity: event.target.value })} />
            <input aria-label="Reverse booking reason" className="rounded-lg border p-2" placeholder="Reason" value={reverseForm.reason} onChange={(event) => setReverseForm({ ...reverseForm, reason: event.target.value })} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={reverseForm.confirm} onChange={(event) => setReverseForm({ ...reverseForm, confirm: event.target.checked })} /> Confirm reverse pickup booking</label>
          </div>
          <ActionToolbar>
            <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
              const preview = await previewDelhiveryReverseBooking({
                returnRequestId: Number(reverseForm.returnRequestId),
                orderNumber: reverseForm.orderNumber,
                items: [{ orderItemId: Number(reverseForm.orderItemId), quantity: Number(reverseForm.quantity) }],
              });
              setReversePreview(preview);
              setActionResult(preview.ok ? `Reverse preview valid for order ${preview.orderNumber}. Forward AWB ${preview.forwardAwb}.` : (preview.message || preview.code || "Reverse preview blocked."));
            })}>Preview reverse from database</button>
            <button className="rounded-lg border px-4 py-2" type="button" disabled={evaluateReverseBookingUi({
              reverseExecutionEnabled: status?.reverseExecutionEnabled === true,
              confirm: reverseForm.confirm,
              reason: reverseForm.reason,
              returnRequestId: reverseForm.returnRequestId,
              items: reverseForm.orderItemId ? [{ orderItemId: reverseForm.orderItemId, quantity: reverseForm.quantity }] : [],
            }).disabled} onClick={() => run(async () => {
              const ui = evaluateReverseBookingUi({
                reverseExecutionEnabled: status?.reverseExecutionEnabled === true,
                confirm: reverseForm.confirm,
                reason: reverseForm.reason,
                returnRequestId: reverseForm.returnRequestId,
                items: reverseForm.orderItemId ? [{ orderItemId: reverseForm.orderItemId, quantity: reverseForm.quantity }] : [],
              });
              if (ui.disabled) throw Object.assign(new Error(ui.reason), { code: ui.code });
              if (!window.confirm("Book reverse pickup for this approved return? This does not mark physical receipt, refund, or restore stock.")) return;
              const result = await bookDelhiveryReversePickup({
                returnRequestId: Number(reverseForm.returnRequestId),
                orderNumber: reverseForm.orderNumber,
                items: [{ orderItemId: Number(reverseForm.orderItemId), quantity: Number(reverseForm.quantity) }],
                confirm: true,
                reason: reverseForm.reason,
              });
              setReversePreview(result);
              setActionResult(result.ok
                ? `Reverse booked. Reverse AWB ${result.reverseAwb}. Forward AWB ${result.forwardAwb} preserved. Pickup requested separately: no.`
                : `${result.message || result.code || "Reverse booking blocked"}. Retry: no.`);
            })}>Book reverse pickup</button>
          </ActionToolbar>
          {reversePreview ? <p className="text-sm">Reverse {reversePreview.requestStatus || (reversePreview.ok ? "preview" : reversePreview.code)}. Forward AWB {reversePreview.forwardAwb || "n/a"}. Reverse AWB {reversePreview.reverseAwb || "none"}. Refunded: no. Stock restored: no. Second pickup: no.</p> : null}
        </div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">COD settlement and courier accounts</h2>
        <p className="text-sm text-gray-500">Delivered ≠ COD collected ≠ COD settled. Accounts posting and automatic settlement import stay OFF. Order 108 / AWB 48351010003194 estimate ₹89.21 and observed wallet ₹114 are not verified final expense. Estimated charges are never recorded as actual expenses. COD is marked settled only after verified bank-credit evidence.</p>
        <p className="text-sm">Finance persist {status?.financeImportExecutionEnabled ? "ON" : "OFF"}. Runtime {status?.financeImportRuntimeEnabled ? "ON" : "OFF"}. Kill-switch {status?.financeImportGateClosed ? "CLOSED" : "open"}. Provider format verified {status?.financeProviderFormatVerified ? "yes" : "no"}.</p>
        <p className="text-sm">Official finance import {status?.officialFinancePilotExecutionEnabled ? "ready" : "OFF"} for the approved document manifest. Preserved invoice {status?.officialFinancePilotInvoice || "EPL26522705"} batch {status?.officialFinancePilotPreservedBatchId || 1}. Runtime {status?.officialFinancePilotRuntimeEnabled ? "ON" : "OFF"}. Kill-switch {status?.officialFinancePilotGateClosed ? "CLOSED" : "open"}. Admin allowlist {status?.officialFinancePilotAdminAllowlistConfigured ? "configured" : "missing"}.</p>
        <ActionToolbar>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setFinanceDashboard(await getDelhiveryFinanceDashboard(financeFilter)))}>Finance dashboard</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => downloadFinanceCsv(`/admin/delhivery/finance/dashboard/export?${new URLSearchParams(financeFilter)}`, "delhivery-finance-dashboard.xlsx")}>Finance Excel export</button>
          <select className="rounded border px-2 py-1" value={financeFilter.settlementStatus} onChange={(event) => setFinanceFilter({ ...financeFilter, settlementStatus: event.target.value })} aria-label="Filter settlement status">
            <option value="">Any settlement</option>
            <option value="unsettled">Unsettled</option>
            <option value="partially_settled">Partially settled</option>
            <option value="settled">Settled</option>
            <option value="discrepancy">Discrepancy</option>
          </select>
          <select className="rounded border px-2 py-1" value={financeFilter.collectionStatus} onChange={(event) => setFinanceFilter({ ...financeFilter, collectionStatus: event.target.value })} aria-label="Filter collection status">
            <option value="">Any collection</option>
            <option value="not_collected">Not collected</option>
            <option value="partially_collected">Partially collected</option>
            <option value="collected">Collected</option>
          </select>
          <select className="rounded border px-2 py-1" value={financeFilter.paymentMode} onChange={(event) => setFinanceFilter({ ...financeFilter, paymentMode: event.target.value })} aria-label="Filter payment mode">
            <option value="">Any payment</option>
            <option value="cod">COD</option>
            <option value="partial-cod">Partial COD</option>
            <option value="prepaid">Prepaid</option>
          </select>
          <input className="rounded border px-2 py-1" placeholder="AWB filter" value={financeFilter.awb} onChange={(event) => setFinanceFilter({ ...financeFilter, awb: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Order filter" value={financeFilter.orderNumber} onChange={(event) => setFinanceFilter({ ...financeFilter, orderNumber: event.target.value })} />
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setAccountsPreview(await previewDelhiveryAccounts({ cod: { paymentMode: "partial-cod", orderTotal: "500.00", advance: "100.00", codDue: "400.00", collected: "400.00", providerRemittance: "400.00", bankReceipt: "0.00" }, expense: { forward: "99.00", rto: "40.00", gst: "18.00", walletRecharge: "500.00", customerShipping: "99.00", rtoIncludesForward: true }, rows: [], knownAwbs: [] })))}>Accounts preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => { const listed = await listDelhiveryCodReceivables(financeFilter); setCodReceivableRows(listed.rows || []); })}>COD receivables</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => { const listed = await listDelhiverySettlementDiscrepancies(); setDiscrepancyRows(listed.rows || []); })}>Discrepancies</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setBankMatchPreview(await previewDelhiveryBankCreditMatch({ settlements: [{ utr: "UTR1", remittance: "400.00" }], bankCredits: [{ bankReference: "UTR1", amount: "400.00", bankVerified: true }] })))}>Bank credit match preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setSettlementPreview(await previewDelhiverySettlementImport({ rows: [{ awb: "TESTAWB1", settlementReference: "SET-1", utr: "UTR1", remittance: "400.00", collected: "400.00", deduction: "0.00" }], knownAwbs: ["TESTAWB1"], ordersByAwb: { TESTAWB1: { id: 901, order_number: "901", payment_method: "Full COD", cod_due: "400.00" } } })))}>Settlement import preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => { const listed = await listDelhiveryWalletTransactions({ matchStatus: "unmatched" }); setWalletRows(listed.rows || []); setWalletPreview(await previewDelhiveryWalletImport({ rows: [{ walletReference: "W-DEMO-1", transactionType: "deduction", amount: "-10.00" }] })); })}>Wallet unmatched</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setInvoicePreview(await previewDelhiveryInvoiceImport({ rows: [{ invoiceReference: "INV-DEMO", chargeType: "forward", amount: "120.00", gst: "18.00", awbNumber: "TESTAWB1", mode: "surface", paymentMode: "cod", expenseDate: new Date().toISOString().slice(0, 10), state: "Delhi" }] })))}>Invoice import preview</button>
          <label className="rounded-lg border px-4 py-2 text-sm">
            Wallet Excel preview
            <input className="mt-1 block text-sm" type="file" accept={SPREADSHEET_ACCEPT} disabled={!financeAccess} onChange={(event) => run(async () => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const rows = await readSpreadsheetRows(file, { requiredAny: ["walletReference", "Wallet Reference", "reference"] });
              setWalletPreview(await previewDelhiveryWalletImport({ rows }));
            })} />
          </label>
          <label className="rounded-lg border px-4 py-2 text-sm">
            Settlement Excel preview
            <input className="mt-1 block text-sm" type="file" accept={SPREADSHEET_ACCEPT} disabled={!financeAccess} onChange={(event) => run(async () => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const rows = await readSpreadsheetRows(file, { requiredAny: ["awb", "AWB", "awbNumber"] });
              setSettlementPreview(await previewDelhiverySettlementImport({ rows }));
            })} />
          </label>
          <label className="rounded-lg border px-4 py-2 text-sm">
            Invoice Excel preview
            <input className="mt-1 block text-sm" type="file" accept={SPREADSHEET_ACCEPT} disabled={!financeAccess} onChange={(event) => run(async () => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const rows = await readSpreadsheetRows(file, { requiredAny: ["invoiceReference", "Invoice Reference", "invoice"] });
              setInvoicePreview(await previewDelhiveryInvoiceImport({ rows }));
            })} />
          </label>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => downloadFinanceCsv("/admin/delhivery/finance/wallet/export", "delhivery-wallet.csv")}>Wallet CSV export</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => downloadFinanceCsv("/admin/delhivery/finance/cod-receivables/export", "delhivery-cod-receivables.csv")}>COD CSV export</button>
        </ActionToolbar>

        <div className="space-y-2 rounded-lg border p-3">
          <label className="block text-sm">
            Official WalletReport preview
            <input
              className="mt-1 block text-sm"
              type="file"
              accept=".xlsx"
              disabled={!financeAccess || walletReportUpload.loading}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setWalletReportUpload({ loading: true, filename: file.name, error: null, preview: null });
                try {
                  const preview = await previewDelhiveryWalletReportUpload(file);
                  setWalletPreview(preview);
                  setWalletReportUpload({ loading: false, filename: file.name, error: null, preview });
                } catch (error) {
                  setWalletReportUpload({ loading: false, filename: file.name, error, preview: null });
                }
              }}
            />
          </label>
          {walletReportFeedback.loading ? <p className="text-sm text-gray-600">{walletReportFeedback.loadingText}</p> : null}
          {walletReportFeedback.filename ? <p className="text-sm">File: {walletReportFeedback.filename}</p> : null}
          {walletReportFeedback.validationErrors.length ? (
            <ul className="list-disc pl-5 text-sm text-amber-800">
              {walletReportFeedback.validationErrors.map((item) => <li key={item}>{item}</li>)}
            </ul>
          ) : null}
          {walletReportFeedback.success ? (
            <div className="space-y-1 text-sm text-emerald-800">
              <p>{walletReportFeedback.successText}</p>
              <p>Unique transactions {walletReportFeedback.uniqueTransactions}. Duplicate rows skipped {walletReportFeedback.duplicateCount}. Deductions {walletReportFeedback.deductions}. Refunds {walletReportFeedback.refunds}. Recharge {walletReportFeedback.recharge}. Closing {walletReportFeedback.closingBalance}. Reconciliation difference {walletReportFeedback.reconciliationDifference}. Summary difference {walletReportFeedback.summarySheetDifference}.</p>
            </div>
          ) : null}
        </div>

        <DelhiveryOfficialFinance enabled={financeAccess} status={status} />

        <FinanceCategoryReport report={financeDashboard?.categories} title="Stored finance by category" />
        {financeDashboard?.cod ? <p className="text-sm">COD expected {financeDashboard.cod.expectedCollection}. Collected {financeDashboard.cod.confirmedCollection}. Settled {financeDashboard.cod.settledAmount}. Outstanding {financeDashboard.cod.outstanding}. Razorpay advance {financeDashboard.cod.razorpayAdvance}. Actual courier expense {financeDashboard.expenses?.actual}. Forward {financeDashboard.expenses?.forward}. Reverse {financeDashboard.expenses?.reverse}. RTO {financeDashboard.expenses?.rto}. GST {financeDashboard.expenses?.gst}. Wallet unmatched {financeDashboard.wallet?.unmatched}. Persist {financeDashboard.gates?.financeImportPersistEnabled ? "ON" : "OFF"}.</p> : null}
        {accountsPreview?.cod ? <p className="text-sm">Mock COD due {accountsPreview.cod.storedCodDue}. Collection {accountsPreview.lifecycle?.collectionStatus}. Settlement {accountsPreview.lifecycle?.settlementStatus}. Bank verified {accountsPreview.cod.verifiedBankReceipt}. Paid: no. Posting {accountsPreview.gates?.accountsPostingEnabled ? "ON" : "OFF"}.</p> : null}
        {accountsPreview?.message ? <p className="text-sm text-amber-700">{accountsPreview.message}</p> : null}
        {bankMatchPreview ? <p className="text-sm">Bank match preview matched {bankMatchPreview.matched}, unmatched settlements {bankMatchPreview.unmatchedSettlements}. Settled without evidence: no.</p> : null}
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th className="p-2">Order</th><th className="p-2">AWB</th><th className="p-2">Mode</th><th className="p-2">Expected</th><th className="p-2">Collected</th><th className="p-2">Settled</th><th className="p-2">Outstanding</th><th className="p-2">Razorpay advance</th><th className="p-2">Delivery</th><th className="p-2">Collection</th><th className="p-2">Settlement</th></tr></thead>
            <tbody>{codReceivableRows.map((row) => <tr key={row.id} className="border-t"><td className="p-2">{row.orderNumber}</td><td className="p-2">{row.awbNumber}</td><td className="p-2">{row.paymentMode}</td><td className="p-2">{row.expectedCollection}</td><td className="p-2">{row.confirmedCollection}</td><td className="p-2">{row.settledAmount}</td><td className="p-2">{row.outstanding}</td><td className="p-2">{row.razorpayAdvance || "0.00"}</td><td className="p-2">{row.deliveryStatus}</td><td className="p-2">{row.collectionStatus}</td><td className="p-2">{row.settlementStatus}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th className="p-2">Wallet ref</th><th className="p-2">Type</th><th className="p-2">Amount</th><th className="p-2">AWB</th><th className="p-2">Match</th></tr></thead>
            <tbody>{walletRows.map((row) => <tr key={row.id} className="border-t"><td className="p-2">{row.walletReference}</td><td className="p-2">{row.transactionType}</td><td className="p-2">{row.amount}</td><td className="p-2">{row.awbNumber || "—"}</td><td className="p-2">{row.matchStatus}</td></tr>)}</tbody>
          </table>
        </div>
        {walletPreview ? <p className="text-sm">Wallet preview accepted {walletPreview.accepted}, unmatched {walletPreview.unmatched}, automatic import {walletPreview.automaticImportEnabled ? "ON" : "OFF"}.</p> : null}
        {settlementPreview ? <p className="text-sm">Settlement preview accepted {settlementPreview.accepted}, unmatched {settlementPreview.unmatched}, discrepancies {settlementPreview.discrepancies}.</p> : null}
        {invoicePreview ? <p className="text-sm">Invoice preview accepted {invoicePreview.accepted}, rejected {invoicePreview.rejected}. Estimate is never treated as actual. GST breakdown is validated when CGST, SGST, or IGST is supplied.</p> : null}
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th className="p-2">AWB</th><th className="p-2">Kind</th><th className="p-2">Status</th><th className="p-2">Discrepancy</th></tr></thead>
            <tbody>{discrepancyRows.map((row) => <tr key={row.id || `${row.kind || ""}-${row.awb_number || row.awbNumber}-${row.discrepancy_code || row.code || row.entry_status}`} className="border-t"><td className="p-2">{row.awb_number || row.awbNumber || "—"}</td><td className="p-2">{row.kind || "settlement"}</td><td className="p-2">{row.entry_status || row.entryStatus || "—"}</td><td className="p-2">{row.discrepancy_code || row.discrepancyCode || row.code || "—"}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Order lifecycle and notifications</h2>
        <p className="text-sm text-gray-500">Preview only. Order status, stock, payment, and customer messages stay unchanged. Notification enqueue/worker/email/SMS/WhatsApp execution gates remain closed. MailerCloud email and Nimbus SMS adapters are present; SMS still needs a DLT shipment template. WhatsApp remains unverified.</p>
        <p className="text-sm">MailerCloud: {status?.notificationAdapterReadiness?.mailerCloud?.adapter || "not reported"}. Nimbus SMS DLT required: {status?.notificationAdapterReadiness?.nimbusSms?.dltRequired === true ? "yes" : "unknown"}. WhatsApp ready: {status?.notificationAdapterReadiness?.nimbusWhatsapp?.ready === true ? "yes" : "no"}.</p>
        <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setLifecyclePreview(await previewDelhiveryLifecycle({ lifecycle: { event: "pickup_confirmed", order: { orderStatus: "Processing", deliveryMethod: "Standard", codDue: "400.00" }, parcels: [{ status: "booked" }, { status: "booked" }] }, notification: { event: "dispatched", orderNumber: "GC100", customerName: "Asha", awb: "TESTAWB1", channel: "email" } })))}>Lifecycle preview</button>
        {lifecyclePreview?.lifecycle ? <p className="text-sm">Current {lifecyclePreview.lifecycle.currentStatus}. Proposed {lifecyclePreview.lifecycle.proposedStatus || "none"}. Applied: no. Stock deducted: no. Notification sent: no.</p> : null}
        {lifecyclePreview?.message ? <p className="text-sm text-amber-700">{lifecyclePreview.message}</p> : null}
        <p className="text-sm">Enqueue {notificationCapabilities.enqueue}. Worker {notificationCapabilities.worker}. Email {notificationCapabilities.email}. SMS {notificationCapabilities.sms}. WhatsApp {notificationCapabilities.whatsapp}.</p>
        <ActionToolbar>
          <select className="rounded border px-2 py-1" value={notificationFilter.channel} onChange={(event) => setNotificationFilter({ ...notificationFilter, channel: event.target.value })} aria-label="Filter notification channel">
            <option value="">Any channel</option>
            <option value="email">Email</option>
            <option value="sms">SMS</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          <select className="rounded border px-2 py-1" value={notificationFilter.status} onChange={(event) => setNotificationFilter({ ...notificationFilter, status: event.target.value })} aria-label="Filter notification status">
            <option value="">Any status</option>
            <option value="pending">Pending</option>
            <option value="sent">Sent</option>
            <option value="failed">Failed</option>
            <option value="blocked">Blocked</option>
            <option value="reconciliation_required">Reconciliation Required</option>
          </select>
          <input className="rounded border px-2 py-1" placeholder="Order / AWB search" value={notificationFilter.q} onChange={(event) => setNotificationFilter({ ...notificationFilter, q: event.target.value })} />
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => {
            const listed = await listDelhiveryNotifications(notificationFilter);
            setNotificationRows(listed.rows || []);
            setNotificationMeta(listed);
          })}>Load notifications</button>
        </ActionToolbar>
        <p className="text-xs text-gray-500">Sent means provider acceptance only. Customer delivery is not confirmed here. Credentials are never shown.</p>
        {notificationMeta?.providerAcceptanceNote ? <p className="text-xs text-gray-500">{notificationMeta.providerAcceptanceNote}</p> : null}
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead><tr><th className="p-2">Order</th><th className="p-2">AWB</th><th className="p-2">Event</th><th className="p-2">Channel</th><th className="p-2">Template</th><th className="p-2">Status</th><th className="p-2">Attempts</th><th className="p-2">Last attempt (IST)</th><th className="p-2">Failure</th><th className="p-2">Retry</th></tr></thead>
            <tbody>
              {visibleNotifications.map((row) => (
                  <tr key={row.id || `${row.orderNumber}-${row.event}-${row.channel}-${row.lastAttemptAt}`}>
                    <td className="p-2">{row.orderNumber || "—"}</td>
                    <td className="p-2">{row.awb || "—"}</td>
                    <td className="p-2">{row.event || "—"}</td>
                    <td className="p-2">{row.channel || "—"}</td>
                    <td className="p-2">{row.template || "—"}</td>
                    <td className="p-2">{row.status}</td>
                    <td className="p-2">{row.attemptCount}</td>
                    <td className="p-2">{row.lastAttemptAt || "—"}</td>
                    <td className="p-2">{row.failureReason || "—"}</td>
                    <td className="p-2">
                      <button
                        className="underline disabled:no-underline disabled:text-gray-400"
                        type="button"
                        disabled={!row.retryAllowed || !row.id}
                        onClick={() => run(async () => {
                          const retried = await retryDelhiveryNotification(row.id);
                          setActionResult(retried.retried ? `Notification ${row.id} reset to pending.` : (retried.code || "Retry refused"));
                          const listed = await listDelhiveryNotifications(notificationFilter);
                          setNotificationRows(listed.rows || []);
                        })}
                      >
                        Retry
                      </button>
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Approved shipping policy</h2>
        <p className="text-sm text-gray-500">Surface is the default. Checkout integration stays disabled. Active checkout billing remains ₹99 below ₹1000 and free standard shipping from ₹1000. The confirmed contribution rule stays inactive until live checkout shipping is approved. After a later activation, merchandise of ₹1,000 or less pays the full applicable courier charge, and merchandise above ₹1,000 receives Golden Creation contribution of up to ₹99 of that applicable total, including courier shipping, COD handling and GST. COD handling and GST are not absorbed separately beyond the ₹99 cap. Full COD and Partial COD also require verified provider COD serviceability. Express is never selected automatically. PIN serviceability remains a documented admin check and does not by itself enable checkout.</p>
        <p className="text-sm">Checkout shipping live: {status?.checkoutShippingReadiness?.checkoutShippingLiveEnabled ? "ON" : "OFF"}. Active policy ₹{status?.checkoutShippingReadiness?.policy?.closedGateStandardBelowThousand || "99.00"} below ₹{status?.checkoutShippingReadiness?.policy?.closedGateFreeStandardFrom || "1000.00"}.</p>
        {financeAccess ? null : <p className="text-sm text-amber-800">Courier expense save, wallet, settlement, invoice, and COD reconciliation require the reports permission. Shipping staff can still preview labels, manifests, tracking, checkout policy, and returns.</p>}
        <ActionToolbar>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setPolicyPreview(await previewDelhiveryPolicy({ preview: true, subtotal: "800.00", mode: "surface", surfaceCost: "59.14", expressCost: "78.64" })))}>Surface preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" onClick={() => run(async () => setPolicyPreview(await previewDelhiveryPolicy({ preview: true, subtotal: "800.00", mode: "express", surfaceCost: "59.14", expressCost: "78.64", paymentMode: "prepaid", codHandlingSeparated: true, serviceable: true })))}>Express preview</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => setExpenseReport(await reportDelhiveryExpenses([{ state: "Delhi", pin: "110001", zone: "A", mode: "surface", paymentMode: "cod", estimated: "59.14", actual: "59.14", codHandling: "10.00", customerShipping: "99.00", gstIncluded: true }])))}>State expenses</button>
          <input className="rounded border px-2 py-1" placeholder="Filter state" value={expenseFilter.state} onChange={(event) => setExpenseFilter({ ...expenseFilter, state: event.target.value })} />
          <select className="rounded border px-2 py-1" value={expenseFilter.mode} onChange={(event) => setExpenseFilter({ ...expenseFilter, mode: event.target.value })}><option value="">Any mode</option><option value="surface">Surface</option><option value="express">Express</option></select>
          <input className="rounded border px-2 py-1" placeholder="AWB filter" value={expenseFilter.awb} onChange={(event) => setExpenseFilter({ ...expenseFilter, awb: event.target.value })} />
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => { const listed = await listCourierExpenses(expenseFilter); setExpenseRows(listed.rows || []); setExpenseReport(listed.report ? { rows: listed.report } : listed); })}>Saved expenses</button>
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={downloadExpenses}>Excel export</button>
          <input className="rounded border px-2 py-1" placeholder="State" value={expenseForm.state} onChange={(event) => setExpenseForm({ ...expenseForm, state: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Estimated (not actual)" value={expenseForm.estimated} onChange={(event) => setExpenseForm({ ...expenseForm, estimated: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Verified actual amount" value={expenseForm.actual} onChange={(event) => setExpenseForm({ ...expenseForm, actual: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="AWB" value={expenseForm.awbNumber} onChange={(event) => setExpenseForm({ ...expenseForm, awbNumber: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Invoice reference" value={expenseForm.invoiceReference || ""} onChange={(event) => setExpenseForm({ ...expenseForm, invoiceReference: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Order number" value={expenseForm.orderNumber} onChange={(event) => setExpenseForm({ ...expenseForm, orderNumber: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="COD fee" value={expenseForm.codHandling} onChange={(event) => setExpenseForm({ ...expenseForm, codHandling: event.target.value })} />
          <input className="rounded border px-2 py-1" placeholder="Weight adj" value={expenseForm.weightAdjustment} onChange={(event) => setExpenseForm({ ...expenseForm, weightAdjustment: event.target.value })} />
          <button className="rounded-lg border px-4 py-2" type="button" disabled={!financeAccess} onClick={() => run(async () => { const payload = { ...expenseForm, expenseDate: expenseForm.expenseDate || new Date().toISOString().slice(0, 10), verified: true }; if (expenseForm.id) await updateCourierExpense(expenseForm.id, payload); else await saveCourierExpense(payload); const listed = await listCourierExpenses(expenseFilter); setExpenseRows(listed.rows || []); setExpenseReport(listed.report ? { rows: listed.report } : listed); setExpenseForm({ ...expenseForm, id: "" }); })}>{expenseForm.id ? "Update expense" : "Save verified expense"}</button>
        </ActionToolbar>
        {policyPreview ? <p className="text-sm">Mode {policyPreview.selectedMode}. Standard {policyPreview.standardCharge}. Express extra {policyPreview.expressSurcharge || "0.00"}. Customer charge {policyPreview.customerCharge}. Checkout enabled: {policyPreview.checkoutEnabled ? "yes" : "no"}.</p> : null}
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-gray-500"><th className="p-2">State</th><th className="p-2">Mode</th><th className="p-2">Estimated</th><th className="p-2">Actual</th><th className="p-2">AWB</th><th className="p-2">Order</th><th className="p-2">Reverse</th><th className="p-2">RTO</th><th className="p-2">GST</th><th className="p-2">COD fee</th><th className="p-2">Customer ship</th><th className="p-2"></th></tr></thead>
            <tbody>{expenseRows.map((row) => <tr key={row.id} className="border-t"><td className="p-2">{row.state}</td><td className="p-2">{row.mode}</td><td className="p-2">{row.estimated}</td><td className="p-2">{row.actual}</td><td className="p-2">{row.awbNumber || "—"}</td><td className="p-2">{row.orderNumber || "—"}</td><td className="p-2">{row.reverse || "0.00"}</td><td className="p-2">{row.rto || "0.00"}</td><td className="p-2">{row.gst || "0.00"}</td><td className="p-2">{row.codHandling}</td><td className="p-2">{row.customerShipping}</td><td className="p-2"><button type="button" className="underline" onClick={() => setExpenseForm({ id: row.id, state: row.state, mode: row.mode, paymentMode: row.paymentMode, estimated: row.estimated, actual: row.actual, customerShipping: row.customerShipping, codHandling: row.codHandling, weightAdjustment: row.weightAdjustment || "0.00", fuel: row.fuel || "0.00", rto: row.rto || "0.00", reverse: row.reverse || "0.00", gst: row.gst || "0.00", awbNumber: row.awbNumber || "", orderNumber: row.orderNumber || "", expenseDate: row.expenseDate })}>Edit</button></td></tr>)}</tbody>
          </table>
        </div>
        {expenseReport?.rows?.[0] ? <p className="text-sm">Report {expenseReport.rows[0].state} {expenseReport.rows[0].pin}. Actual {expenseReport.rows[0].actual}. Net borne {expenseReport.rows[0].netBorne}. Estimate difference is reporting only.</p> : null}
      </section>
      <section className="space-y-2 rounded-xl border p-4">
        <h2 className="text-lg font-semibold">Pending courier operations</h2>
        <ul className="grid gap-2 sm:grid-cols-2">{status?.futureModules?.map((item) => <li key={item.name}><button className="w-full rounded-lg border px-3 py-2 text-left text-gray-400" type="button" disabled>{item.name} · {item.status}</button></li>)}</ul>
      </section>
    </div>
  );
}
