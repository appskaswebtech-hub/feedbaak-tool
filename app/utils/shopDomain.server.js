/**
 * The shop's primary storefront domain (e.g. "mystore.com"), used for display only.
 * Best effort: if the Admin API call fails, fall back to the myshopify domain so the page
 * still loads its own database data instead of showing an empty list.
 */
export async function getShopDomain(admin, shop) {
  try {
    const response = await admin.graphql(`#graphql
      query ShopUrl { shop { url } }`);
    const data = await response.json();
    const url = data?.data?.shop?.url;
    if (url) return url.replace(/^https?:\/\//, "");
  } catch (error) {
    // A thrown Response carries the Admin API status (e.g. 403); log it without failing the page
    const detail = error instanceof Response ? `HTTP ${error.status}` : error?.message;
    console.warn(`[shop-domain] Admin API lookup failed for ${shop}: ${detail}`);
  }
  return shop;
}
