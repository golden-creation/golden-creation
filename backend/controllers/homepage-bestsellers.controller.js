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
    res.json(config);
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
    res.json(payload);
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
    res.json(config);
  } catch (error) {
    moduleError(res, error, "Failed to load homepage section");
  }
}
