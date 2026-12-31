// app/components/PageTargetsField.jsx
//
// "Pages" setting of a storefront survey: every page, chosen page types, and for products,
// collections, pages and blogs optionally the exact ones. State lives in the survey editor;
// the stored format is described in utils/pageTargets.js.

import { useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { bool, Checkbox, Select, TextField } from "./polaris";
import { MAX_ITEMS_PER_TYPE, blogFromInput, itemLabel, numericId, pageFromInput } from "../utils/pageTargets";

export const PAGE_OPTIONS = [
  { value: "all",        label: "All pages",         details: "Every page of your store." },
  { value: "home",       label: "Home page",         details: "Your store's front page." },
  { value: "product",    label: "Product pages",     details: "Every product page, or only the products you choose." },
  { value: "collection", label: "Collection pages",  details: "Every collection page, or only the collections you choose." },
  { value: "cart",       label: "Cart page",         details: "The cart, before checkout." },
  { value: "page",       label: "Other pages",       details: "Pages such as Contact or About us (Online Store > Pages). All of them, or only the ones you choose." },
  { value: "blog",       label: "Blog and articles", details: "Blog pages and blog posts. All of them, or only the blogs or posts you choose." },
];

// Wording per type for the "which ones" choice, the picker and the list
const SPECIFIC_COPY = {
  product: {
    all: "All product pages", some: "Only the products I choose", noun: "product", nouns: "products", icon: "product",
  },
  collection: {
    all: "All collection pages", some: "Only the collections I choose", noun: "collection", nouns: "collections", icon: "collection",
  },
  page: {
    all: "All other pages", some: "Only the pages I choose", noun: "page", nouns: "pages", icon: "page",
    field: "Page address",
    placeholder: "https://your-store.com/pages/contact",
    help: "Open the page in your store, copy the address from the browser bar and paste it here.",
    invalid: "This is not a page address. It should contain /pages/, for example https://your-store.com/pages/contact.",
  },
  blog: {
    all: "All blogs and posts", some: "Only the blogs or posts I choose", noun: "blog or post", nouns: "blogs or posts", icon: "blog",
    field: "Blog or post address",
    placeholder: "https://your-store.com/blogs/news/my-post",
    help: "Paste a blog address (…/blogs/news) to show it on that blog and all its posts, or a post address (…/blogs/news/my-post) for that post only.",
    invalid: "This is not a blog address. It should contain /blogs/, for example https://your-store.com/blogs/news.",
  },
};

const sameItem = (type, a, b) =>
  type === "page" ? a.handle === b.handle
  : type === "blog" ? a.blog === b.blog && (a.article ?? null) === (b.article ?? null)
  : numericId(a.id) === numericId(b.id);

/** One chosen product / collection / page / blog with a remove button */
function ItemRow({ type, item, disabled, onRemove }) {
  const label = itemLabel(type, item);
  const isResource = type === "product" || type === "collection";
  return (
    <s-box padding="small-200" border="base" borderRadius="base" background="base">
      <s-grid gridTemplateColumns="auto 1fr auto" gap="small-200" alignItems="center">
        {isResource
          ? <s-thumbnail src={item.image || undefined} alt={item.title} size="small-200" />
          : <s-icon type={SPECIFIC_COPY[type].icon} tone="neutral" />}
        <s-text>{label}</s-text>
        <s-button variant="secondary" icon="x" accessibilityLabel={`Remove ${label}`} disabled={bool(disabled)} onClick={onRemove} />
      </s-grid>
    </s-box>
  );
}

/** Products / collections: Shopify's own picker */
function ResourceItems({ type, items, disabled, onChange }) {
  const shopify = useAppBridge();
  const copy = SPECIFIC_COPY[type];
  const pick = async () => {
    try {
      const selected = await shopify.resourcePicker({
        type,
        multiple: MAX_ITEMS_PER_TYPE,
        action: "select",
        selectionIds: items.map((i) => ({ id: i.id })),
        ...(type === "product" ? { filter: { variants: false } } : {}),
      });
      if (!selected) return; // closed without choosing
      onChange(selected.map((r) => ({
        id: r.id,
        title: r.title,
        image: r.images?.[0]?.originalSrc || r.image?.originalSrc || undefined,
      })));
    } catch (error) {
      console.error("Resource picker failed:", error);
    }
  };
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-button icon={copy.icon} disabled={bool(disabled)} onClick={pick}>
          {items.length > 0 ? `Change ${copy.nouns}` : `Select ${copy.nouns}`}
        </s-button>
        <s-text color="subdued">
          {items.length === 0 ? `No ${copy.nouns} selected yet` : `${items.length} selected`}
        </s-text>
      </s-stack>
      {items.map((item) => (
        <ItemRow key={item.id} type={type} item={item} disabled={disabled}
          onRemove={() => onChange(items.filter((i) => !sameItem(type, i, item)))} />
      ))}
    </s-stack>
  );
}

/** Pages / blogs: the merchant pastes the address from their store */
function AddressItems({ type, items, disabled, onChange }) {
  const copy = SPECIFIC_COPY[type];
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const full = items.length >= MAX_ITEMS_PER_TYPE;
  const add = () => {
    const item = type === "page" ? pageFromInput(text) : blogFromInput(text);
    if (!item) { setError(copy.invalid); return; }
    if (items.some((i) => sameItem(type, i, item))) { setError(`${itemLabel(type, item)} is already in the list.`); return; }
    onChange([...items, item]);
    setText("");
    setError("");
  };
  return (
    <s-stack gap="small-200">
      <s-grid gridTemplateColumns="1fr auto" gap="small-200" alignItems="end">
        <TextField
          label={copy.field}
          value={text}
          onChange={(v) => { setText(v); if (error) setError(""); }}
          placeholder={copy.placeholder}
          autocomplete="off"
          error={error || undefined}
          disabled={disabled || full}
        />
        <s-button icon="plus" disabled={bool(disabled || full || !text.trim())} onClick={add}>Add</s-button>
      </s-grid>
      <s-text color="subdued">{full ? `You can add up to ${MAX_ITEMS_PER_TYPE} ${copy.nouns}.` : copy.help}</s-text>
      {items.map((item) => (
        <ItemRow key={itemLabel(type, item)} type={type} item={item} disabled={disabled}
          onRemove={() => onChange(items.filter((i) => !sameItem(type, i, item)))} />
      ))}
    </s-stack>
  );
}

/**
 * types: chosen page types (["all"] or e.g. ["product", "cart"])
 * scope: { product: "all" | "specific", collection, page, blog }
 * items: { product: [...], collection: [...], page: [...], blog: [...] }
 */
export default function PageTargetsField({ types, onToggle, scope, onScopeChange, items, onItemsChange, disabled }) {
  const allPages = types.includes("all");
  return (
    <s-stack gap="small-200">
      <s-stack gap="small-100">
        <s-text type="strong">Pages</s-text>
        <s-text color="subdued">Choose where visitors see this survey. For products, collections, pages and blogs you can also pick exact ones.</s-text>
      </s-stack>
      <s-box border="base" borderRadius="base" background="base">
        {PAGE_OPTIONS.map((option, index) => {
          const checked = types.includes(option.value);
          const copy = SPECIFIC_COPY[option.value];
          const showChoice = checked && !allPages && !!copy;
          const specific = showChoice && scope[option.value] === "specific";
          return (
            <s-box key={option.value}>
              {index > 0 && <s-divider />}
              <s-box padding="small-200 base">
                <s-stack gap="small-200">
                  <Checkbox
                    label={option.label}
                    details={option.details}
                    checked={checked}
                    onChange={(on) => { if (on !== checked) onToggle(option.value); }}
                    disabled={disabled}
                  />
                  {showChoice && (
                    <s-box paddingInlineStart="large-100">
                      <s-stack gap="small-200">
                        <Select
                          label={`Which ${copy.nouns}`}
                          labelAccessibilityVisibility="exclusive"
                          options={[{ label: copy.all, value: "all" }, { label: copy.some, value: "specific" }]}
                          value={specific ? "specific" : "all"}
                          onChange={(v) => { if ((v === "specific") !== specific) onScopeChange(option.value, v === "specific" ? "specific" : "all"); }}
                          disabled={disabled}
                        />
                        {specific && (option.value === "product" || option.value === "collection") && (
                          <ResourceItems type={option.value} items={items[option.value]} disabled={disabled}
                            onChange={(list) => onItemsChange(option.value, list)} />
                        )}
                        {specific && (option.value === "page" || option.value === "blog") && (
                          <AddressItems type={option.value} items={items[option.value]} disabled={disabled}
                            onChange={(list) => onItemsChange(option.value, list)} />
                        )}
                      </s-stack>
                    </s-box>
                  )}
                </s-stack>
              </s-box>
            </s-box>
          );
        })}
      </s-box>
    </s-stack>
  );
}
