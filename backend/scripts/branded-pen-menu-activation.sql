-- STEP 31-A — Branded Pen menu activation (reviewed separately; do NOT run on production without approval)
-- Inserts a Visible top-level "Branded Pen" item after School Stationery when missing.
-- Does not delete subcategory menu rows. Does not invent category IDs.

START TRANSACTION;

SET @existing := (
  SELECT id
    FROM menus
   WHERE deleted_at IS NULL
     AND LOWER(TRIM(title)) = 'branded pen'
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
WHERE @existing IS NULL;

COMMIT;

-- Optional verification:
-- SELECT id, title, url, sort_order, visibility, mega_menu, parent_id
--   FROM menus
--  WHERE deleted_at IS NULL AND parent_id IS NULL
--  ORDER BY sort_order, title;
