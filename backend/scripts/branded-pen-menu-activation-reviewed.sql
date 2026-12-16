-- STEP 31-C — Reviewed idempotent local menu activation plan
-- Applied locally to goldencreation_local via scripts/step31c-menu-activate-local.js (with backup).
-- Target: goldencreation_local only. No production.
--
-- Actual local findings (read-only verification):
--   menus.id=36  title='Branded Pen'  type=category  reference_id=440
--                url='/writing-essentials?category=440'  visibility=Visible
--   menus.id=35  title='Brand Pen'    type=category  reference_id=440
--                url='/writing-essentials?category=440'  visibility=Visible
--   categories.id=440 name='Branded Pen' (421 active products)
--
-- Navbar API already strips legacy title 'Brand Pen' / bare category=440 duplicates,
-- but keeps id=36. Frontend dropdowns are limited to Shop By Brand only.
--
-- Goal: reuse id=36 (do NOT insert a second Branded Pen). Point it at /branded-pens.
-- Hide legacy id=35 so admin list is clean. Preserve all other menu rows / children.
--
-- Schema compatibility (menus): id, title, type, reference_id, url, icon, image,
--   parent_id, mega_menu, sort_order, visibility, created_at, updated_at, deleted_at
--
-- NOTE: The older branded-pen-menu-activation.sql INSERT is a no-op when title
-- 'Branded Pen' already exists, so it would leave the wrong URL in place.

START TRANSACTION;

-- 1) Reuse existing Branded Pen (id resolved by title; fallback safe if already updated)
UPDATE menus
   SET type = 'custom',
       reference_id = NULL,
       url = '/branded-pens',
       mega_menu = 0,
       visibility = 'Visible',
       updated_at = CURRENT_TIMESTAMP
 WHERE deleted_at IS NULL
   AND LOWER(TRIM(title)) = 'branded pen'
   AND parent_id IS NULL
   AND (
         type <> 'custom'
      OR reference_id IS NOT NULL
      OR LOWER(TRIM(COALESCE(url, ''))) <> '/branded-pens'
      OR visibility <> 'Visible'
   );

-- 2) Hide legacy Brand Pen duplicate (do not hard-delete; child/orphan safety)
UPDATE menus
   SET visibility = 'Hidden',
       updated_at = CURRENT_TIMESTAMP
 WHERE deleted_at IS NULL
   AND LOWER(TRIM(title)) = 'brand pen'
   AND parent_id IS NULL
   AND visibility <> 'Hidden';

-- 3) Only if somehow neither title exists, insert once (idempotent guard)
SET @existing_branded := (
  SELECT id FROM menus
   WHERE deleted_at IS NULL
     AND LOWER(TRIM(title)) = 'branded pen'
     AND parent_id IS NULL
   LIMIT 1
);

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
WHERE @existing_branded IS NULL;

-- Verification (run after commit when approved):
-- SELECT id, title, type, reference_id, url, sort_order, visibility, mega_menu, parent_id
--   FROM menus
--  WHERE deleted_at IS NULL
--    AND (LOWER(title) LIKE '%brand%pen%' OR LOWER(title) = 'shop by brand' OR url LIKE '%branded-pens%')
--  ORDER BY sort_order, id;

COMMIT;
