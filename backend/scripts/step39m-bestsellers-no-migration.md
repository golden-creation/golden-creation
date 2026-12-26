# STEP 39-M — Migration requirement

**Schema migration: not required.**

Our Bestsellers reuses existing tables:

- `collections` (manual collection slug `our-bestsellers`)
- `collection_products` (`product_id`, `sort_order`)

Runtime `ensureBestsellersCollection()` creates the reserved collection on first admin or public access if missing. No production SQL execution in this step.

If operators prefer a pre-seed SQL (optional, local only):

```sql
INSERT INTO collections
  (name, slug, type, description, conditions_json, status, seo_title, seo_description)
SELECT
  'Our Bestsellers',
  'our-bestsellers',
  'manual',
  'Homepage Our Bestsellers — five curated product slots managed from Homepage Management.',
  '{}',
  'Active',
  'Our Bestsellers | Golden Creation',
  'Shop Golden Creation bestsellers curated for the homepage.'
WHERE NOT EXISTS (SELECT 1 FROM collections WHERE slug = 'our-bestsellers' AND deleted_at IS NULL);
```

Product membership is seeded from catalog heuristics **only on `goldencreation_local`** (or when `HOMEPAGE_SECTION_AUTO_SEED=true`) when the collection has no rows. Production never auto-inserts products — Admin Homepage Management must publish five slots per section on first configuration. Existing `collection_products` rows are never overwritten by seed.
