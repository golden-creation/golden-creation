-- STEP 31-D — Production menu activation (DO NOT RUN until owner-approved)
-- Guarded / transactional / idempotent. Does NOT hardcode local menu IDs 35/36.
-- Preserves categories.id=440 and all product relationships (no category/product writes).
--
-- ============================================================================
-- READ-ONLY PREFLIGHT (required before any write)
-- ============================================================================
-- 1) Confirm database identity (must be production storefront DB, not local/staging):
--    SELECT DATABASE() AS db;
--
-- 2) Inventory candidate menu rows (do not assume IDs):
--    SELECT id, title, type, reference_id, url, parent_id, mega_menu, sort_order, visibility, deleted_at
--      FROM menus
--     WHERE deleted_at IS NULL
--       AND parent_id IS NULL
--       AND (
--             LOWER(TRIM(title)) IN ('branded pen', 'brand pen')
--          OR LOWER(TRIM(COALESCE(url,''))) IN ('/branded-pens', '/writing-essentials?category=440')
--          OR (type = 'category' AND reference_id = 440)
--       )
--     ORDER BY sort_order, id;
--
-- 3) Confirm category 440 still exists and is untouched by this script:
--    SELECT id, name, parent_id, status FROM categories WHERE id = 440;
--
-- 4) Capture current top-level ordering for rollback notes:
--    SELECT id, title, sort_order, visibility, type, url
--      FROM menus
--     WHERE deleted_at IS NULL AND parent_id IS NULL
--     ORDER BY sort_order, id;
--
-- Abort if:
--   - More than one Visible top-level "Branded Pen" already points at /branded-pens AND another
--     conflicting Visible "Branded Pen" also exists (manual review required).
--   - No clear "Branded Pen" / legacy "Brand Pen" identity can be resolved from title/url/reference.
--
-- Intended visible order (titles; sort_order assigned only when matching rows exist):
--   Art & Craft
--   Computer & Electronics Accessories
--   Office Stationery
--   School Stationery
--   Branded Pen
--   All Products
--   Shop Bundles
--   Corporate Orders
--   Shop By Brand

START TRANSACTION;

-- Resolve identities without hardcoding local IDs.
SET @branded_id := (
  SELECT id FROM menus
   WHERE deleted_at IS NULL
     AND parent_id IS NULL
     AND LOWER(TRIM(title)) = 'branded pen'
   ORDER BY
     CASE WHEN LOWER(TRIM(COALESCE(url,''))) = '/branded-pens' THEN 0 ELSE 1 END,
     CASE WHEN visibility = 'Visible' THEN 0 ELSE 1 END,
     id
   LIMIT 1
);

SET @legacy_brand_pen_id := (
  SELECT id FROM menus
   WHERE deleted_at IS NULL
     AND parent_id IS NULL
     AND LOWER(TRIM(title)) = 'brand pen'
     AND (
           LOWER(TRIM(COALESCE(url,''))) LIKE '%category=440%'
        OR reference_id = 440
        OR type = 'category'
     )
   ORDER BY id
   LIMIT 1
);

-- Safety: refuse to continue in this transaction if Branded Pen cannot be identified
-- and would otherwise require a blind insert without preflight review.
-- (Insert below remains gated; operators should STOP and review if @branded_id is NULL
--  after unexpected production naming.)

-- 1) Reuse existing Branded Pen → custom /branded-pens (clear category binding; keep row)
UPDATE menus
   SET type = 'custom',
       reference_id = NULL,
       url = '/branded-pens',
       mega_menu = 0,
       visibility = 'Visible',
       updated_at = CURRENT_TIMESTAMP
 WHERE id = @branded_id
   AND @branded_id IS NOT NULL
   AND deleted_at IS NULL
   AND (
         type <> 'custom'
      OR reference_id IS NOT NULL
      OR LOWER(TRIM(COALESCE(url, ''))) <> '/branded-pens'
      OR visibility <> 'Visible'
      OR mega_menu <> 0
   );

-- 2) Hide legacy "Brand Pen" only after identity confirmation above
UPDATE menus
   SET visibility = 'Hidden',
       updated_at = CURRENT_TIMESTAMP
 WHERE id = @legacy_brand_pen_id
   AND @legacy_brand_pen_id IS NOT NULL
   AND deleted_at IS NULL
   AND visibility <> 'Hidden';

-- 3) Insert only when no Branded Pen title exists at top level (idempotent)
SET @school_order := (
  SELECT COALESCE(MAX(sort_order), 50)
    FROM menus
   WHERE deleted_at IS NULL
     AND parent_id IS NULL
     AND LOWER(TRIM(title)) = 'school stationery'
);

INSERT INTO menus (
  title, type, reference_id, url, icon, image, parent_id,
  mega_menu, sort_order, visibility
)
SELECT
  'Branded Pen',
  'custom',
  NULL,
  '/branded-pens',
  NULL,
  NULL,
  NULL,
  0,
  COALESCE(@school_order, 50) + 5,
  'Visible'
WHERE @branded_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM menus
     WHERE deleted_at IS NULL
       AND parent_id IS NULL
       AND LOWER(TRIM(title)) = 'branded pen'
  );

-- Refresh branded id after possible insert
SET @branded_id := (
  SELECT id FROM menus
   WHERE deleted_at IS NULL
     AND parent_id IS NULL
     AND LOWER(TRIM(title)) = 'branded pen'
   ORDER BY id
   LIMIT 1
);

-- 4) Apply intended top-level sort_order only for titles that exist (admin-managed ordering)
UPDATE menus m
  JOIN (
    SELECT 'Art & Craft' AS title, 10 AS sort_order
    UNION ALL SELECT 'Computer & Electronics Accessories', 20
    UNION ALL SELECT 'Office Stationery', 30
    UNION ALL SELECT 'School Stationery', 40
    UNION ALL SELECT 'Branded Pen', 50
    UNION ALL SELECT 'All Products', 60
    UNION ALL SELECT 'Shop Bundles', 70
    UNION ALL SELECT 'Corporate Orders', 80
    UNION ALL SELECT 'Shop By Brand', 90
  ) intended ON LOWER(TRIM(m.title)) = LOWER(TRIM(intended.title))
   SET m.sort_order = intended.sort_order,
       m.updated_at = CURRENT_TIMESTAMP
 WHERE m.deleted_at IS NULL
   AND m.parent_id IS NULL
   AND (m.sort_order IS NULL OR m.sort_order <> intended.sort_order);

-- Post-write verification (run before COMMIT in reviewed sessions, or after):
-- SELECT @branded_id AS branded_id, @legacy_brand_pen_id AS legacy_brand_pen_id;
-- SELECT id, title, type, reference_id, url, sort_order, visibility, mega_menu
--   FROM menus
--  WHERE deleted_at IS NULL AND parent_id IS NULL
--  ORDER BY sort_order, id;

COMMIT;
