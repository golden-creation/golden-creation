import {
  getAllHomepageSectionsAdminConfig,
  getAllHomepageSectionsPublicConfig,
  getBestsellersAdminConfig,
  getBestsellersPublicConfig,
  getHomepageSectionAdminConfig,
  getHomepageSectionPublicConfig,
  resolveHomepageSection,
  saveBestsellersAdminConfig,
  saveHomepageSectionAdminConfig,
} from "../services/homepage-sections.service.js";
import {
  getAllHomepageImagesAdminConfig,
  getAllHomepageImagesPublicConfig,
  getHomepageImageAdminConfig,
  listHomepageImageLibrary,
  resolveHomepageImageSlot,
  saveHomepageImageAdminConfig,
  uploadHomepageImageBuffer,
} from "../services/homepage-images.service.js";
import { stripConfidentialCostFields } from "../services/variant.service.js";

function moduleError(res, error, fallback) {
  const status = Number(error?.statusCode) || 500;
  res.status(status).json({ message: error?.message || fallback });
}

export async function getAdminHomepageBestsellers(_req, res) {
  try {
    const config = await getBestsellersAdminConfig();
    res.set("Cache-Control", "no-store");
    res.json(config);
  } catch (error) {
    moduleError(res, error, "Failed to load Our Bestsellers configuration");
  }
}

export async function updateAdminHomepageBestsellers(req, res) {
  try {
    const config = await saveBestsellersAdminConfig({
      visible: Boolean(req.body?.visible),
      productIds: req.body?.productIds ?? req.body?.product_ids ?? [],
    });
    res.set("Cache-Control", "no-store");
    res.json({ message: "Our Bestsellers saved", ...config });
  } catch (error) {
    moduleError(res, error, "Failed to save Our Bestsellers");
  }
}

export async function getPublicHomepageBestsellers(_req, res) {
  try {
    const config = await getBestsellersPublicConfig();
    res.set("Cache-Control", "no-store");
    res.json(stripConfidentialCostFields(config));
  } catch (error) {
    moduleError(res, error, "Failed to load homepage bestsellers");
  }
}

export async function getAdminHomepageSections(_req, res) {
  try {
    const payload = await getAllHomepageSectionsAdminConfig();
    res.set("Cache-Control", "no-store");
    res.json(payload);
  } catch (error) {
    moduleError(res, error, "Failed to load homepage sections");
  }
}

export async function getAdminHomepageSection(req, res) {
  try {
    if (!resolveHomepageSection(req.params.sectionKey)) {
      return res.status(404).json({ message: "Unknown homepage section" });
    }
    const config = await getHomepageSectionAdminConfig(req.params.sectionKey);
    res.set("Cache-Control", "no-store");
    res.json(config);
  } catch (error) {
    moduleError(res, error, "Failed to load homepage section");
  }
}

export async function updateAdminHomepageSection(req, res) {
  try {
    const section = resolveHomepageSection(req.params.sectionKey);
    if (!section) {
      return res.status(404).json({ message: "Unknown homepage section" });
    }
    const config = await saveHomepageSectionAdminConfig(req.params.sectionKey, {
      visible: Boolean(req.body?.visible),
      productIds: req.body?.productIds ?? req.body?.product_ids ?? [],
      browseCategoryId:
        req.body?.browseCategoryId !== undefined
          ? req.body.browseCategoryId
          : req.body?.browse_category_id,
      browseCategoryIds:
        req.body?.browseCategoryIds !== undefined
          ? req.body.browseCategoryIds
          : req.body?.browse_category_ids,
      browseCollectionSlug:
        req.body?.browseCollectionSlug !== undefined
          ? req.body.browseCollectionSlug
          : req.body?.browse_collection_slug,
    });
    res.set("Cache-Control", "no-store");
    res.json({ message: `${section.name} saved`, ...config });
  } catch (error) {
    moduleError(res, error, "Failed to save homepage section");
  }
}

export async function getPublicHomepageSections(_req, res) {
  try {
    const payload = await getAllHomepageSectionsPublicConfig();
    res.set("Cache-Control", "no-store");
    res.json(stripConfidentialCostFields(payload));
  } catch (error) {
    moduleError(res, error, "Failed to load homepage sections");
  }
}

export async function getPublicHomepageSection(req, res) {
  try {
    if (!resolveHomepageSection(req.params.sectionKey)) {
      return res.status(404).json({ message: "Unknown homepage section" });
    }
    const config = await getHomepageSectionPublicConfig(req.params.sectionKey);
    res.set("Cache-Control", "no-store");
    res.json(stripConfidentialCostFields(config));
  } catch (error) {
    moduleError(res, error, "Failed to load homepage section");
  }
}

/* STEP 40-A — Hero Banner + Curated Bundles images */

export async function getAdminHomepageImages(_req, res) {
  try {
    const payload = await getAllHomepageImagesAdminConfig();
    res.set("Cache-Control", "no-store");
    res.json(payload);
  } catch (error) {
    moduleError(res, error, "Failed to load homepage images");
  }
}

export async function getAdminHomepageImage(req, res) {
  try {
    if (!resolveHomepageImageSlot(req.params.slotKey)) {
      return res.status(404).json({ message: "Unknown homepage image slot" });
    }
    const config = await getHomepageImageAdminConfig(req.params.slotKey);
    res.set("Cache-Control", "no-store");
    res.json(config);
  } catch (error) {
    moduleError(res, error, "Failed to load homepage image");
  }
}

export async function updateAdminHomepageImage(req, res) {
  try {
    const slot = resolveHomepageImageSlot(req.params.slotKey);
    if (!slot) {
      return res.status(404).json({ message: "Unknown homepage image slot" });
    }
    const config = await saveHomepageImageAdminConfig(req.params.slotKey, req.body || {});
    res.set("Cache-Control", "no-store");
    res.json({
      message: config.isDefault
        ? `${slot.title} restored to default`
        : `${slot.title} published`,
      ...config,
    });
  } catch (error) {
    moduleError(res, error, "Failed to save homepage image");
  }
}

export async function uploadAdminHomepageImage(req, res) {
  try {
    const slot = resolveHomepageImageSlot(req.params.slotKey);
    if (!slot) {
      return res.status(404).json({ message: "Unknown homepage image slot" });
    }
    if (!req.file) {
      return res.status(400).json({ message: "File is required" });
    }
    const media = await uploadHomepageImageBuffer({
      slotKey: req.params.slotKey,
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      uploadedBy: req.admin?.id,
    });
    res.status(201).json({
      message: `${slot.title} image uploaded (preview only — Save & publish to apply)`,
      media,
    });
  } catch (error) {
    moduleError(res, error, "Failed to upload homepage image");
  }
}

export async function getAdminHomepageImageLibrary(req, res) {
  try {
    const payload = await listHomepageImageLibrary({
      slotKey: req.query?.slot || req.query?.slotKey || "",
      q: req.query?.q || "",
      limit: req.query?.limit,
    });
    res.set("Cache-Control", "no-store");
    res.json(payload);
  } catch (error) {
    moduleError(res, error, "Failed to load media library");
  }
}

export async function getPublicHomepageImages(_req, res) {
  try {
    const payload = await getAllHomepageImagesPublicConfig();
    res.set("Cache-Control", "no-store");
    res.json(stripConfidentialCostFields(payload));
  } catch (error) {
    moduleError(res, error, "Failed to load homepage images");
  }
}
