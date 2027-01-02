import { normalizeInventoryTransaction } from "./inventory-transaction-engine.js";

export const BUSY_API_CAPABILITIES = [
  "itemMaster",
  "stockStatus",
  "purchaseRegister",
  "salesRegister",
  "returns",
  "voucherDetails",
  "materialCentres",
  "modifiedTransactions",
];

export const BUSY_API_STATUS = {
  documentationPending: true,
  accessPending: true,
  networkEnabled: false,
  credentialsServerSide: true,
  inventedEndpoints: false,
  inventedAuthScheme: false,
  officialDocumentationReceived: false,
};

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createDisabledBusyNetworkAdapter() {
  return {
    kind: "busy_network_disabled",
    enabled: false,
    documentationPending: true,
    accessPending: true,
    async request() {
      throw httpError("BUSY API network adapter is disabled until official documentation and access are received", 409);
    },
  };
}

export function createFakeBusyTransport({
  pages = {},
  failTimes = 0,
  retryable = true,
} = {}) {
  const calls = [];
  let failures = 0;
  return {
    kind: "fake",
    calls,
    async fetch(request = {}) {
      calls.push({ ...request, at: Date.now() });
      if (failures < failTimes) {
        failures += 1;
        const error = new Error(retryable ? "Fake BUSY transport temporary failure" : "Fake BUSY transport permanent failure");
        error.retryable = retryable;
        throw error;
      }
      const capability = String(request.capability || "");
      const capabilityPages = pages[capability] || [{ records: [], nextCursor: null }];
      const cursor = request.cursor || "start";
      const page = capabilityPages.find((item) => String(item.cursor || "start") === String(cursor)) || capabilityPages[0];
      return {
        capability,
        records: page.records || [],
        nextCursor: page.nextCursor || null,
        checkpoint: page.checkpoint || request.checkpoint || null,
        idempotencyKey: request.idempotencyKey || null,
      };
    },
  };
}

function normalizeCapabilityRecord(capability, record = {}) {
  if (capability === "purchaseRegister" || capability === "salesRegister" || capability === "returns" || capability === "modifiedTransactions" || capability === "voucherDetails") {
    const importType = capability === "salesRegister" ? "sales" : capability === "purchaseRegister" ? "purchase" : "";
    return normalizeInventoryTransaction({
      ...record,
      importType,
      transactionType: record.transactionType,
      voucherType: record.voucherType,
      originalItemCode: record.itemCode || record.originalItemCode,
      voucherIdentity: record.voucherNo || record.billNo || record.voucherIdentity,
      voucherLineId: record.voucherLineId || record.lineId,
      transactionDate: record.voucherDate || record.date || record.transactionDate,
      quantity: record.quantity ?? record.qty,
      uom: record.uom || record.unit,
      materialCentre: record.materialCentre,
      websiteOrderRef: record.websiteOrderRef || record.orderNumber,
    }, { source: "busy_api_fake" });
  }
  return {
    capability,
    identity: record.itemCode || record.code || record.id || "",
    payload: record,
  };
}

export function createBusyApiConnector({
  transport,
  maxRetries = 3,
  networkEnabled = false,
} = {}) {
  const adapter = networkEnabled ? transport : (transport?.kind === "fake" ? transport : createDisabledBusyNetworkAdapter());
  const idempotency = new Map();
  const checkpoints = new Map();

  async function fetchPage({ capability, cursor = null, checkpoint = null, idempotencyKey = null } = {}) {
    if (!BUSY_API_CAPABILITIES.includes(capability)) {
      throw httpError(`Unsupported BUSY connector capability: ${capability}`, 422);
    }
    if (!networkEnabled && adapter.kind !== "fake") {
      throw httpError("BUSY API network adapter is disabled until official documentation and access are received", 409);
    }
    if (idempotencyKey && idempotency.has(idempotencyKey)) {
      return { ...idempotency.get(idempotencyKey), idempotentReplay: true };
    }
    let lastError = null;
    for (let attempt = 1; attempt <= Math.max(1, maxRetries); attempt += 1) {
      try {
        const response = adapter.kind === "fake"
          ? await adapter.fetch({ capability, cursor, checkpoint, idempotencyKey })
          : await adapter.request({ capability, cursor, checkpoint, idempotencyKey });
        const normalized = {
          capability,
          records: (response.records || []).map((record) => normalizeCapabilityRecord(capability, record)),
          nextCursor: response.nextCursor || null,
          checkpoint: response.checkpoint || checkpoint || null,
          attempt,
          networkEnabled: false,
        };
        if (normalized.checkpoint) checkpoints.set(capability, normalized.checkpoint);
        if (idempotencyKey) idempotency.set(idempotencyKey, normalized);
        return normalized;
      } catch (error) {
        lastError = error;
        if (error.retryable === false || attempt >= maxRetries) break;
      }
    }
    throw lastError || httpError("BUSY connector request failed", 502);
  }

  async function fetchAll(capability, { checkpoint = null, idempotencyPrefix = "" } = {}) {
    const records = [];
    let cursor = null;
    let pages = 0;
    do {
      pages += 1;
      const page = await fetchPage({
        capability,
        cursor,
        checkpoint: checkpoints.get(capability) || checkpoint,
        idempotencyKey: idempotencyPrefix ? `${idempotencyPrefix}:${cursor || "start"}` : null,
      });
      records.push(...page.records);
      cursor = page.nextCursor;
      if (pages > 50) throw httpError("BUSY connector pagination exceeded the bounded page limit", 409);
    } while (cursor);
    return {
      capability,
      records,
      pages,
      checkpoint: checkpoints.get(capability) || checkpoint || null,
      networkEnabled: false,
    };
  }

  return {
    capabilities: BUSY_API_CAPABILITIES,
    status: { ...BUSY_API_STATUS, networkEnabled: false },
    fetchPage,
    fetchAll,
    getCheckpoint: (capability) => checkpoints.get(capability) || null,
    setCheckpoint: (capability, value) => checkpoints.set(capability, value),
  };
}

export function busyApiIntegrationStatus() {
  return {
    ...BUSY_API_STATUS,
    capabilities: BUSY_API_CAPABILITIES,
    excelAdapterReady: true,
    fakeTransportReady: true,
    networkAdapter: "disabled",
    message: "BUSY API documentation and access are pending. Excel remains the active source. The network adapter stays disabled.",
  };
}
