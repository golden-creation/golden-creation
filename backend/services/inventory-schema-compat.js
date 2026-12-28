export const SCHEMA_KIND = {
  ABSENT: "absent",
  STEP43: "step43_synthetic",
  HISTORICAL: "historical_production",
  MIXED: "mixed_incompatible",
  UNKNOWN: "unknown_incompatible",
  INCOMPLETE: "historical_incomplete_evidence",
};

export const HISTORICAL_LINE_COLUMNS = [
  "id",
  "snapshot_id",
  "product_id",
  "external_item_code",
  "original_quantity",
  "original_unit",
  "factor_to_base",
  "base_quantity",
  "previous_base_quantity",
  "unit_config_version_id",
  "source_sheet",
  "source_row",
];

export const STEP43_LINE_COLUMNS = [
  "id",
  "snapshot_id",
  "item_code",
  "item_name",
  "uom",
  "opening_qty",
  "closing_qty",
  "source_row",
  "match_status",
  "product_id",
  "variant_id",
];

export const STEP43_SNAPSHOT_COLUMNS = [
  "id",
  "file_name",
  "file_sha256",
  "semantic_sha256",
  "snapshot_kind",
  "snapshot_date",
  "mapping_json",
  "imported_by",
  "imported_at",
  "row_count",
  "accepted_count",
  "rejected_count",
  "status",
  "synthetic_fixture",
];

export const VERIFIED_CONFIG_COLUMNS = [
  "id",
  "product_id",
  "version_no",
  "main_unit_id",
  "base_unit_id",
  "website_unit_id",
  "website_price",
  "quantity_precision",
  "quantity_increment",
  "allow_fractional",
  "change_type",
  "reason",
  "is_active",
  "effective_from",
  "created_by",
  "created_at",
];

export const VERIFIED_ALIAS_COLUMNS = [
  "id",
  "unit_id",
  "alias",
  "normalized_alias",
  "source_system",
  "created_by",
  "created_at",
];

export const VERIFIED_PRODUCT_UNIT_COLUMNS = [
  "stock_quantity",
  "active_unit_config_id",
  "busy_snapshot_at",
  "inventory_group",
  "inventory_imported",
];

export const VERIFIED_CONVERSION_COLUMNS = [
  "id",
  "config_version_id",
  "unit_id",
  "factor_to_base",
  "created_at",
];

export const VERIFIED_TRANSFER_LINE_COLUMNS = [
  "id",
  "transfer_id",
  "product_id",
  "entered_quantity",
  "entered_unit_code",
  "actual_unit_code",
  "factor_to_base",
  "base_quantity",
  "created_at",
];

export const VERIFIED_SNAPSHOT_PARENT_COLUMNS = [
  "id",
  "batch_id",
  "effective_cutoff",
  "source_name",
  "status",
  "actor_id",
  "created_at",
];

export const VERIFIED_LOCATION_COLUMNS = [
  "id",
  "code",
  "name",
  "stock_bucket",
  "website_eligible",
  "status",
];

export const VERIFIED_BTC_COLUMNS = [
  "product_id",
  "original_quantity",
  "remaining_quantity",
  "awaiting_sync_quantity",
  "quarantined_quantity",
  "quarantine_initialized_at",
  "suspected_location",
  "reason",
  "status",
  "created_by",
  "created_by_name",
  "resolved_at",
  "created_at",
  "updated_at",
];

export const VERIFIED_UNIT_MASTER_COLUMNS = [
  "id",
  "code",
  "print_name",
  "normalized_code",
  "measurement_category",
  "status",
  "created_by",
  "created_at",
  "updated_at",
];

export const VERIFIED_ACCOUNTING_VOUCHER_COLUMNS = [
  "id",
  "company_scope",
  "financial_year",
  "transaction_type",
  "series",
  "voucher_number",
  "source_id",
  "voucher_date",
  "party",
  "location_id",
  "amount_total",
  "line_total",
  "bill_total",
  "content_hash",
  "batch_id",
  "status",
  "stock_effect_status",
  "original_voucher_id",
  "correction_reason",
  "posted_by",
  "posted_at",
  "reversed_at",
];

export const VERIFIED_ACCOUNTING_VOUCHER_LINE_COLUMNS = [
  "id",
  "voucher_id",
  "line_no",
  "product_id",
  "external_item_code",
  "item_description",
  "location_id",
  "original_quantity",
  "original_unit",
  "factor_to_base",
  "base_quantity",
  "unit_config_version_id",
  "item_amount",
  "amount",
  "total",
  "bill_total",
  "stock_effect_status",
  "source_sheet",
  "source_row",
  "raw_json",
  "created_at",
];

export const VERIFIED_BTC_HISTORY_COLUMNS = [
  "id",
  "record_id",
  "action",
  "quantity",
  "suspected_location",
  "add_to_physical_count",
  "busy_reference",
  "notes",
  "previous_remaining_quantity",
  "new_remaining_quantity",
  "previous_awaiting_quantity",
  "new_awaiting_quantity",
  "performed_by",
  "actor",
  "external_event_key",
  "created_at",
];

export const HISTORICAL_EXISTING_TABLES = [
  "accounting_voucher_lines",
  "accounting_vouchers",
  "bill_to_cut_history",
  "bill_to_cut_records",
  "busy_stock_snapshots",
  "busy_stock_snapshot_lines",
  "inventory_import_batches",
  "inventory_import_profiles",
  "inventory_locations",
  "inventory_matching_queue",
  "inventory_physical_counts",
  "inventory_staged_rows",
  "inventory_stock_movements",
  "inventory_transfers",
  "inventory_transfer_lines",
  "inventory_unit_aliases",
  "inventory_unit_master",
  "product_unit_config_versions",
  "product_unit_conversions",
];

export const DUPLICATE_LEDGER_TABLES = [
  "inventory_item_map",
  "inventory_stock_transfers",
  "inventory_stock_transfer_lines",
  "inventory_stock_transfer_audit",
  "inventory_order_movements",
];

export const MISSING_PRODUCTION_EVIDENCE = [
  "approved current BUSY snapshot coverage and cutoff for current book stock",
  "inventory_physical_counts columns and semantics",
  "inventory_transfers header columns, status values, and movement semantics",
  "inventory_stock_movements columns and semantics",
  "inventory_import_batches, inventory_import_profiles, inventory_staged_rows, and inventory_matching_queue columns beyond runtime-discovered fields",
  "accounting voucher posting semantics remain unverified from column names and defaults",
  "bill_to_cut_history action semantics remain unverified from stored action values",
];

export function unwrapQueryResult(result) {
  if (!Array.isArray(result)) return [];
  if (result.length === 2 && Array.isArray(result[0]) && Array.isArray(result[1])) {
    return result[0];
  }
  return result;
}

export function asRowQuery(query) {
  return async (sql, values = []) => unwrapQueryResult(await query(sql, values));
}

export function normalizeSqlType(type) {
  return String(type || "")
    .toLowerCase()
    .replace(/\b(bigint|int|tinyint|smallint|mediumint)\(\d+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function isMissingSchemaError(error) {
  return error?.code === "ER_NO_SUCH_TABLE"
    || error?.errno === 1146
    || error?.code === "ER_BAD_FIELD_ERROR"
    || error?.errno === 1054;
}

function columnMap(rows) {
  const map = new Map();
  for (const row of rows) {
    map.set(String(row.column_name || row.COLUMN_NAME), {
      name: String(row.column_name || row.COLUMN_NAME),
      type: normalizeSqlType(row.column_type || row.COLUMN_TYPE),
      nullable: String(row.is_nullable || row.IS_NULLABLE || "").toUpperCase() === "YES",
      extra: String(row.extra || row.EXTRA || "").toLowerCase(),
      defaultValue: row.column_default ?? row.COLUMN_DEFAULT ?? null,
    });
  }
  return map;
}

function hasColumns(map, names) {
  return names.every((name) => map.has(name));
}

function missingColumns(map, names) {
  return names.filter((name) => !map.has(name));
}

async function tableExists(query, table) {
  const rows = await query(
    `SELECT 1 AS present
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
      LIMIT 1`,
    [table]
  );
  return Boolean(rows[0]);
}

async function loadColumns(query, table) {
  const rows = await query(
    `SELECT COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type, IS_NULLABLE AS is_nullable,
            COLUMN_DEFAULT AS column_default, EXTRA AS extra
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [table]
  );
  return columnMap(rows);
}

async function loadIndexes(query, table) {
  return query(
    `SELECT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq_in_index, COLUMN_NAME AS column_name
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
      ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    [table]
  );
}

async function loadForeignKeys(query, table) {
  // A scoped subquery avoids MariaDB scanning every schema for the referential constraints.
  return query(
    `SELECT kcu.CONSTRAINT_NAME AS constraint_name, kcu.COLUMN_NAME AS column_name,
            kcu.REFERENCED_TABLE_NAME AS referenced_table, kcu.REFERENCED_COLUMN_NAME AS referenced_column,
            (SELECT rc.DELETE_RULE
               FROM information_schema.REFERENTIAL_CONSTRAINTS rc
              WHERE rc.CONSTRAINT_SCHEMA = DATABASE()
                AND rc.TABLE_NAME = ?
                AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
              LIMIT 1) AS delete_rule
       FROM information_schema.KEY_COLUMN_USAGE kcu
      WHERE kcu.TABLE_SCHEMA = DATABASE()
        AND kcu.TABLE_NAME = ?
        AND kcu.REFERENCED_TABLE_NAME IS NOT NULL`,
    [table, table]
  );
}

function uniqueKeyPresent(indexes, columns, indexName = null) {
  const grouped = new Map();
  for (const row of indexes) {
    if (Number(row.non_unique) !== 0) continue;
    const name = String(row.index_name);
    const current = grouped.get(name) || [];
    current.push(String(row.column_name));
    grouped.set(name, current);
  }
  if (indexName) {
    const cols = grouped.get(indexName) || [];
    return cols.length === columns.length && columns.every((column, index) => cols[index] === column);
  }
  return [...grouped.values()].some((cols) => cols.length === columns.length && columns.every((column, index) => cols[index] === column));
}

function defaultLooksLikeOne(value) {
  if (value === null || value === undefined) return false;
  const text = String(value).replace(/^'+|'+$/g, "").trim();
  return /^1(?:\.0+)?$/.test(text);
}

function foreignKeyPresent(keys, column, table, referencedColumn = "id", deleteRule = null) {
  return keys.some((row) =>
    String(row.column_name) === column
    && String(row.referenced_table) === table
    && String(row.referenced_column) === referencedColumn
    && (deleteRule == null || String(row.delete_rule || "").toUpperCase() === String(deleteRule).toUpperCase())
  );
}

function typeCompatible(actual, expected) {
  const left = normalizeSqlType(actual);
  const right = normalizeSqlType(expected);
  if (left === right) return true;
  if (right === "bigint" && left.startsWith("bigint") && !left.includes("unsigned")) return true;
  if (right === "bigint unsigned" && left.includes("bigint") && left.includes("unsigned")) return true;
  if (right === "int" && (left === "int" || left.startsWith("int"))) return true;
  if (right === "tinyint" && left.startsWith("tinyint")) return true;
  if (right === "datetime" && (left === "datetime" || left.startsWith("datetime"))) return true;
  if (right === "timestamp" && left.startsWith("timestamp")) return true;
  if (right.startsWith("varchar(") && left.startsWith("varchar(")) return left === right;
  if (right.startsWith("decimal(") && left.startsWith("decimal(")) return left === right;
  if (right.startsWith("char(") && (left === right || left.startsWith("char(") && left === right)) return left === right;
  if (right === "text" && (left === "text" || left.startsWith("text"))) return true;
  if (right === "json") return left === "json" || left.startsWith("json") || left === "longtext";
  if (right === "date" && (left === "date" || left.startsWith("date"))) return true;
  return false;
}

function collectTypeIssues(columns, table, types) {
  const issues = [];
  for (const [name, type] of Object.entries(types)) {
    const column = columns.get(name);
    if (column && !typeCompatible(column.type, type)) {
      issues.push(`${table}.${name} type mismatch`);
    }
  }
  return issues;
}

export function connectionAsQuery(connection) {
  return (sql, values = []) => connection.query(sql, values);
}

function historicalLineShape(columns) {
  return hasColumns(columns, HISTORICAL_LINE_COLUMNS) && !columns.has("item_code") && !columns.has("closing_qty");
}

function step43LineShape(columns) {
  return hasColumns(columns, ["item_code", "closing_qty", "match_status", "uom"]);
}

export async function detectInventorySchema(queryLike) {
  const query = asRowQuery(queryLike);
  const tables = {};
  for (const table of [
    ...HISTORICAL_EXISTING_TABLES,
    "inventory_item_map",
    "inventory_mapping_profiles",
    "inventory_count_sessions",
    "inventory_stock_transfers",
    "inventory_order_movements",
    "inventory_import_previews",
  ]) {
    tables[table] = await tableExists(query, table);
  }

  const lineColumns = tables.busy_stock_snapshot_lines ? await loadColumns(query, "busy_stock_snapshot_lines") : new Map();
  const snapshotColumns = tables.busy_stock_snapshots ? await loadColumns(query, "busy_stock_snapshots") : new Map();
  const historicalLines = tables.busy_stock_snapshot_lines && historicalLineShape(lineColumns);
  const step43Lines = tables.busy_stock_snapshot_lines && step43LineShape(lineColumns);
  const step43Snapshots = tables.busy_stock_snapshots && hasColumns(snapshotColumns, ["file_sha256", "status", "snapshot_date"]);
  const issues = [];

  if ((historicalLines && step43Lines) || (historicalLines && step43Snapshots)) {
    issues.push("mixed historical and STEP 43 snapshot definitions");
  }

  if (!tables.busy_stock_snapshots && !tables.busy_stock_snapshot_lines && !tables.product_unit_config_versions && !tables.inventory_unit_master && !tables.product_unit_conversions) {
    if (tables.inventory_item_map || tables.inventory_mapping_profiles) {
      return {
        kind: SCHEMA_KIND.STEP43,
        tables,
        issues: [],
        currentBusyStockReadable: true,
        snapshotParentMetadataVerified: true,
        conversionFactorSourceVerified: true,
        missingEvidence: [],
      };
    }
    return {
      kind: SCHEMA_KIND.ABSENT,
      tables,
      issues: [],
      currentBusyStockReadable: false,
      snapshotParentMetadataVerified: false,
      conversionFactorSourceVerified: false,
      missingEvidence: [],
    };
  }

  if (step43Lines && step43Snapshots && !historicalLines) {
    return {
      kind: SCHEMA_KIND.STEP43,
      tables,
      issues: [],
      currentBusyStockReadable: true,
      snapshotParentMetadataVerified: true,
      conversionFactorSourceVerified: true,
      missingEvidence: [],
    };
  }

  if (step43Snapshots && !tables.busy_stock_snapshot_lines) {
    return {
      kind: SCHEMA_KIND.STEP43,
      tables,
      issues: [],
      currentBusyStockReadable: true,
      snapshotParentMetadataVerified: true,
      conversionFactorSourceVerified: true,
      missingEvidence: [],
    };
  }

  if (historicalLines) {
    const lineIndexes = await loadIndexes(query, "busy_stock_snapshot_lines");
    const lineKeys = await loadForeignKeys(query, "busy_stock_snapshot_lines");
    const requiredTypes = {
      id: "bigint",
      snapshot_id: "bigint",
      product_id: "int",
      external_item_code: "varchar(120)",
      original_quantity: "decimal(20,6)",
      original_unit: "varchar(80)",
      factor_to_base: "decimal(28,10)",
      base_quantity: "decimal(20,6)",
      previous_base_quantity: "decimal(20,6)",
      unit_config_version_id: "bigint",
      source_sheet: "varchar(190)",
      source_row: "int",
    };
    for (const [name, type] of Object.entries(requiredTypes)) {
      const column = lineColumns.get(name);
      if (!column || !typeCompatible(column.type, type)) {
        issues.push(`busy_stock_snapshot_lines.${name} type mismatch`);
      }
    }
    if (lineColumns.get("product_id")?.nullable) issues.push("busy_stock_snapshot_lines.product_id must be NOT NULL");
    if (!uniqueKeyPresent(lineIndexes, ["snapshot_id", "product_id"])) {
      issues.push("busy_stock_snapshot_lines unique snapshot_id/product_id is missing");
    }
    if (!foreignKeyPresent(lineKeys, "product_id", "products")) issues.push("busy_stock_snapshot_lines.product_id foreign key is missing");
    if (!foreignKeyPresent(lineKeys, "unit_config_version_id", "product_unit_config_versions")) {
      issues.push("busy_stock_snapshot_lines.unit_config_version_id foreign key is missing");
    }
    if (!foreignKeyPresent(lineKeys, "snapshot_id", "busy_stock_snapshots")) {
      issues.push("busy_stock_snapshot_lines.snapshot_id foreign key is missing");
    }

    if (!tables.busy_stock_snapshots || !snapshotColumns.has("id")) {
      issues.push("busy_stock_snapshots parent id is missing");
    } else if (!typeCompatible(snapshotColumns.get("id")?.type, "bigint") && !typeCompatible(snapshotColumns.get("id")?.type, "int")) {
      issues.push("busy_stock_snapshots.id type is unverified");
    }

    const missingDeps = [];
    if (tables.busy_stock_snapshots && snapshotColumns.has("id")) {
      const missingParent = missingColumns(snapshotColumns, VERIFIED_SNAPSHOT_PARENT_COLUMNS);
      if (missingParent.length) missingDeps.push(`busy_stock_snapshots.${missingParent.join(",")}`);
    }
    for (const table of [
      "inventory_unit_master",
      "inventory_unit_aliases",
      "product_unit_config_versions",
      "product_unit_conversions",
      "inventory_transfers",
      "inventory_transfer_lines",
      "inventory_locations",
      "bill_to_cut_records",
      "bill_to_cut_history",
      "accounting_vouchers",
      "accounting_voucher_lines",
    ]) {
      if (!tables[table]) missingDeps.push(table);
    }
    if (tables.product_unit_config_versions) {
      const configColumns = await loadColumns(query, "product_unit_config_versions");
      const missing = missingColumns(configColumns, VERIFIED_CONFIG_COLUMNS);
      if (missing.length) issues.push(`product_unit_config_versions missing ${missing.join(",")}`);
      const configTypes = {
        id: "bigint",
        product_id: "int",
        version_no: "int",
        main_unit_id: "bigint",
        base_unit_id: "bigint",
        website_unit_id: "bigint",
        website_price: "decimal(18,2)",
        quantity_precision: "tinyint",
        quantity_increment: "decimal(20,6)",
        allow_fractional: "tinyint",
        change_type: "varchar(40)",
        reason: "varchar(500)",
        is_active: "tinyint",
        effective_from: "datetime",
        created_by: "int",
      };
      for (const [name, type] of Object.entries(configTypes)) {
        const column = configColumns.get(name);
        if (column && !typeCompatible(column.type, type)) {
          issues.push(`product_unit_config_versions.${name} type mismatch`);
        }
      }
      const configIndexes = await loadIndexes(query, "product_unit_config_versions");
      if (!uniqueKeyPresent(configIndexes, ["product_id", "version_no"])) {
        issues.push("product_unit_config_versions unique product_id/version_no is missing");
      }
      const configKeys = await loadForeignKeys(query, "product_unit_config_versions");
      if (!foreignKeyPresent(configKeys, "product_id", "products")) {
        issues.push("product_unit_config_versions.product_id foreign key is missing");
      }
      for (const column of ["main_unit_id", "base_unit_id", "website_unit_id"]) {
        if (!foreignKeyPresent(configKeys, column, "inventory_unit_master")) {
          issues.push(`product_unit_config_versions.${column} foreign key is missing`);
        }
      }
      if (!foreignKeyPresent(configKeys, "created_by", "admins")) {
        issues.push("product_unit_config_versions.created_by foreign key is missing");
      }
    }
    if (tables.inventory_unit_aliases) {
      const aliasColumns = await loadColumns(query, "inventory_unit_aliases");
      const missing = missingColumns(aliasColumns, VERIFIED_ALIAS_COLUMNS);
      if (missing.length) issues.push(`inventory_unit_aliases missing ${missing.join(",")}`);
      const aliasTypes = {
        id: "bigint",
        unit_id: "bigint",
        alias: "varchar(80)",
        normalized_alias: "varchar(80)",
        source_system: "varchar(40)",
        created_by: "int",
      };
      for (const [name, type] of Object.entries(aliasTypes)) {
        const column = aliasColumns.get(name);
        if (column && !typeCompatible(column.type, type)) {
          issues.push(`inventory_unit_aliases.${name} type mismatch`);
        }
      }
      const aliasIndexes = await loadIndexes(query, "inventory_unit_aliases");
      if (!uniqueKeyPresent(aliasIndexes, ["normalized_alias"])) {
        issues.push("inventory_unit_aliases unique normalized_alias is missing");
      }
      const aliasKeys = await loadForeignKeys(query, "inventory_unit_aliases");
      if (!foreignKeyPresent(aliasKeys, "unit_id", "inventory_unit_master")) {
        issues.push("inventory_unit_aliases.unit_id foreign key is missing");
      }
      if (!foreignKeyPresent(aliasKeys, "created_by", "admins")) {
        issues.push("inventory_unit_aliases.created_by foreign key is missing");
      }
    }
    if (tables.inventory_unit_master) {
      const unitColumns = await loadColumns(query, "inventory_unit_master");
      const missing = missingColumns(unitColumns, VERIFIED_UNIT_MASTER_COLUMNS);
      if (missing.length) missingDeps.push(`inventory_unit_master.${missing.join(",")}`);
      issues.push(...collectTypeIssues(unitColumns, "inventory_unit_master", {
        id: "bigint",
        code: "varchar(40)",
        print_name: "varchar(80)",
        normalized_code: "varchar(80)",
        measurement_category: "varchar(30)",
        status: "varchar(20)",
        created_by: "int",
        created_at: "timestamp",
        updated_at: "timestamp",
      }));
      if (unitColumns.has("id") && unitColumns.get("id")?.nullable) issues.push("inventory_unit_master.id must be NOT NULL");
      const unitIndexes = await loadIndexes(query, "inventory_unit_master");
      if (!uniqueKeyPresent(unitIndexes, ["id"], "PRIMARY")) {
        issues.push("inventory_unit_master primary key is missing");
      }
      if (!uniqueKeyPresent(unitIndexes, ["normalized_code"])) {
        issues.push("inventory_unit_master unique normalized_code is missing");
      }
      const unitKeys = await loadForeignKeys(query, "inventory_unit_master");
      if (!foreignKeyPresent(unitKeys, "created_by", "admins")) {
        issues.push("inventory_unit_master.created_by foreign key is missing");
      }
    }
    if (tables.bill_to_cut_records) {
      const btcColumns = await loadColumns(query, "bill_to_cut_records");
      const missing = missingColumns(btcColumns, ["id", ...VERIFIED_BTC_COLUMNS]);
      if (missing.length) missingDeps.push(`bill_to_cut_records.${missing.join(",")}`);
    }
    if (tables.bill_to_cut_history) {
      const historyColumns = await loadColumns(query, "bill_to_cut_history");
      const missing = missingColumns(historyColumns, VERIFIED_BTC_HISTORY_COLUMNS);
      if (missing.length) missingDeps.push(`bill_to_cut_history.${missing.join(",")}`);
      issues.push(...collectTypeIssues(historyColumns, "bill_to_cut_history", {
        id: "int",
        record_id: "int",
        action: "varchar(80)",
        quantity: "decimal(14,3)",
        suspected_location: "varchar(30)",
        add_to_physical_count: "tinyint",
        busy_reference: "varchar(190)",
        notes: "text",
        previous_remaining_quantity: "decimal(14,3)",
        new_remaining_quantity: "decimal(14,3)",
        previous_awaiting_quantity: "decimal(14,3)",
        new_awaiting_quantity: "decimal(14,3)",
        performed_by: "int",
        actor: "varchar(190)",
        external_event_key: "varchar(255)",
        created_at: "timestamp",
      }));
      if (historyColumns.get("add_to_physical_count") && !historyColumns.get("add_to_physical_count")?.nullable) {
        issues.push("bill_to_cut_history.add_to_physical_count must be nullable");
      }
      if (historyColumns.get("external_event_key") && !historyColumns.get("external_event_key")?.nullable) {
        issues.push("bill_to_cut_history.external_event_key must be nullable");
      }
      const historyIndexes = await loadIndexes(query, "bill_to_cut_history");
      if (!uniqueKeyPresent(historyIndexes, ["id"], "PRIMARY")) {
        issues.push("bill_to_cut_history primary key is missing");
      }
      if (!uniqueKeyPresent(historyIndexes, ["external_event_key"])) {
        issues.push("bill_to_cut_history unique external_event_key is missing");
      }
      const historyKeys = await loadForeignKeys(query, "bill_to_cut_history");
      if (!foreignKeyPresent(historyKeys, "record_id", "bill_to_cut_records")) {
        issues.push("bill_to_cut_history.record_id foreign key is missing");
      }
      if (!foreignKeyPresent(historyKeys, "performed_by", "admins")) {
        issues.push("bill_to_cut_history.performed_by foreign key is missing");
      }
    }
    if (tables.accounting_vouchers) {
      const voucherColumns = await loadColumns(query, "accounting_vouchers");
      const missing = missingColumns(voucherColumns, VERIFIED_ACCOUNTING_VOUCHER_COLUMNS);
      if (missing.length) missingDeps.push(`accounting_vouchers.${missing.join(",")}`);
      issues.push(...collectTypeIssues(voucherColumns, "accounting_vouchers", {
        id: "bigint",
        company_scope: "varchar(120)",
        financial_year: "varchar(20)",
        transaction_type: "varchar(30)",
        series: "varchar(80)",
        voucher_number: "varchar(120)",
        source_id: "varchar(190)",
        voucher_date: "date",
        party: "varchar(255)",
        location_id: "bigint",
        amount_total: "decimal(18,2)",
        line_total: "decimal(18,2)",
        bill_total: "decimal(18,2)",
        content_hash: "char(64)",
        batch_id: "bigint",
        status: "varchar(30)",
        stock_effect_status: "varchar(30)",
        original_voucher_id: "bigint",
        correction_reason: "varchar(500)",
        posted_by: "int",
        posted_at: "timestamp",
        reversed_at: "datetime",
      }));
      if (voucherColumns.get("location_id") && !voucherColumns.get("location_id")?.nullable) {
        issues.push("accounting_vouchers.location_id must be nullable");
      }
      if (voucherColumns.get("original_voucher_id") && !voucherColumns.get("original_voucher_id")?.nullable) {
        issues.push("accounting_vouchers.original_voucher_id must be nullable");
      }
      const voucherIndexes = await loadIndexes(query, "accounting_vouchers");
      if (!uniqueKeyPresent(voucherIndexes, ["id"], "PRIMARY")) {
        issues.push("accounting_vouchers primary key is missing");
      }
      if (!uniqueKeyPresent(voucherIndexes, ["company_scope", "financial_year", "transaction_type", "series", "voucher_number", "source_id"])) {
        issues.push("accounting_vouchers unique voucher identity is missing");
      }
      const voucherKeys = await loadForeignKeys(query, "accounting_vouchers");
      if (!foreignKeyPresent(voucherKeys, "batch_id", "inventory_import_batches")) {
        issues.push("accounting_vouchers.batch_id foreign key is missing");
      }
      if (!foreignKeyPresent(voucherKeys, "location_id", "inventory_locations")) {
        issues.push("accounting_vouchers.location_id foreign key is missing");
      }
      if (!foreignKeyPresent(voucherKeys, "posted_by", "admins")) {
        issues.push("accounting_vouchers.posted_by foreign key is missing");
      }
      if (!foreignKeyPresent(voucherKeys, "original_voucher_id", "accounting_vouchers")) {
        issues.push("accounting_vouchers.original_voucher_id foreign key is missing");
      }
    }
    if (tables.accounting_voucher_lines) {
      const lineCols = await loadColumns(query, "accounting_voucher_lines");
      const missing = missingColumns(lineCols, VERIFIED_ACCOUNTING_VOUCHER_LINE_COLUMNS);
      if (missing.length) missingDeps.push(`accounting_voucher_lines.${missing.join(",")}`);
      issues.push(...collectTypeIssues(lineCols, "accounting_voucher_lines", {
        id: "bigint",
        voucher_id: "bigint",
        line_no: "int",
        product_id: "int",
        external_item_code: "varchar(120)",
        item_description: "varchar(500)",
        location_id: "bigint",
        original_quantity: "decimal(20,6)",
        original_unit: "varchar(80)",
        factor_to_base: "decimal(28,10)",
        base_quantity: "decimal(20,6)",
        unit_config_version_id: "bigint",
        item_amount: "decimal(18,2)",
        amount: "decimal(18,2)",
        total: "decimal(18,2)",
        bill_total: "decimal(18,2)",
        stock_effect_status: "varchar(30)",
        source_sheet: "varchar(190)",
        source_row: "int",
        raw_json: "json",
        created_at: "timestamp",
      }));
      const voucherLineIndexes = await loadIndexes(query, "accounting_voucher_lines");
      if (!uniqueKeyPresent(voucherLineIndexes, ["id"], "PRIMARY")) {
        issues.push("accounting_voucher_lines primary key is missing");
      }
      if (!uniqueKeyPresent(voucherLineIndexes, ["voucher_id", "line_no"])) {
        issues.push("accounting_voucher_lines unique voucher_id/line_no is missing");
      }
      const voucherLineKeys = await loadForeignKeys(query, "accounting_voucher_lines");
      if (!foreignKeyPresent(voucherLineKeys, "voucher_id", "accounting_vouchers")) {
        issues.push("accounting_voucher_lines.voucher_id foreign key is missing");
      }
      if (!foreignKeyPresent(voucherLineKeys, "product_id", "products")) {
        issues.push("accounting_voucher_lines.product_id foreign key is missing");
      }
      if (!foreignKeyPresent(voucherLineKeys, "location_id", "inventory_locations")) {
        issues.push("accounting_voucher_lines.location_id foreign key is missing");
      }
      if (!foreignKeyPresent(voucherLineKeys, "unit_config_version_id", "product_unit_config_versions")) {
        issues.push("accounting_voucher_lines.unit_config_version_id foreign key is missing");
      }
    }
    if (tables.inventory_locations) {
      const locationColumns = await loadColumns(query, "inventory_locations");
      const missing = missingColumns(locationColumns, VERIFIED_LOCATION_COLUMNS);
      if (missing.length) missingDeps.push(`inventory_locations.${missing.join(",")}`);
    }
    if (tables.product_unit_conversions) {
      const conversionColumns = await loadColumns(query, "product_unit_conversions");
      const missing = missingColumns(conversionColumns, VERIFIED_CONVERSION_COLUMNS);
      if (missing.length) issues.push(`product_unit_conversions missing ${missing.join(",")}`);
      const conversionTypes = {
        id: "bigint",
        config_version_id: "bigint",
        unit_id: "bigint",
        factor_to_base: "decimal(28,10)",
        created_at: "timestamp",
      };
      for (const [name, type] of Object.entries(conversionTypes)) {
        const column = conversionColumns.get(name);
        if (column && !typeCompatible(column.type, type)) {
          issues.push(`product_unit_conversions.${name} type mismatch`);
        }
      }
      if (conversionColumns.get("id")?.nullable) issues.push("product_unit_conversions.id must be NOT NULL");
      if (conversionColumns.get("config_version_id")?.nullable) issues.push("product_unit_conversions.config_version_id must be NOT NULL");
      if (conversionColumns.get("unit_id")?.nullable) issues.push("product_unit_conversions.unit_id must be NOT NULL");
      if (conversionColumns.get("factor_to_base")?.nullable) issues.push("product_unit_conversions.factor_to_base must be NOT NULL");
      if (conversionColumns.has("created_at") && !conversionColumns.get("created_at")?.nullable) {
        issues.push("product_unit_conversions.created_at must be nullable");
      }
      if (!String(conversionColumns.get("id")?.extra || "").includes("auto_increment")) {
        issues.push("product_unit_conversions.id must be AUTO_INCREMENT");
      }
      const conversionIndexes = await loadIndexes(query, "product_unit_conversions");
      if (!uniqueKeyPresent(conversionIndexes, ["id"], "PRIMARY")) {
        issues.push("product_unit_conversions primary key is missing");
      }
      if (!uniqueKeyPresent(conversionIndexes, ["config_version_id", "unit_id"], "uq_product_unit_conversion")) {
        issues.push("product_unit_conversions unique config_version_id/unit_id is missing");
      }
      const conversionKeys = await loadForeignKeys(query, "product_unit_conversions");
      if (!foreignKeyPresent(conversionKeys, "config_version_id", "product_unit_config_versions", "id", "CASCADE")) {
        issues.push("product_unit_conversions.config_version_id foreign key is missing");
      }
      if (!foreignKeyPresent(conversionKeys, "unit_id", "inventory_unit_master")) {
        issues.push("product_unit_conversions.unit_id foreign key is missing");
      }
    }
    if (tables.inventory_transfer_lines) {
      const transferColumns = await loadColumns(query, "inventory_transfer_lines");
      const missing = missingColumns(transferColumns, VERIFIED_TRANSFER_LINE_COLUMNS);
      if (missing.length) issues.push(`inventory_transfer_lines missing ${missing.join(",")}`);
      const transferTypes = {
        id: "bigint unsigned",
        transfer_id: "bigint unsigned",
        product_id: "int",
        entered_quantity: "decimal(18,6)",
        entered_unit_code: "varchar(40)",
        actual_unit_code: "varchar(40)",
        factor_to_base: "decimal(18,6)",
        base_quantity: "decimal(18,6)",
        created_at: "timestamp",
      };
      for (const [name, type] of Object.entries(transferTypes)) {
        const column = transferColumns.get(name);
        if (column && !typeCompatible(column.type, type)) {
          issues.push(`inventory_transfer_lines.${name} type mismatch`);
        }
      }
      for (const name of VERIFIED_TRANSFER_LINE_COLUMNS) {
        if (transferColumns.get(name)?.nullable) issues.push(`inventory_transfer_lines.${name} must be NOT NULL`);
      }
      if (!defaultLooksLikeOne(transferColumns.get("factor_to_base")?.defaultValue)) {
        issues.push("inventory_transfer_lines.factor_to_base default must remain the stored schema default");
      }
      const transferIndexes = await loadIndexes(query, "inventory_transfer_lines");
      if (!uniqueKeyPresent(transferIndexes, ["id"], "PRIMARY")) {
        issues.push("inventory_transfer_lines primary key is missing");
      }
      const transferKeys = await loadForeignKeys(query, "inventory_transfer_lines");
      if (!foreignKeyPresent(transferKeys, "transfer_id", "inventory_transfers")) {
        issues.push("inventory_transfer_lines.transfer_id foreign key is missing");
      }
      if (!foreignKeyPresent(transferKeys, "product_id", "products")) {
        issues.push("inventory_transfer_lines.product_id foreign key is missing");
      }
    }
    const productColumns = await loadColumns(query, "products");
    const missingProduct = missingColumns(productColumns, VERIFIED_PRODUCT_UNIT_COLUMNS);
    if (missingProduct.length) missingDeps.push(`products.${missingProduct.join(",")}`);
    else {
      if (!typeCompatible(productColumns.get("stock_quantity")?.type, "decimal(20,6)")) {
        issues.push("products.stock_quantity type mismatch");
      }
      if (!typeCompatible(productColumns.get("active_unit_config_id")?.type, "bigint") || !productColumns.get("active_unit_config_id")?.nullable) {
        issues.push("products.active_unit_config_id must be nullable BIGINT");
      }
      if (!typeCompatible(productColumns.get("busy_snapshot_at")?.type, "datetime") || !productColumns.get("busy_snapshot_at")?.nullable) {
        issues.push("products.busy_snapshot_at must be nullable DATETIME");
      }
      if (!typeCompatible(productColumns.get("inventory_group")?.type, "varchar(255)") || !productColumns.get("inventory_group")?.nullable) {
        issues.push("products.inventory_group must be nullable VARCHAR(255)");
      }
      if (!typeCompatible(productColumns.get("inventory_imported")?.type, "tinyint") || productColumns.get("inventory_imported")?.nullable) {
        issues.push("products.inventory_imported must be NOT NULL TINYINT");
      }
    }

    const snapshotParentMetadataVerified = hasColumns(snapshotColumns, VERIFIED_SNAPSHOT_PARENT_COLUMNS);

    if (issues.length) {
      return {
        kind: issues.some((issue) => issue.startsWith("mixed")) ? SCHEMA_KIND.MIXED : SCHEMA_KIND.UNKNOWN,
        tables,
        issues,
        currentBusyStockReadable: false,
        snapshotParentMetadataVerified: false,
        conversionFactorSourceVerified: false,
        missingEvidence: MISSING_PRODUCTION_EVIDENCE,
      };
    }
    if (missingDeps.length) {
      return {
        kind: SCHEMA_KIND.INCOMPLETE,
        tables,
        issues: missingDeps.map((item) => `missing ${item}`),
        currentBusyStockReadable: false,
        snapshotParentMetadataVerified: false,
        conversionFactorSourceVerified: false,
        missingEvidence: MISSING_PRODUCTION_EVIDENCE,
      };
    }
    return {
      kind: SCHEMA_KIND.HISTORICAL,
      tables,
      issues: ["current BUSY book stock remains unverified until an approved current snapshot establishes coverage and cutoff"],
      currentBusyStockReadable: false,
      snapshotParentMetadataVerified,
      conversionFactorSourceVerified: Boolean(tables.product_unit_conversions),
      missingEvidence: MISSING_PRODUCTION_EVIDENCE,
    };
  }

  if (tables.busy_stock_snapshot_lines || tables.busy_stock_snapshots || tables.inventory_unit_master || tables.product_unit_conversions) {
    return {
      kind: SCHEMA_KIND.UNKNOWN,
      tables,
      issues: ["inventory schema does not match the verified historical or STEP 43 definitions"],
      currentBusyStockReadable: false,
      snapshotParentMetadataVerified: false,
      conversionFactorSourceVerified: false,
      missingEvidence: MISSING_PRODUCTION_EVIDENCE,
    };
  }

  return {
    kind: SCHEMA_KIND.ABSENT,
    tables,
    issues: [],
    currentBusyStockReadable: false,
    snapshotParentMetadataVerified: false,
    conversionFactorSourceVerified: false,
    missingEvidence: [],
  };
}

export function isHistoricalSchema(detection) {
  return detection?.kind === SCHEMA_KIND.HISTORICAL || detection?.kind === SCHEMA_KIND.INCOMPLETE;
}

export function isUnsafeSchema(detection) {
  return [SCHEMA_KIND.MIXED, SCHEMA_KIND.UNKNOWN, SCHEMA_KIND.INCOMPLETE].includes(detection?.kind);
}

export function assertSafeInventorySchema(detection, { allowAbsent = true, allowStep43 = true, allowHistorical = true } = {}) {
  if (!detection) throw new Error("STOP: inventory schema detection is required");
  if (detection.kind === SCHEMA_KIND.ABSENT && allowAbsent) return detection;
  if (detection.kind === SCHEMA_KIND.STEP43 && allowStep43) return detection;
  if (detection.kind === SCHEMA_KIND.HISTORICAL && allowHistorical) return detection;
  const detail = detection.issues?.length ? detection.issues.join("; ") : detection.kind;
  throw new Error(`STOP: incompatible inventory schema ${detection.kind}: ${detail}`);
}

export async function refuseDuplicateInventoryLedgers(queryLike, detection) {
  if (detection?.kind !== SCHEMA_KIND.HISTORICAL && detection?.kind !== SCHEMA_KIND.INCOMPLETE) return [];
  const query = asRowQuery(queryLike);
  const created = [];
  for (const table of DUPLICATE_LEDGER_TABLES) {
    if (await tableExists(query, table)) created.push(table);
  }
  return created;
}

export async function assertStep43DdlAllowed(queryLike) {
  const query = typeof queryLike === "function" ? queryLike : connectionAsQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.ABSENT || detection.kind === SCHEMA_KIND.STEP43) return detection;
  const detail = detection.issues?.length ? detection.issues.join("; ") : detection.kind;
  throw new Error(`STOP: refusing STEP 43 DDL on ${detection.kind}: ${detail}`);
}

export function historicalSchemaBlocksCurrentBusy(detection) {
  return detection?.kind !== SCHEMA_KIND.STEP43 || detection?.currentBusyStockReadable !== true;
}

export async function refuseHistoricalInventoryWrite(queryLike, message = "Historical inventory records stay read-only") {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL || isUnsafeSchema(detection)) {
    const error = new Error(message);
    error.status = 409;
    throw error;
  }
  return detection;
}
