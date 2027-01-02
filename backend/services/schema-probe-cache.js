const SCHEMA_PROBE = /^\s*SELECT\b[\s\S]*\bFROM\s+information_schema\./i;
const DDL = /^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE)\b/i;

export function createSchemaProbeCache() {
  const cache = new Map();
  return (query) => async (sql, values = []) => {
    const text = String(sql);
    if (DDL.test(text)) {
      cache.clear();
      return query(sql, values);
    }
    if (!SCHEMA_PROBE.test(text)) return query(sql, values);
    const key = `${text}\n${JSON.stringify(values)}`;
    if (!cache.has(key)) {
      const pending = Promise.resolve(query(sql, values));
      cache.set(key, pending);
      pending.catch(() => cache.delete(key));
    }
    const rows = await cache.get(key);
    return Array.isArray(rows) ? rows.map((row) => (row && typeof row === "object" ? { ...row } : row)) : rows;
  };
}
