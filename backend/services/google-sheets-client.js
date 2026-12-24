import { JWT } from "google-auth-library";

export const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
export const GOOGLE_SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /"private_key"\s*:\s*"[^"]+"/gi,
  /GOOGLE_SHEETS_PRIVATE_KEY\s*[:=]\s*\S+/gi,
];

function httpError(message, status, extras = {}) {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extras);
  return error;
}

function truthy(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

export function googleSheetsNetworkEnabled(env = process.env) {
  return truthy(env.GOOGLE_SHEETS_NETWORK);
}

export function normalizeGooglePrivateKey(value) {
  return String(value || "").replace(/\\n/g, "\n").trim();
}

export function redactGoogleSheetsSecrets(value, env = process.env) {
  let text = String(value ?? "");
  const key = normalizeGooglePrivateKey(env.GOOGLE_SHEETS_PRIVATE_KEY);
  if (key) text = text.split(key).join("[redacted]");
  const compact = String(env.GOOGLE_SHEETS_PRIVATE_KEY || "").trim();
  if (compact) text = text.split(compact).join("[redacted]");
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[redacted]");
  return text;
}

export function publicGoogleSheetsError(error, env = process.env) {
  const status = Number(error?.status) || 500;
  const message = redactGoogleSheetsSecrets(error?.message || "Google Sheets request failed", env);
  return httpError(message, status, {
    quotaExceeded: Boolean(error?.quotaExceeded),
    permissionDenied: Boolean(error?.permissionDenied),
    retryable: Boolean(error?.retryable),
  });
}

export function mapGoogleSheetsHttpError(status, payload = {}, env = process.env) {
  const apiMessage = redactGoogleSheetsSecrets(
    payload?.error?.message || payload?.message || `Google Sheets HTTP ${status}`,
    env
  );
  if (status === 401) return httpError("Google Sheets authentication failed", 401);
  if (status === 403) {
    return httpError("Google Sheets permission denied. Share the spreadsheet with the service account as Editor.", 403, {
      permissionDenied: true,
    });
  }
  if (status === 404) return httpError("Google Sheets spreadsheet was not found", 404);
  if (status === 429) {
    return httpError("Google Sheets quota exceeded. Retry after the quota window.", 429, {
      quotaExceeded: true,
      retryable: true,
    });
  }
  if (status >= 500) return httpError(apiMessage || "Google Sheets service unavailable", 503, { retryable: true });
  return httpError(apiMessage, status >= 400 ? status : 502);
}

export function assertGoogleSheetsIdentity(env = process.env) {
  const clientEmail = String(env.GOOGLE_SHEETS_CLIENT_EMAIL || "").trim();
  const privateKey = normalizeGooglePrivateKey(env.GOOGLE_SHEETS_PRIVATE_KEY);
  const spreadsheetId = String(env.GOOGLE_SHEETS_SPREADSHEET_ID || "").trim();
  const missing = [];
  if (!clientEmail) missing.push("GOOGLE_SHEETS_CLIENT_EMAIL");
  if (!privateKey) missing.push("GOOGLE_SHEETS_PRIVATE_KEY");
  if (!spreadsheetId) missing.push("GOOGLE_SHEETS_SPREADSHEET_ID");
  if (missing.length) {
    throw httpError(`Missing Google Sheets configuration: ${missing.join(", ")}`, 422, { missing });
  }
  if (!/@.+\.iam\.gserviceaccount\.com$/i.test(clientEmail) && !clientEmail.includes("@")) {
    throw httpError("GOOGLE_SHEETS_CLIENT_EMAIL is not a service account email", 422);
  }
  return { clientEmail, privateKey, spreadsheetId };
}

export async function getGoogleSheetsAccessToken(env = process.env, options = {}) {
  const identity = assertGoogleSheetsIdentity(env);
  if (typeof options.getAccessToken === "function") {
    const token = await options.getAccessToken(identity);
    if (!token) throw httpError("Google Sheets authentication failed", 401);
    return String(token);
  }
  if (!googleSheetsNetworkEnabled(env) && !options.allowNetwork) {
    throw httpError("Real Google Sheets API calls stay disabled until owner-approved verification", 409);
  }
  try {
    const jwt = options.jwtClient || new JWT({
      email: identity.clientEmail,
      key: identity.privateKey,
      scopes: [GOOGLE_SHEETS_SCOPE],
    });
    const access = await jwt.getAccessToken();
    const token = access?.token || access;
    if (!token) throw httpError("Google Sheets authentication failed", 401);
    return String(token);
  } catch (error) {
    throw publicGoogleSheetsError(
      httpError(redactGoogleSheetsSecrets(error.message || "Google Sheets authentication failed", env), error.status || 401),
      env
    );
  }
}

async function sheetsRequest({ env, fetchImpl, getAccessToken, method, path, query, body, allowNetwork }) {
  const token = await getGoogleSheetsAccessToken(env, { getAccessToken, allowNetwork });
  const url = new URL(`${GOOGLE_SHEETS_API_BASE}${path}`);
  for (const [key, value] of Object.entries(query || {})) {
    if (Array.isArray(value)) value.forEach((item) => url.searchParams.append(key, item));
    else if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const fetchFn = fetchImpl || globalThis.fetch;
  let response;
  try {
    response = await fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    throw publicGoogleSheetsError(httpError(error.message || "Google Sheets network request failed", 503, { retryable: true }), env);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw mapGoogleSheetsHttpError(response.status, payload, env);
  return payload;
}

export function createGoogleSheetsApiClient(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl;
  const getAccessToken = options.getAccessToken;
  const allowNetwork = Boolean(options.allowNetwork);
  const spreadsheetId = () => String(options.spreadsheetId || env.GOOGLE_SHEETS_SPREADSHEET_ID || "").trim();

  async function request(method, path, query, body) {
    if (!allowNetwork && !getAccessToken && !googleSheetsNetworkEnabled(env)) {
      throw httpError("Real Google Sheets API calls stay disabled until owner-approved verification", 409);
    }
    return sheetsRequest({
      env,
      fetchImpl,
      getAccessToken,
      method,
      path,
      query,
      body,
      allowNetwork: allowNetwork || Boolean(getAccessToken) || googleSheetsNetworkEnabled(env),
    });
  }

  return {
    kind: "google_sheets_api",
    credentialsExposed: false,
    live: false,
    async getSpreadsheet(id = spreadsheetId()) {
      return request("GET", `/${encodeURIComponent(id)}`, {
        fields: "spreadsheetId,properties.title,sheets.properties,sheets.protectedRanges,sheets.basicFilter,sheets.conditionalFormats",
      });
    },
    async batchGet(ranges, id = spreadsheetId()) {
      return request("GET", `/${encodeURIComponent(id)}/values:batchGet`, {
        ranges,
        majorDimension: "ROWS",
        valueRenderOption: "UNFORMATTED_VALUE",
      });
    },
    async batchUpdate(requests, id = spreadsheetId()) {
      return request("POST", `/${encodeURIComponent(id)}:batchUpdate`, null, {
        requests,
        includeSpreadsheetInResponse: false,
      });
    },
    async batchUpdateValues(data, id = spreadsheetId()) {
      return request("POST", `/${encodeURIComponent(id)}/values:batchUpdate`, null, {
        valueInputOption: "RAW",
        data,
      });
    },
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createMemoryGoogleSheetsClient(seed = {}) {
  const spreadsheet = {
    spreadsheetId: seed.spreadsheetId || "mock-gc-inventory",
    properties: { title: seed.title || "Golden Creation Inventory" },
    sheets: clone(seed.sheets || []),
    values: clone(seed.values || {}),
    modifiedToken: seed.modifiedToken || "snapshot-1",
  };
  const state = {
    quotaExceeded: Boolean(seed.quotaExceeded),
    permissionDenied: Boolean(seed.permissionDenied),
    failNextWrite: Boolean(seed.failNextWrite),
    authFailed: Boolean(seed.authFailed),
    calls: [],
  };

  function sheetByTitle(title) {
    return spreadsheet.sheets.find((sheet) => sheet.properties?.title === title);
  }

  function ensureValues(title) {
    if (!spreadsheet.values[title]) spreadsheet.values[title] = [];
    return spreadsheet.values[title];
  }

  function guard() {
    if (state.authFailed) throw httpError("Google Sheets authentication failed", 401);
    if (state.permissionDenied) {
      throw httpError("Google Sheets permission denied. Share the spreadsheet with the service account as Editor.", 403, {
        permissionDenied: true,
      });
    }
    if (state.quotaExceeded) {
      throw httpError("Google Sheets quota exceeded. Retry after the quota window.", 429, {
        quotaExceeded: true,
        retryable: true,
      });
    }
  }

  return {
    kind: "memory_google_sheets",
    credentialsExposed: false,
    live: false,
    spreadsheet,
    state,
    async getSpreadsheet() {
      guard();
      state.calls.push({ method: "getSpreadsheet" });
      return {
        spreadsheetId: spreadsheet.spreadsheetId,
        properties: spreadsheet.properties,
        sheets: spreadsheet.sheets.map((sheet) => ({
          properties: sheet.properties,
          protectedRanges: sheet.protectedRanges || [],
          basicFilter: sheet.basicFilter || null,
          conditionalFormats: sheet.conditionalFormats || [],
        })),
        modifiedToken: spreadsheet.modifiedToken,
      };
    },
    async batchGet(ranges) {
      guard();
      state.calls.push({ method: "batchGet", ranges });
      return {
        spreadsheetId: spreadsheet.spreadsheetId,
        valueRanges: (ranges || []).map((range) => {
          const title = String(range).split("!")[0].replace(/^'|'$/g, "");
          return { range, values: clone(ensureValues(title)) };
        }),
      };
    },
    async batchUpdate(requests) {
      guard();
      if (state.failNextWrite) {
        state.failNextWrite = false;
        throw httpError("Google Sheets write failed", 503, { retryable: true });
      }
      state.calls.push({ method: "batchUpdate", count: (requests || []).length });
      for (const request of requests || []) {
        if (request.addSheet) {
          const title = request.addSheet.properties?.title;
          if (!sheetByTitle(title)) {
            const sheetId = spreadsheet.sheets.length + 1;
            spreadsheet.sheets.push({
              properties: {
                sheetId,
                title,
                gridProperties: { frozenRowCount: 0, rowCount: 1000, columnCount: 26 },
              },
              protectedRanges: [],
              conditionalFormats: [],
            });
            ensureValues(title);
          }
        }
        const sheetId = request.updateSheetProperties?.properties?.sheetId
          ?? request.setBasicFilter?.filter?.range?.sheetId
          ?? request.addProtectedRange?.protectedRange?.range?.sheetId
          ?? request.setDataValidation?.range?.sheetId
          ?? request.addConditionalFormatRule?.rule?.ranges?.[0]?.sheetId;
        const sheet = spreadsheet.sheets.find((item) => item.properties.sheetId === sheetId);
        if (request.updateSheetProperties && sheet) {
          sheet.properties = {
            ...sheet.properties,
            ...request.updateSheetProperties.properties,
            gridProperties: {
              ...(sheet.properties.gridProperties || {}),
              ...(request.updateSheetProperties.properties.gridProperties || {}),
            },
          };
        }
        if (request.setBasicFilter && sheet) sheet.basicFilter = request.setBasicFilter.filter;
        if (request.addProtectedRange && sheet) {
          sheet.protectedRanges = [...(sheet.protectedRanges || []), request.addProtectedRange.protectedRange];
        }
        if (request.addConditionalFormatRule && sheet) {
          sheet.conditionalFormats = [...(sheet.conditionalFormats || []), request.addConditionalFormatRule.rule];
        }
        if (request.setDataValidation && sheet) {
          sheet.validations = [...(sheet.validations || []), request.setDataValidation];
        }
      }
      spreadsheet.modifiedToken = `snapshot-${state.calls.length + 1}`;
      return { replies: (requests || []).map(() => ({})) };
    },
    async batchUpdateValues(data) {
      guard();
      if (state.failNextWrite) {
        state.failNextWrite = false;
        throw httpError("Google Sheets write failed", 503, { retryable: true });
      }
      state.calls.push({ method: "batchUpdateValues", count: (data || []).length });
      for (const item of data || []) {
        const title = String(item.range).split("!")[0].replace(/^'|'$/g, "");
        const rows = ensureValues(title);
        const values = item.values || [];
        if (/!1:1$/.test(item.range) || /!A1:/.test(item.range)) {
          rows[0] = values[0] || [];
        } else {
          for (const [index, row] of values.entries()) rows[index] = row;
        }
      }
      spreadsheet.modifiedToken = `snapshot-${state.calls.length + 1}`;
      return { totalUpdatedRows: (data || []).length };
    },
  };
}
