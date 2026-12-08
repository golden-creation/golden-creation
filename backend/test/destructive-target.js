const TARGETS = {
  payment: { flag: "GC_PAY_DB_TEST", databases: new Set(["gc_pay_359"]) },
  import: { flag: "GC_IMPORT_DB_TEST", databases: new Set(["gc_import_359"]) },
  sequence: { flag: "ORDER_NUMBER_SEQUENCE_REQUIRED", databases: new Set(["gc_359_seq", "gc_ci_seq"]) },
};

const ALLOWED_PORTS = new Set([3308, 3312]);

export function assertDestructiveTarget({ purpose, env = process.env, identity = {} } = {}) {
  const target = TARGETS[purpose];
  if (!target) throw new Error(`Unknown destructive test purpose ${purpose || ""}`);
  if (env[target.flag] !== "1") throw new Error(`${purpose} destructive setup is not authorized`);
  const database = String(identity.database || env.DB_NAME || "");
  const host = String(identity.host || env.DB_HOST || "");
  const port = Number(identity.port || env.DB_PORT);
  const datadir = String(identity.datadir || "").toLowerCase();
  const version = String(identity.version || "");
  if (/golden/i.test(database) || database === "gc_ci" || database === "lekhanmart") {
    throw new Error(`${purpose} test refuses database ${database}`);
  }
  if (!target.databases.has(database)) throw new Error(`${purpose} test refuses database ${database}`);
  if (host !== "127.0.0.1") throw new Error(`${purpose} test refuses host ${host || "unset"}`);
  const ciSequence = purpose === "sequence" && database === "gc_ci_seq";
  if (ciSequence) {
    if (port !== 3306 || !datadir.includes("/var/lib/mysql") || datadir.includes("programdata")) {
      throw new Error(`${purpose} test refuses CI database location`);
    }
  } else if (!ALLOWED_PORTS.has(port)) throw new Error(`${purpose} test refuses port ${port || "unset"}`);
  if (!datadir) throw new Error(`${purpose} test requires a verified data directory`);
  const mysqlDir = datadir.includes("gc-reg-mysql8");
  const mariaDir = datadir.includes("mariadb-10.11.14-step370");
  if (!ciSequence && !mysqlDir && !mariaDir) throw new Error(`${purpose} test refuses data directory`);
  if (port === 3308 && (!mysqlDir || !version.startsWith("8."))) throw new Error(`${purpose} test refuses MySQL identity`);
  if (port === 3312 && (!mariaDir || !version.startsWith("10.11.14"))) throw new Error(`${purpose} test refuses MariaDB identity`);
  if (!identity.user) throw new Error(`${purpose} test requires a dedicated account check`);
  return true;
}
