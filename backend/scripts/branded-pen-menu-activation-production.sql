-- STEP 31-E3 — Production Branded Pen menu activation (DO NOT RUN until owner-approved)
-- Verified production active record: ID 37 — title "Branded Pens", category 440, Visible.
-- Soft-deleted production IDs 33–36 must NOT be restored.
-- Prefer activating via Admin Menu Management after deploy when possible.
-- This script is a guarded one-time alternative: reuse the active record only.
-- Does NOT hardcode or reset the full production menu ordering (admin controls order).
-- Does NOT insert duplicates. Does NOT write categories/products (440 preserved).

-- ============================================================================
-- READ-ONLY PREFLIGHT (required)
-- ============================================================================
-- SELECT DATABASE() AS db;
--
-- SELECT id, title, type, reference_id, url, parent_id, mega_menu, sort_order, visibility, deleted_at
--   FROM menus
--  WHERE id = 37
--     OR (deleted_at IS NULL AND parent_id IS NULL AND LOWER(TRIM(title)) LIKE 'branded pen%')
--     OR id IN (33, 34, 35, 36)
--  ORDER BY id;
--
-- Abort unless the active Visible top-level Branded Pen(s) row is confirmed
-- (expected: id=37, currently category/440 or already /branded-pens).
-- Do not restore id 33–36.

START TRANSACTION;

-- Resolve the active Branded Pen(s) row without relying only on local packaging IDs.
SET @branded_id := (
  SELECT id FROM menus
   WHERE deleted_at IS NULL
     AND parent_id IS NULL
     AND visibility = 'Visible'
     AND (
           id = 37
        OR LOWER(TRIM(title)) IN ('branded pen', 'branded pens')
     )
   ORDER BY
     CASE WHEN id = 37 THEN 0 ELSE 1 END,
     CASE WHEN LOWER(TRIM(COALESCE(url,''))) = '/branded-pens' THEN 0 ELSE 1 END,
     id
   LIMIT 1
);

-- Refuse to invent a new row when no active branded pen menu can be identified.
-- (Operators should STOP and review rather than INSERT.)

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

-- Explicitly do NOT restore soft-deleted 33–36.
-- Explicitly do NOT rewrite sort_order for the rest of the navbar.

-- Verification before COMMIT:
-- SELECT @branded_id AS activated_id;
-- SELECT id, title, type, reference_id, url, sort_order, visibility, mega_menu, deleted_at
--   FROM menus WHERE id IN (@branded_id, 33, 34, 35, 36, 37) ORDER BY id;

COMMIT;
