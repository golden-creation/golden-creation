import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { orderCounterMigrationAllowed } from "../services/order-number.service.js";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "order-number-counter.sql");

if (!orderCounterMigrationAllowed()) {
  console.error("Refusing to create the order number counter on the production database.");
  process.exit(1);
}

const statements = fs.readFileSync(scriptPath, "utf8")
  .split(/;\s*(?:\r?\n|$)/)
  .map((statement) => statement
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .trim())
  .filter(Boolean);

db.getConnection((error, connection) => {
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  const run = (index) => {
    if (index >= statements.length) {
      connection.release();
      console.log("Order number counter is ready on the isolated database.");
      process.exit(0);
      return;
    }
    connection.query(statements[index], (queryError) => {
      if (queryError) {
        connection.release();
        console.error(queryError.message);
        process.exit(1);
        return;
      }
      run(index + 1);
    });
  };
  run(0);
});
