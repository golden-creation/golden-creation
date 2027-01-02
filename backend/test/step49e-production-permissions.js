import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const routesPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../routes/admin.routes.js");

export function productionInventoryPermissions(routePath) {
  const source = fs.readFileSync(routesPath, "utf8");
  if (!source.includes('["/inventory", "inventory"]')) {
    throw new Error("Production inventory permission mapping is missing");
  }
  const pathName = String(routePath || "");
  if (pathName === "/inventory" || pathName.startsWith("/inventory/")) return ["inventory"];
  return [];
}
