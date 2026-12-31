// app/utils/pageTargets.js
//
// The storefront "Pages" setting of a survey, stored as JSON text in Survey.pageTargets.
// Shared by the survey editor (browser) and the storefront survey lookup (server).
//
// Stored format (backward compatible):
//   An array of page types, as before:      ["product", "cart"]  or  ["all"]
//   plus, optionally, one object per type that narrows it to chosen items:
//     { "type": "product",    "items": [{ "id": "gid://shopify/Product/1",    "title": "Linen shirt", "image": "https://cdn.shopify.com/..." }] }
//     { "type": "collection", "items": [{ "id": "gid://shopify/Collection/2", "title": "Summer" }] }
//     { "type": "page",       "items": [{ "handle": "contact" }] }
//     { "type": "blog",       "items": [{ "blog": "news", "article": "launch-day" }] }   (article null = the whole blog)
//   A type without an object (or with no items) means every page of that type.
//   Older app code only looks at the strings, so it simply shows the survey on every page of a
//   chosen type: nothing breaks if a newer survey is read by an older version.

export const PAGE_TYPES = ["all", "home", "product", "collection", "cart", "page", "blog"];
export const SPECIFIC_TYPES = ["product", "collection", "page", "blog"];
export const MAX_ITEMS_PER_TYPE = 50;

const emptySpecific = () => ({ product: [], collection: [], page: [], blog: [] });

/** "gid://shopify/Product/123" or "123" -> "123" ("" when there is no number) */
export const numericId = (gid) => String(gid ?? "").match(/\d+/g)?.pop() ?? "";

const cleanText = (v, max = 255) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** A storefront handle: no slashes, spaces, query or hash; lower case, as Shopify stores them. */
export function cleanHandle(value) {
  let v = cleanText(value, 255);
  try { v = decodeURIComponent(v); } catch (_) { /* keep as typed */ }
  v = v.toLowerCase().replace(/[?#].*$/, "").replace(/^\/+|\/+$/g, "");
  if (!v || /[\s/\\<>"']/.test(v)) return "";
  return v;
}

const GID = { product: /^gid:\/\/shopify\/Product\/\d+$/, collection: /^gid:\/\/shopify\/Collection\/\d+$/ };

function cleanItem(type, raw) {
  if (!raw || typeof raw !== "object") return null;
  if (type === "product" || type === "collection") {
    const id = cleanText(raw.id, 100);
    if (!GID[type].test(id)) return null;
    const item = { id, title: cleanText(raw.title) || id };
    const image = cleanText(raw.image, 1000);
    if (/^https:\/\/cdn\.shopify\.com\//.test(image)) item.image = image;
    return item;
  }
  if (type === "page") {
    const handle = cleanHandle(raw.handle);
    return handle ? { handle } : null;
  }
  if (type === "blog") {
    const blog = cleanHandle(raw.blog);
    if (!blog) return null;
    return { blog, article: cleanHandle(raw.article) || null };
  }
  return null;
}

const itemKey = (type, item) =>
  type === "page" ? item.handle : type === "blog" ? `${item.blog}/${item.article ?? ""}` : numericId(item.id);

/** Removes broken entries and duplicates, keeps at most MAX_ITEMS_PER_TYPE. */
function cleanItems(type, list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const item = cleanItem(type, raw);
    if (!item) continue;
    const key = itemKey(type, item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= MAX_ITEMS_PER_TYPE) break;
  }
  return out;
}

/**
 * Reads the stored value (JSON text or an already parsed array) into
 * { types: ["product", ...], specific: { product: [...], collection: [...], page: [...], blog: [...] } }.
 * Anything missing or broken reads as "all pages".
 */
export function parsePageTargets(raw) {
  let value = raw;
  if (typeof raw === "string") {
    try { value = raw ? JSON.parse(raw) : null; } catch (_) { value = null; }
  }
  const list = Array.isArray(value) ? value : [];
  const types = [];
  const specific = emptySpecific();
  for (const entry of list) {
    if (typeof entry === "string") {
      if (PAGE_TYPES.includes(entry) && !types.includes(entry)) types.push(entry);
    } else if (entry && typeof entry === "object" && SPECIFIC_TYPES.includes(entry.type)) {
      specific[entry.type] = cleanItems(entry.type, entry.items);
    }
  }
  if (types.length === 0 || types.includes("all")) return { types: ["all"], specific };
  return { types, specific };
}

/**
 * The value to store. Items are kept only for types that are chosen (and not when "All pages"
 * is on), so the stored JSON always says exactly what the storefront does.
 */
export function serializePageTargets({ types, specific }) {
  const chosen = (Array.isArray(types) ? types : []).filter((t) => PAGE_TYPES.includes(t));
  if (chosen.length === 0 || chosen.includes("all")) return JSON.stringify(["all"]);
  const out = [...new Set(chosen)];
  for (const type of SPECIFIC_TYPES) {
    if (!out.includes(type)) continue;
    const items = cleanItems(type, specific?.[type]);
    if (items.length > 0) out.push({ type, items });
  }
  return JSON.stringify(out);
}

/** Clean whatever the browser sent; returns the JSON text to store. */
export function sanitizePageTargets(raw) {
  return serializePageTargets(parsePageTargets(raw));
}

// ── Reading what a merchant pastes ─────────────────────────────
// Merchants copy the address of a page from their store. Accepts a full URL, a path
// (with or without a language prefix such as /fr) or just the handle.

// A bare handle ("contact", "news/launch-day") is only read as such when it is not a URL or a path
const isBare = (input) => {
  const v = cleanText(input, 1000);
  return !!v && !v.startsWith("/") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^[^/\s]+\.[a-z]{2,}(\/|$)/i.test(v);
};

const pathOf = (input) => {
  let v = cleanText(input, 1000);
  if (!v) return "";
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "");           // https://store.com
  if (!v.startsWith("/") && /^[^/\s]+\.[a-z]{2,}(\/|$)/i.test(v)) v = v.replace(/^[^/]+/, ""); // store.com/...
  return v.replace(/[?#].*$/, "");
};

/** "https://shop.com/pages/contact", "/fr/pages/contact" or "contact" -> { handle: "contact" } */
export function pageFromInput(input) {
  const path = pathOf(input);
  if (!path) return null;
  const parts = path.split("/").filter(Boolean);
  const at = parts.indexOf("pages");
  if (at !== -1) return parts[at + 1] ? cleanItem("page", { handle: parts[at + 1] }) : null;
  if (parts.length === 1 && isBare(input)) return cleanItem("page", { handle: parts[0] });
  return null;
}

/** ".../blogs/news" -> whole blog; ".../blogs/news/launch-day" -> one article; "news" or "news/launch-day" also work */
export function blogFromInput(input) {
  const path = pathOf(input);
  if (!path) return null;
  const parts = path.split("/").filter(Boolean);
  const at = parts.indexOf("blogs");
  const rest = at !== -1 ? parts.slice(at + 1) : parts.length <= 2 && isBare(input) ? parts : [];
  if (rest.length === 0) return null;
  const article = rest[1] && rest[1] !== "tagged" ? rest[1] : null; // /blogs/news/tagged/x is still the blog
  return cleanItem("blog", { blog: rest[0], article });
}

/** How an item reads in the editor, e.g. "/pages/contact" or "/blogs/news/launch-day" */
export function itemLabel(type, item) {
  if (type === "page") return `/pages/${item.handle}`;
  if (type === "blog") return item.article ? `/blogs/${item.blog}/${item.article}` : `/blogs/${item.blog} (all articles)`;
  return item.title;
}

// ── Matching a storefront page ─────────────────────────────────
// ctx: { page: "home" | "product" | ..., productId, collectionId, pageHandle, blogHandle, articleHandle }

function itemMatches(type, item, ctx) {
  switch (type) {
    case "product":    return numericId(item.id) !== "" && numericId(item.id) === numericId(ctx.productId);
    case "collection": return numericId(item.id) !== "" && numericId(item.id) === numericId(ctx.collectionId);
    case "page":       return item.handle === cleanHandle(ctx.pageHandle);
    case "blog": {
      if (item.blog !== cleanHandle(ctx.blogHandle)) return false;
      return !item.article || item.article === cleanHandle(ctx.articleHandle);
    }
    default: return false;
  }
}

/**
 * How a survey's Pages setting fits this page:
 *   null        -> not on this page
 *   "general"   -> all pages, or every page of this type
 *   "specific"  -> this exact product / collection / page / blog was chosen
 */
export function pageMatch(targets, ctx) {
  const { types, specific } = targets && targets.types ? targets : parsePageTargets(targets);
  if (types.includes("all")) return "general";
  if (!types.includes(ctx.page)) return null;
  const items = specific[ctx.page] ?? [];
  if (items.length === 0) return "general";
  return items.some((item) => itemMatches(ctx.page, item, ctx)) ? "specific" : null;
}
