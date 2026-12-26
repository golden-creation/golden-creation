import mysql from "mysql2";

let pool = null;
let poolClosed = false;
let initialization = null;
let queryTimeout = 15000;

function normalizeQueryArgs(values, callback) {
  if (typeof values === "function") {
    return { values: [], callback: values };
  }

  return {
    values: Array.isArray(values) ? values : [],
    callback,
  };
}

function invokeCallback(callback, error, results, fields) {
  if (typeof callback !== "function") {
    return;
  }

  queueMicrotask(() => callback(error, results, fields));
}

function safeInitError(error) {
  const wrapped = new Error("Default database initialization failed.");
  wrapped.code = error?.code || "DB_INIT_FAILED";
  return wrapped;
}

export function createLazyDatabase({
  mysqlImpl = mysql,
  loadEnvironment = async () => {
    await import("./load-env.js");
  },
  env = process.env,
  startupProbe = env.NODE_TEST_CONTEXT ? false : true,
} = {}) {
  let localPool = null;
  let localClosed = false;
  let localInit = null;
  let localQueryTimeout = 15000;

  async function initialize() {
    if (localClosed) {
      const error = new Error("Pool is closed.");
      error.code = "POOL_CLOSED";
      throw error;
    }
    if (localPool) return localPool;
    if (!localInit) {
      localInit = (async () => {
        await loadEnvironment();
        const connectTimeout = Number(env.DB_CONNECT_TIMEOUT_MS) || 10000;
        localQueryTimeout = Number(env.DB_QUERY_TIMEOUT_MS) || 15000;
        const created = mysqlImpl.createPool({
          host: env.DB_HOST || "localhost",
          user: env.DB_USER || "root",
          password: env.DB_PASSWORD || "",
          database: env.DB_NAME || "lekhanmart",
          port: Number(env.DB_PORT) || 3306,
          waitForConnections: true,
          connectionLimit: Number(env.DB_CONNECTION_LIMIT) || 10,
          queueLimit: 0,
          connectTimeout,
          // mysql2 3.27 no longer retrieves the server RSA key on a non-TLS
          // connection unless this is explicit. Local MariaDB/MySQL keep the
          // previous 3.24 connection behaviour on the trusted local path.
          allowPublicKeyRetrieval: true,
        });
        if (startupProbe) {
          await new Promise((resolve, reject) => {
            created.getConnection((error, connection) => {
              if (error) {
                reject(error);
                return;
              }
              connection.release();
              console.log("MySQL pool connected");
              resolve();
            });
          });
        }
        localPool = created;
        return created;
      })().catch((error) => {
        localInit = null;
        localPool = null;
        throw safeInitError(error);
      });
    }
    return localInit;
  }

  const client = {
    query(sql, values, callback) {
      const queryArgs = normalizeQueryArgs(values, callback);
      initialize().then((readyPool) => {
        const queryOptions = {
          sql,
          timeout: localQueryTimeout,
        };
        try {
          readyPool.query(queryOptions, queryArgs.values, (error, results, fields) => {
            invokeCallback(queryArgs.callback, error, results, fields);
          });
        } catch (error) {
          invokeCallback(queryArgs.callback, error);
        }
      }).catch((error) => {
        invokeCallback(queryArgs.callback, error);
      });
    },

    getConnection(callback) {
      initialize().then((readyPool) => {
        readyPool.getConnection(callback);
      }).catch((error) => {
        if (typeof callback === "function") callback(error);
      });
    },

    end(callback) {
      if (localClosed) {
        if (typeof callback === "function") queueMicrotask(() => callback());
        return;
      }
      localClosed = true;
      if (!localPool) {
        if (typeof callback === "function") queueMicrotask(() => callback());
        return;
      }
      localPool.end((error) => {
        if (typeof callback === "function") callback(error);
      });
    },

    inspect() {
      return {
        initialized: Boolean(localPool),
        closed: localClosed,
      };
    },
  };

  return client;
}

const db = createLazyDatabase();

if (process.env.NODE_TEST_CONTEXT) {
  const { after } = await import("node:test");
  after(() => new Promise((resolve, reject) => {
    db.end((error) => (error ? reject(error) : resolve()));
  }));
}

export default db;
