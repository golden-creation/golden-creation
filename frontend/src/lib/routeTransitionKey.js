/**
 * STEP 39-I — Route transition keys must not include search/hash.
 * Including location.search remounted the whole storefront on filter,
 * pagination, and variant query updates, which looked like a full refresh
 * and wiped scroll/local UI state even though cart/session storage survived.
 */
export function routeTransitionKey(location) {
  const pathname = String(location?.pathname || "/");
  return pathname || "/";
}

export function shouldScrollToTopOnLocationChange(previousPathname, nextPathname) {
  return String(previousPathname || "") !== String(nextPathname || "");
}
