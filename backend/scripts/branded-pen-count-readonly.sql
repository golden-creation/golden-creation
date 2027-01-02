-- Read-only verification for STEP 31-A/B branded pen eligibility (local/staging).
-- Does not modify data. Run manually against the intended database after review.
-- MySQL 8.0+ uses ICU regex: prefer \\b word boundaries (POSIX [[:<:]] is illegal).
-- Prefer backend/scripts/step31b-branded-pen-count.js for exact parity with API JS rules.

WITH RECURSIVE category_tree AS (
  SELECT id, parent_id, name, status
    FROM categories
   WHERE COALESCE(status, 'Active') = 'Active'
),
classified AS (
  SELECT
    id,
    parent_id,
    name,
    CASE
      WHEN LOWER(name) REGEXP 'pencil|lead|graphite|notebook|notepad|diary|journal|sketch ?book|refill|cartridge|nibs?|ink bottle|pen ink|\\binks?\\b|eraser|sharpener|stapler|tape|folder|mouse|cleaning|crayon|pastel|brush|paint|accessor'
        THEN 'excluded'
      WHEN LOWER(name) REGEXP 'branded writing instrument|writing instrument|fountain|ball ?point|ballpoint|roller ?ball|rollerball|gel pen|fineliner|calligraphy pen|pen set|\\bpens?\\b'
        THEN 'included'
      WHEN LOWER(name) REGEXP 'marker|highlighter|sketch pen|permanent'
        THEN 'ambiguous'
      ELSE 'unrelated'
    END AS class
  FROM category_tree
),
eligible AS (
  SELECT id FROM classified WHERE class = 'included'
  UNION
  SELECT c.id
    FROM classified c
    JOIN eligible e ON c.parent_id = e.id
   WHERE c.class NOT IN ('excluded', 'ambiguous')
)
SELECT
  (SELECT COUNT(*) FROM eligible) AS eligible_category_count,
  (SELECT COUNT(DISTINCT p.id)
     FROM products p
     JOIN brands b ON b.id = p.brand_id
    WHERE p.status = 'Active'
      AND p.deleted_at IS NULL
      AND b.deleted_at IS NULL
      AND COALESCE(b.status, 'Active') = 'Active'
      AND p.category_id IN (SELECT id FROM eligible)
  ) AS eligible_branded_pen_product_count;
