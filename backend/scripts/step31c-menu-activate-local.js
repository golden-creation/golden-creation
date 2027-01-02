/**
 * STEP 31-C — Local menu activation for goldencreation_local only.
 * Backs up affected rows, applies idempotent updates + intended sort order.
 * No production connection.
 */
import "../config/load-env.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mysql from "mysql2/promise";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const INTENDED_TOP_ORDER = [
  "Art & Craft",
  "Computer & Electronics Accessories",
  "Office Stationery",
  "School Stationery",
  "Branded Pen",
  "All Products",
  "Shop Bundles",
  "Corporate Orders",
  "Shop By Brand",
];

async function main() {
  const dbName = String(process.env.DB_NAME || "");
  if (dbName !== "goldencreation_local") {
    throw new Error(`Refusing menu write: DB_NAME must be goldencreation_local (got ${dbName || "empty"})`);
  }

  const c = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    multipleStatements: true,
  });

  const [before] = await c.query(
    `SELECT id, title, type, reference_id, url, parent_id, mega_menu, sort_order, visibility, deleted_at, updated_at
       FROM menus
      WHERE id IN (35, 36)
         OR (deleted_at IS NULL AND parent_id IS NULL)
      ORDER BY COALESCE(parent_id, 0), sort_order, id`
  );

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(__dirname, "../../outputs/step31c-menu-backup");
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `menus-before-${stamp}.json`);
  fs.writeFileSync(
    backupPath,
    JSON.stringify(
      {
        database: dbName,
        backedUpAt: new Date().toISOString(),
        rows: before,
      },
      null,
      2
    )
  );

  await c.beginTransaction();
  try {
    await c.query(
      `UPDATE menus
          SET type = 'custom',
              reference_id = NULL,
              url = '/branded-pens',
              mega_menu = 0,
              visibility = 'Visible',
              updated_at = CURRENT_TIMESTAMP
        WHERE id = 36
          AND deleted_at IS NULL
          AND (
                type <> 'custom'
             OR reference_id IS NOT NULL
             OR LOWER(TRIM(COALESCE(url, ''))) <> '/branded-pens'
             OR visibility <> 'Visible'
             OR mega_menu <> 0
          )`
    );

    await c.query(
      `UPDATE menus
          SET visibility = 'Hidden',
              updated_at = CURRENT_TIMESTAMP
        WHERE id = 35
          AND deleted_at IS NULL
          AND visibility <> 'Hidden'`
    );

    // Guard: never insert a second Branded Pen if id 36 exists.
    const [[existing]] = await c.query(
      `SELECT id FROM menus WHERE deleted_at IS NULL AND LOWER(TRIM(title)) = 'branded pen' AND parent_id IS NULL LIMIT 1`
    );
    if (!existing) {
      throw new Error("Branded Pen menu id 36 missing; refusing to invent a duplicate without review");
    }

    const [tops] = await c.query(
      `SELECT id, title, sort_order, visibility
         FROM menus
        WHERE deleted_at IS NULL AND parent_id IS NULL`
    );
    const byTitle = new Map(
      tops.map((row) => [String(row.title || "").trim().toLowerCase(), row])
    );

    for (let index = 0; index < INTENDED_TOP_ORDER.length; index += 1) {
      const title = INTENDED_TOP_ORDER[index];
      const row = byTitle.get(title.toLowerCase());
      if (!row) continue;
      const sortOrder = (index + 1) * 10;
      await c.query(
        `UPDATE menus
            SET sort_order = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND (sort_order IS NULL OR sort_order <> ?)`,
        [sortOrder, row.id, sortOrder]
      );
    }

    await c.commit();
  } catch (error) {
    await c.rollback();
    throw error;
  }

  const [after] = await c.query(
    `SELECT id, title, type, reference_id, url, parent_id, mega_menu, sort_order, visibility
       FROM menus
      WHERE deleted_at IS NULL AND parent_id IS NULL
      ORDER BY sort_order, id`
  );
  const [affected] = await c.query(
    `SELECT id, title, type, reference_id, url, mega_menu, sort_order, visibility
       FROM menus WHERE id IN (35, 36) ORDER BY id`
  );

  const resultPath = path.join(backupDir, `menus-after-${stamp}.json`);
  fs.writeFileSync(
    resultPath,
    JSON.stringify({ database: dbName, backupPath, afterTopLevel: after, affected }, null, 2)
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        database: dbName,
        backupPath,
        resultPath,
        affected,
        visibleTopTitles: after.filter((row) => row.visibility === "Visible").map((row) => row.title),
      },
      null,
      2
    )
  );

  await c.end();
}

main().catch((error) => {
  console.error("MENU_ACTIVATE_FAIL", error.message);
  process.exit(1);
});
