import express from "express";

import {
  getCollectionBySlug,
  getCollections,
  getProductsByTag,
  getTags,
} from "../controllers/merchandising.controller.js";
import { getNavbarMenus } from "../controllers/menu.controller.js";
import {
  getPublicHomepageBestsellers,
  getPublicHomepageImages,
  getPublicHomepageSection,
  getPublicHomepageSections,
} from "../controllers/homepage-bestsellers.controller.js";

const router = express.Router();

router.get("/tags", getTags);
router.get("/tags/:slug/products", getProductsByTag);
router.get("/collections", getCollections);
router.get("/collections/:slug", getCollectionBySlug);
router.get("/menus/navbar", getNavbarMenus);
router.get("/homepage/bestsellers", getPublicHomepageBestsellers);
router.get("/homepage/sections", getPublicHomepageSections);
router.get("/homepage/sections/:sectionKey", getPublicHomepageSection);
router.get("/homepage/images", getPublicHomepageImages);

export default router;
