const REQUEST_STATUSES = ["New", "Contacted", "Arranging", "Available", "Unavailable", "Closed"];
const OPEN_STATUSES = ["New", "Contacted", "Arranging", "Available"];

function clean(value) {
  return String(value || "").trim();
}

export function isAvailableOnRequestFlag(value) {
  return value === true || value === 1 || value === "1" || String(value || "").trim().toLowerCase() === "true";
}

export function requestStatuses() {
  return [...REQUEST_STATUSES];
}

export function openRequestStatuses() {
  return [...OPEN_STATUSES];
}

function productWebsiteStock(product = {}) {
  return Number(product.stock_quantity ?? product.stock ?? 0) || 0;
}

function visibleActiveVariants(variants = []) {
  return variants.filter(
    (variant) => String(variant.status || "Active") === "Active" && String(variant.visibility || "") !== "Hidden"
  );
}

function visibleVariantCount(product = {}) {
  const raw = product.visible_variant_count ?? product.visibleVariantCount;
  if (raw == null || raw === "") return null;
  return Number(raw) || 0;
}

export function listingWebsiteStock(product = {}) {
  if (Array.isArray(product.variants) && product.variants.length) {
    const visible = visibleActiveVariants(product.variants);
    if (visible.length) {
      return visible.reduce((sum, variant) => sum + (Number(variant.stock) || 0), 0);
    }
    return productWebsiteStock(product);
  }

  const visibleCount = visibleVariantCount(product);
  if (visibleCount != null) {
    if (visibleCount > 0) {
      return Number(product.variant_stock ?? product.variantStock) || 0;
    }
    return productWebsiteStock(product);
  }

  if (product.hasVariants === true || product.has_variants === true) {
    const variantStock = product.variant_stock ?? product.variantStock;
    if (variantStock != null) return Number(variantStock) || 0;
  }
  if (product.hasVariants === false || product.has_variants === false) {
    return productWebsiteStock(product);
  }

  const variantCount = Number(product.variant_count ?? product.variantCount ?? 0) || 0;
  const variantStock = product.variant_stock ?? product.variantStock;
  if (variantCount > 0 && variantStock != null) {
    return Number(variantStock) || 0;
  }
  return productWebsiteStock(product);
}

export function storefrontAvailability({ stock, availableOnRequest }) {
  if (Number(stock) > 0) return "in_stock";
  if (isAvailableOnRequestFlag(availableOnRequest)) return "available_on_request";
  return "out_of_stock";
}

export function normalizeBooleanInput(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return isAvailableOnRequestFlag(value);
}

function digits(value) {
  return clean(value).replace(/\D/g, "");
}

export function validateProductRequestInput(body = {}) {
  const customerName = clean(body.customerName || body.customer_name || body.name);
  const mobile = digits(body.mobile || body.phone);
  const email = clean(body.email).toLowerCase();
  const quantity = Number(body.quantity);
  const remarks = clean(body.remarks || body.message);
  const honeypot = clean(body.companyWebsite || body.website);

  if (honeypot) {
    return { ok: false, status: 400, message: "Unable to submit request" };
  }
  if (!customerName || customerName.length < 2 || customerName.length > 160) {
    return { ok: false, status: 400, message: "Enter your name" };
  }
  if (!/^[6-9]\d{9}$/.test(mobile) && !(mobile.length >= 10 && mobile.length <= 15)) {
    return { ok: false, status: 400, message: "Enter a valid mobile number" };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 190) {
    return { ok: false, status: 400, message: "Enter a valid email address" };
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    return { ok: false, status: 400, message: "Enter a required quantity between 1 and 999" };
  }
  if (remarks.length > 1000) {
    return { ok: false, status: 400, message: "Remarks must be 1000 characters or fewer" };
  }
  return {
    ok: true,
    value: { customerName, mobile, email, quantity, remarks },
  };
}

export async function loadRequestTarget(query, { productId, variantId }) {
  const products = await query(
    `SELECT id, name, sku, status, deleted_at, stock_quantity, available_on_request
       FROM products
      WHERE id = ?
      LIMIT 1`,
    [productId]
  );
  const product = products[0];
  if (!product || product.deleted_at || String(product.status || "") !== "Active") {
    return { ok: false, status: 404, message: "Product is not available" };
  }

  const variants = await query(
    `SELECT id, sku, stock, status, visibility
       FROM product_variants
      WHERE product_id = ?
        AND status = 'Active'
        AND visibility <> 'Hidden'`,
    [productId]
  );

  const activeVariants = variants || [];
  let variant = null;
  if (activeVariants.length) {
    if (!variantId) {
      return { ok: false, status: 400, message: "Select a variant before requesting this product" };
    }
    variant = activeVariants.find((row) => Number(row.id) === Number(variantId)) || null;
    if (!variant) {
      return { ok: false, status: 400, message: "Selected variant is not available" };
    }
  } else if (variantId) {
    return { ok: false, status: 400, message: "This product does not use variants" };
  }

  const stock = variant ? Number(variant.stock) || 0 : Number(product.stock_quantity) || 0;
  if (stock > 0) {
    return { ok: false, status: 409, message: "This product is in stock and can be added to cart" };
  }
  if (!isAvailableOnRequestFlag(product.available_on_request)) {
    return { ok: false, status: 409, message: "This product is out of stock" };
  }

  let variantLabel = null;
  if (variant) {
    const labels = await query(
      `SELECT GROUP_CONCAT(CONCAT(vo.name, ': ', vov.value) ORDER BY vo.name SEPARATOR ' / ') AS label
         FROM variant_attribute_map vam
         INNER JOIN variant_options vo ON vo.id = vam.option_id
         INNER JOIN variant_option_values vov ON vov.id = vam.value_id
        WHERE vam.variant_id = ?`,
      [variant.id]
    );
    variantLabel = clean(labels[0]?.label) || clean(variant.sku) || null;
  }

  return {
    ok: true,
    product,
    variant,
    stock,
    sku: clean(variant?.sku) || clean(product.sku) || `PRD-${product.id}`,
    variantLabel,
  };
}

export async function findOpenDuplicate(query, { productId, variantId, email, mobile }) {
  const rows = await query(
    `SELECT id, status
       FROM product_requests
      WHERE product_id = ?
        AND IFNULL(variant_id, 0) = ?
        AND (email = ? OR mobile = ?)
        AND status IN (${OPEN_STATUSES.map(() => "?").join(", ")})
      ORDER BY id DESC
      LIMIT 1`,
    [productId, Number(variantId) || 0, email, mobile, ...OPEN_STATUSES]
  );
  return rows[0] || null;
}

export { REQUEST_STATUSES, OPEN_STATUSES };
