import mysql from "mysql2/promise";
import { seedStep49bIsolatedInventory } from "./step49b-seed-isolated-inventory.js";

const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  allowPublicKeyRetrieval: true,
});
const seeded = await seedStep49bIsolatedInventory(connection, process.env.DB_NAME);
console.log(JSON.stringify({ database: process.env.DB_NAME, port: Number(process.env.DB_PORT), seeded }));
await connection.end();
