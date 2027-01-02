import express from "express";

import {
  getBrandBySlug,
  getBrandCategoryTree,
  getBrandCategoryTrees,
  getBrands,
  getFeaturedBrands,
  searchBrands,
} from "../controllers/brand.controller.js";

const router = express.Router();

router.get("/", getBrands);
router.get("/featured", getFeaturedBrands);
router.get("/search", searchBrands);
router.get("/category-trees", getBrandCategoryTrees);
router.get("/:slug/category-tree", getBrandCategoryTree);
router.get("/:slug", getBrandBySlug);

export default router;
