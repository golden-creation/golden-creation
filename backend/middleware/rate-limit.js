export function rateLimit({ windowMs, max, key } = {}) {
  const hits = new Map();
  return function limitRequests(req, res, next) {
    const now = Date.now();
    const entryKey = typeof key === "function"
      ? key(req)
      : `${req.ip}:${req.baseUrl}${req.path}`;
    const recent = (hits.get(entryKey) || []).filter((timestamp) => now - timestamp < windowMs);
    if (recent.length >= max) {
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      res.status(429).json({ message: "Too many requests. Please wait and try again." });
      return;
    }
    recent.push(now);
    hits.set(entryKey, recent);
    if (hits.size > 5000) {
      for (const [entry, timestamps] of hits) {
        if (!timestamps.some((timestamp) => now - timestamp < windowMs)) hits.delete(entry);
      }
    }
    next();
  };
}

export const CHECKOUT_SHIPPING_PILOT_QUOTE_RATE_LIMIT = {
  windowMs: 15 * 60 * 1000,
  max: 10,
};

export function checkoutShippingPilotQuoteRateLimit(options = {}) {
  return rateLimit({
    windowMs: options.windowMs || CHECKOUT_SHIPPING_PILOT_QUOTE_RATE_LIMIT.windowMs,
    max: options.max || CHECKOUT_SHIPPING_PILOT_QUOTE_RATE_LIMIT.max,
    key: (req) => `pilot-quote:${req.customer?.id || "anon"}:${req.ip}:${req.baseUrl || ""}${req.path || ""}`,
  });
}
