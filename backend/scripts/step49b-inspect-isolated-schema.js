import mysql from "mysql2/promise";

const connection = await mysql.createConnection({
  host: "127.0.0.1",
  port: 3308,
  user: "gc_ci_user",
  password: "gc-ci-local-only",
  database: "gc_49b_itest",
  allowPublicKeyRetrieval: true,
});
const [stock] = await connection.query(
  "SELECT bucket, stock_on_hand, reserved_stock FROM product_stock_counts WHERE product_id = 1 ORDER BY bucket"
);
const [website] = await connection.query("SELECT stock_quantity FROM products WHERE id = 1");
const [sessions] = await connection.query("SELECT COUNT(*) AS n FROM inventory_count_sessions");
console.log(JSON.stringify({ stock, website: website[0], sessions: sessions[0].n }));
await connection.end();
