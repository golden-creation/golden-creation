import { SHEET_WORKSHEETS } from "./google-sheets-worksheets.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function headerRow(values) {
  return (values?.[0] || []).map((cell) => String(cell ?? "").trim());
}

function hasStaffData(values) {
  return (values || []).slice(1).some((row) => (row || []).some((cell) => String(cell ?? "").trim() !== ""));
}

function headersMatch(actual, expected) {
  if (!actual.length) return false;
  return expected.every((header, index) => actual[index] === header);
}

function columnIndex(headers, name) {
  return headers.findIndex((header) => header === name);
}

function staffEditableIndexes(worksheet) {
  const labels = {
    counted_quantity: "Counted Quantity",
    uom: "UOM",
    count_date: "Count Date",
    staff_remarks: "Staff Remarks",
    adjustment_request: "Adjustment Request",
  };
  return worksheet.staffInputFields.map((field) => columnIndex(worksheet.headers, labels[field])).filter((index) => index >= 0);
}

export function worksheetRangeTitle(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}

export function planWorksheetInitialization(spreadsheet, valueMap = {}) {
  const existing = new Map((spreadsheet.sheets || []).map((sheet) => [sheet.properties?.title, sheet]));
  const worksheets = SHEET_WORKSHEETS.map((worksheet) => {
    const sheet = existing.get(worksheet.title);
    const values = valueMap[worksheet.title] || [];
    const headers = headerRow(values);
    const staffData = hasStaffData(values);
    const missing = !sheet;
    const emptyHeaders = headers.length === 0 || headers.every((header) => !header);
    const matchingHeaders = headersMatch(headers, worksheet.headers);
    const legacySets = [
      ...(Array.isArray(worksheet.legacyHeaders) ? [worksheet.legacyHeaders] : []),
      ...(Array.isArray(worksheet.legacyHeaderSets) ? worksheet.legacyHeaderSets : []),
    ];
    const legacyHeaders = legacySets.some((set) => headersMatch(headers, set));
    const headerConflict = Boolean(sheet) && !emptyHeaders && !matchingHeaders && !legacyHeaders;
    const upgradeLegacyHeaders = legacyHeaders && !staffData;
    return {
      key: worksheet.key,
      title: worksheet.title,
      missing,
      staffDataPreserved: true,
      staffDataPresent: staffData,
      writeHeaders: missing || emptyHeaders || upgradeLegacyHeaders,
      headerConflict,
      freezeHeader: true,
      addFilter: !sheet?.basicFilter,
      protectSystemColumns: true,
      staffValidation: worksheet.staffInputFields.length > 0,
      conditionalFormatting: true,
      existingSheetId: sheet?.properties?.sheetId || null,
      existingProtectedCount: (sheet?.protectedRanges || []).length,
      existingConditionalCount: (sheet?.conditionalFormats || []).length,
      frozen: Number(sheet?.properties?.gridProperties?.frozenRowCount || 0) >= 1,
    };
  });
  return {
    spreadsheetId: spreadsheet.spreadsheetId,
    title: spreadsheet.properties?.title || "",
    worksheets,
    extraSheetsPreserved: (spreadsheet.sheets || [])
      .map((sheet) => sheet.properties?.title)
      .filter((title) => title && !SHEET_WORKSHEETS.some((worksheet) => worksheet.title === title)),
    neverDeletesStaffData: true,
    neverOverwritesStaffData: true,
  };
}

function protectedColumnRequests(sheetId, worksheet, existingProtectedCount) {
  if (existingProtectedCount > 0) return [];
  const editable = new Set(staffEditableIndexes(worksheet));
  const requests = [];
  worksheet.headers.forEach((header, index) => {
    if (editable.has(index)) return;
    requests.push({
      addProtectedRange: {
        protectedRange: {
          range: {
            sheetId,
            startRowIndex: 0,
            startColumnIndex: index,
            endColumnIndex: index + 1,
          },
          description: `Backend-owned ${header}`,
          warningOnly: false,
        },
      },
    });
  });
  return requests;
}

function validationRequests(sheetId, worksheet) {
  const requests = [];
  const quantityIndex = columnIndex(worksheet.headers, "Counted Quantity");
  const dateIndex = columnIndex(worksheet.headers, "Count Date");
  if (quantityIndex >= 0) {
    requests.push({
      setDataValidation: {
        range: {
          sheetId,
          startRowIndex: 1,
          startColumnIndex: quantityIndex,
          endColumnIndex: quantityIndex + 1,
        },
        rule: {
          condition: { type: "NUMBER_GREATER_THAN_EQ", values: [{ userEnteredValue: "0" }] },
          strict: true,
          showCustomUi: true,
        },
      },
    });
  }
  if (dateIndex >= 0) {
    requests.push({
      setDataValidation: {
        range: {
          sheetId,
          startRowIndex: 1,
          startColumnIndex: dateIndex,
          endColumnIndex: dateIndex + 1,
        },
        rule: {
          condition: { type: "DATE_IS_VALID" },
          strict: true,
          showCustomUi: true,
        },
      },
    });
  }
  return requests;
}

function toneFormatRequests(sheetId, worksheet, existingConditionalCount) {
  if (existingConditionalCount > 0) return [];
  const statusIndex = columnIndex(worksheet.headers, "Verification Status");
  if (statusIndex < 0) return [];
  const range = {
    sheetId,
    startRowIndex: 1,
    startColumnIndex: statusIndex,
    endColumnIndex: statusIndex + 1,
  };
  const tones = [
    { text: "green", color: { red: 0.72, green: 0.88, blue: 0.72 } },
    { text: "orange", color: { red: 0.98, green: 0.8, blue: 0.55 } },
    { text: "red", color: { red: 0.96, green: 0.7, blue: 0.7 } },
  ];
  return tones.map((tone) => ({
    addConditionalFormatRule: {
      index: 0,
      rule: {
        ranges: [range],
        booleanRule: {
          condition: { type: "TEXT_CONTAINS", values: [{ userEnteredValue: tone.text }] },
          format: { backgroundColor: tone.color },
        },
      },
    },
  }));
}

export async function readWorksheetValueMap(client, spreadsheet) {
  const titles = (spreadsheet.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);
  if (!titles.length) return {};
  const ranges = titles.map((title) => `${worksheetRangeTitle(title)}`);
  const batch = await client.batchGet(ranges);
  const valueMap = {};
  for (const [index, title] of titles.entries()) {
    valueMap[title] = batch.valueRanges?.[index]?.values || [];
  }
  return valueMap;
}

export async function initializeGoogleSheetsWorksheets(client, { apply = false } = {}) {
  if (!client) throw httpError("Google Sheets client is required", 422);
  const spreadsheet = await client.getSpreadsheet();
  const valueMap = await readWorksheetValueMap(client, spreadsheet);
  const plan = planWorksheetInitialization(spreadsheet, valueMap);
  if (!apply) {
    return {
      ...plan,
      applied: false,
      previewOnly: true,
      liveExecution: false,
      schedulerEnabled: false,
      credentialsExposed: false,
      staffDataDeleted: false,
      staffDataOverwritten: false,
    };
  }

  const createRequests = plan.worksheets.filter((item) => item.missing).map((item) => ({
    addSheet: { properties: { title: item.title, gridProperties: { frozenRowCount: 1 } } },
  }));
  if (createRequests.length) await client.batchUpdate(createRequests);

  const afterCreate = createRequests.length ? await client.getSpreadsheet() : spreadsheet;
  const headerWrites = [];
  for (const item of plan.worksheets) {
    if (item.headerConflict) continue;
    if (!item.writeHeaders) continue;
    const worksheet = SHEET_WORKSHEETS.find((sheet) => sheet.key === item.key);
    headerWrites.push({
      range: `${worksheetRangeTitle(item.title)}!1:1`,
      values: [worksheet.headers],
    });
  }
  if (headerWrites.length) await client.batchUpdateValues(headerWrites);

  const formatRequests = [];
  for (const worksheet of SHEET_WORKSHEETS) {
    const sheet = (afterCreate.sheets || []).find((item) => item.properties?.title === worksheet.title);
    if (!sheet) continue;
    const sheetId = sheet.properties.sheetId;
    const planned = plan.worksheets.find((item) => item.key === worksheet.key);
    if (Number(sheet.properties?.gridProperties?.frozenRowCount || 0) < 1) {
      formatRequests.push({
        updateSheetProperties: {
          properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
          fields: "gridProperties.frozenRowCount",
        },
      });
    }
    if (!sheet.basicFilter) {
      formatRequests.push({
        setBasicFilter: {
          filter: {
            range: {
              sheetId,
              startRowIndex: 0,
              startColumnIndex: 0,
              endColumnIndex: worksheet.headers.length,
            },
          },
        },
      });
    }
    formatRequests.push(...protectedColumnRequests(sheetId, worksheet, (sheet.protectedRanges || []).length));
    if (planned?.staffValidation) formatRequests.push(...validationRequests(sheetId, worksheet));
    formatRequests.push(...toneFormatRequests(sheetId, worksheet, (sheet.conditionalFormats || []).length));
  }
  if (formatRequests.length) await client.batchUpdate(formatRequests);

  const verified = await client.getSpreadsheet();
  const verifiedValues = await readWorksheetValueMap(client, verified);
  const after = planWorksheetInitialization(verified, verifiedValues);
  return {
    ...after,
    applied: true,
    previewOnly: false,
    liveExecution: false,
    schedulerEnabled: false,
    credentialsExposed: false,
    staffDataDeleted: false,
    staffDataOverwritten: false,
    headerConflicts: after.worksheets.filter((item) => item.headerConflict).map((item) => item.title),
    created: plan.worksheets.filter((item) => item.missing).map((item) => item.title),
  };
}
