/**
 * STEP 31-B — count branded pens using the same JS eligibility as the API.
 * Read-only. No writes.
 */
import "../config/load-env.js";
import mysql from "mysql2/promise";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  classifyCategoryForBrandedPens,
  resolveBrandedPenCategoryMap,
} from "../services/branded-pens.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const c = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  const [categories] = await c.query(
    `SELECT id, parent_id, name, status FROM categories WHERE COALESCE(status, 'Active') = 'Active'`
  );
  const map = resolveBrandedPenCategoryMap(categories);
  const eligible = new Set(map.eligibleCategoryIds);

  const classSummary = { included: 0, excluded: 0, ambiguous: 0, unrelated: 0 };
  for (const cat of categories) {
    const cls = classifyCategoryForBrandedPens(cat);
    if (cls.reason === "included_category") classSummary.included += 1;
    else if (cls.reason === "excluded_category") classSummary.excluded += 1;
    else if (cls.ambiguous) classSummary.ambiguous += 1;
    else classSummary.unrelated += 1;
  }

  const eligibleList = [...eligible];
  if (!eligibleList.length) {
    console.log(JSON.stringify({ eligibleCategoryCount: 0, total: 0 }, null, 2));
    await c.end();
    return;
  }

  const placeholders = eligibleList.map(() => "?").join(",");

  const [[eligibleCount]] = await c.query(
    `SELECT COUNT(DISTINCT p.id) AS total
       FROM products p
       JOIN brands b ON b.id = p.brand_id
      WHERE p.status = 'Active'
        AND p.deleted_at IS NULL
        AND b.deleted_at IS NULL
        AND COALESCE(b.status, 'Active') = 'Active'
        AND p.category_id IN (${placeholders})`,
    eligibleList
  );

  const [[missingBrand]] = await c.query(
    `SELECT COUNT(DISTINCT p.id) AS total
       FROM products p
      WHERE p.status = 'Active'
        AND p.deleted_at IS NULL
        AND (p.brand_id IS NULL OR p.brand_id = 0)
        AND p.category_id IN (${placeholders})`,
    eligibleList
  );

  const [[inactiveOrDeleted]] = await c.query(
    `SELECT COUNT(DISTINCT p.id) AS total
       FROM products p
      WHERE p.category_id IN (${placeholders})
        AND (p.status <> 'Active' OR p.deleted_at IS NOT NULL)`,
    eligibleList
  );

  const [byBrand] = await c.query(
    `SELECT b.id AS brand_id, b.name AS brand_name, COUNT(DISTINCT p.id) AS product_count
       FROM products p
       JOIN brands b ON b.id = p.brand_id
      WHERE p.status = 'Active'
        AND p.deleted_at IS NULL
        AND b.deleted_at IS NULL
        AND COALESCE(b.status, 'Active') = 'Active'
        AND p.category_id IN (${placeholders})
      GROUP BY b.id, b.name
      ORDER BY product_count DESC, b.name`,
    eligibleList
  );

  const [byCategory] = await c.query(
    `SELECT c.id AS category_id, c.name AS category_name, COUNT(DISTINCT p.id) AS product_count
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
      WHERE p.status = 'Active'
        AND p.deleted_at IS NULL
        AND b.deleted_at IS NULL
        AND COALESCE(b.status, 'Active') = 'Active'
        AND p.category_id IN (${placeholders})
      GROUP BY c.id, c.name
      ORDER BY product_count DESC, c.name`,
    eligibleList
  );

  const ambIds = map.ambiguousCategories.map((x) => Number(x.id)).filter(Boolean);
  let productsInAmbiguous = 0;
  if (ambIds.length) {
    const ambPh = ambIds.map(() => "?").join(",");
    const [[row]] = await c.query(
      `SELECT COUNT(DISTINCT p.id) AS total
         FROM products p
        WHERE p.status = 'Active'
          AND p.deleted_at IS NULL
          AND p.category_id IN (${ambPh})`,
      ambIds
    );
    productsInAmbiguous = Number(row.total);
  }

  // Category 440 inspection (legacy Brand/Branded Pen reference)
  const [[cat440]] = await c.query(
    `SELECT id, name, parent_id, status FROM categories WHERE id = 440`
  );
  const [[cat440Products]] = await c.query(
    `SELECT COUNT(*) AS total FROM products
      WHERE category_id = 440 AND status = 'Active' AND deleted_at IS NULL`
  );

  const report = {
    database: process.env.DB_NAME,
    categoryClassification: classSummary,
    eligibleCategoryCount: eligibleList.length,
    ambiguousCategoryEntries: map.ambiguousCategories,
    ambiguousCategoryUniqueCount: new Set(map.ambiguousCategories.map((x) => x.id)).size,
    productsInAmbiguousCategories: productsInAmbiguous,
    eligibleBrandedPenProductCount: Number(eligibleCount.total),
    excludedMissingBrand: Number(missingBrand.total),
    excludedInactiveOrDeleted: Number(inactiveOrDeleted.total),
    byBrand,
    byCategory,
    legacyCategory440: cat440 || null,
    legacyCategory440ActiveProducts: cat440 ? Number(cat440Products.total) : null,
    penTypeCategories: map.penTypeCategories,
  };

  const outPath = path.join(__dirname, "../../outputs/step31b-branded-pen-count.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log("WROTE", outPath);
  console.log(
    JSON.stringify(
      {
        eligibleBrandedPenProductCount: report.eligibleBrandedPenProductCount,
        excludedMissingBrand: report.excludedMissingBrand,
        excludedInactiveOrDeleted: report.excludedInactiveOrDeleted,
        ambiguousCategoryUniqueCount: report.ambiguousCategoryUniqueCount,
        productsInAmbiguousCategories: report.productsInAmbiguousCategories,
        eligibleCategoryCount: report.eligibleCategoryCount,
        categoryClassification: report.categoryClassification,
        legacyCategory440: report.legacyCategory440,
        legacyCategory440ActiveProducts: report.legacyCategory440ActiveProducts,
        byBrandTop15: byBrand.slice(0, 15),
        byCategoryTop15: byCategory.slice(0, 15),
      },
      null,
      2
    )
  );
  await c.end();
}

main().catch((e) => {
  console.error("FAIL", e.code || "", e.message);
  process.exit(1);
});
