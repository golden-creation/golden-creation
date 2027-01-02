import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
let server;
let Sidebar;

before(async () => {
  server = await createServer({
    configFile: false,
    root: path.resolve(here, "../.."),
    plugins: [react()],
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  Sidebar = (await server.ssrLoadModule("/src/components/Sidebar.jsx")).default;
});

after(async () => {
  await server?.close();
});

function renderSidebar(admin) {
  return renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(Sidebar, { admin, onLogout: () => {} })
    )
  );
}

const accounts = [
  { role: "Super Admin", permissions: [] },
  { role: "Technical Developer", permissions: [] },
  { role: "Staff", permissions: ["dashboard", "inventory"] },
  { role: "Staff", permissions: [] },
  { role: "Salesman", permissions: ["leads"] },
];

for (const account of accounts) {
  test(`sidebar shows Logout in a fixed footer for ${account.role} with ${account.permissions.length} permissions`, () => {
    const html = renderSidebar(account);
    const navEnd = html.indexOf("</nav>");
    assert.ok(navEnd > 0);
    assert.doesNotMatch(html.slice(0, navEnd), /Logout/);

    const footer = html.slice(navEnd);
    assert.match(footer, /data-sidebar-footer="true" class="shrink-0 /);
    assert.match(footer, /<button type="button" aria-label="Logout"/);
    assert.match(footer, /<svg[^>]*text-red-500/);
    assert.match(footer, />Logout<\/span>/);
    assert.match(html, /min-h-0 flex-1 overflow-y-auto/);
  });
}

test("sidebar logout keeps existing menu permissions", () => {
  const staff = renderSidebar({ role: "Staff", permissions: ["inventory"] });
  assert.match(staff, />Inventory</);
  assert.match(staff, />Profile Details</);
  assert.doesNotMatch(staff, />Order Management</);
  assert.doesNotMatch(staff, />Live Activity</);

  const superAdmin = renderSidebar({ role: "Super Admin", permissions: [] });
  assert.match(superAdmin, />Live Activity</);
  assert.match(superAdmin, />Order Management</);

  const developer = renderSidebar({ role: "Technical Developer", permissions: [] });
  assert.match(developer, />Activity Log</);
  assert.doesNotMatch(developer, />Live Activity</);
});

test("sidebar logout uses the shared admin session revocation handler", () => {
  const app = fs.readFileSync(path.join(here, "../App.jsx"), "utf8");
  const sidebar = fs.readFileSync(path.join(here, "../components/Sidebar.jsx"), "utf8");
  assert.match(app, /<Sidebar admin=\{admin\} onLogout=\{handleLogout\} \/>/);
  assert.match(app, /<Navbar admin=\{admin\} onLogout=\{handleLogout\} \/>/);
  assert.match(sidebar, /await onLogout\(\)/);
  assert.match(
    app,
    /const handleLogout = async \(\) => \{[\s\S]*?apiRequest\("\/admin\/logout", \{ method: "POST" \}\)[\s\S]*?clearAdminSession\(\);\s*setAdmin\(null\);\s*navigate\("\/login", \{ replace: true \}\);/
  );
});
