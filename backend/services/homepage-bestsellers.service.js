/**
 * STEP 39-M compatibility layer — Our Bestsellers is one homepage section.
 * Canonical implementation: homepage-sections.service.js (STEP 39-O2).
 */
export {
  BESTSELLERS_NAME,
  BESTSELLERS_SLUG,
  BESTSELLERS_SLOT_COUNT,
  ensureBestsellersCollection,
  ensureBestsellersSeeded,
  getBestsellersAdminConfig,
  getBestsellersPublicConfig,
  normalizeBestsellersProductIds,
  saveBestsellersAdminConfig,
  validateBestsellersPublish,
} from "./homepage-sections.service.js";
