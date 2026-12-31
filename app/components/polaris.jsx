// app/components/polaris.jsx
//
// Thin React wrappers around Polaris web components (polaris-2.js, loaded in root.jsx).
//
// Why wrappers: this app runs React 18. React 18 passes props to custom elements as
// string attributes and does not wire custom-element events like `change`/`input`.
// That causes two problems:
//   1. `disabled={false}` becomes the attribute disabled="false", which still disables.
//   2. `onChange` on <s-text-field>, <s-select>, ... never fires.
// These wrappers attach the events with addEventListener, keep the element's `value` /
// `checked` property in sync with React state, and drop `false` booleans.
// The callback API mirrors Polaris React: onChange(value) / onChange(checked).

import { useEffect, useRef } from "react";

/** React 18 renders `false` as the string "false" on custom elements. Use for every boolean. */
export const bool = (v) => (v ? true : undefined);

/** Attach DOM listeners to a custom element. `handlers` = { eventName: fn }. */
function useElementEvents(ref, handlers) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const names = Object.keys(handlers).join(",");
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const list = names ? names.split(",") : [];
    const wrapped = list.map((name) => {
      const fn = (event) => latest.current[name]?.(event);
      el.addEventListener(name, fn);
      return [name, fn];
    });
    return () => wrapped.forEach(([name, fn]) => el.removeEventListener(name, fn));
  }, [ref, names]);
}

/**
 * Keep a DOM property (value / checked) equal to React state. Runs after every render, so if a
 * handler rejects a change (state stays the same) the element snaps back. Only writes when the
 * value differs, so typing never moves the caret.
 */
function useSyncedProperty(ref, prop, value) {
  useEffect(() => {
    const el = ref.current;
    if (!el || value === undefined || value === null) return;
    if (el[prop] !== value) el[prop] = value;
  });
}

function cleanBooleans(props, keys) {
  const out = { ...props };
  keys.forEach((k) => { if (k in out) out[k] = bool(out[k]); });
  return out;
}

const COMMON_BOOLEANS = ["disabled", "required", "readOnly"];

// ─── Text inputs ──────────────────────────────────────────────

function makeTextLike(tag) {
  function Field({ value, onChange, onBlur, ...rest }) {
    const ref = useRef(null);
    const str = value === undefined || value === null ? "" : String(value);
    useElementEvents(ref, {
      input: (e) => onChange?.(e.currentTarget.value ?? ""),
      change: (e) => onChange?.(e.currentTarget.value ?? ""),
      ...(onBlur ? { blur: onBlur } : {}),
    });
    useSyncedProperty(ref, "value", str);
    const Tag = tag;
    return <Tag ref={ref} value={str} {...cleanBooleans(rest, COMMON_BOOLEANS)} />;
  }
  Field.displayName = `Polaris(${tag})`;
  return Field;
}

export const TextField = makeTextLike("s-text-field");
export const TextArea = makeTextLike("s-text-area");
export const NumberField = makeTextLike("s-number-field");
export const SearchField = makeTextLike("s-search-field");
export const PasswordField = makeTextLike("s-password-field");

/** Date field: value and onChange use "YYYY-MM-DD" strings ("" when empty). */
export function DateField({ value, onChange, ...rest }) {
  const ref = useRef(null);
  const str = value || "";
  useElementEvents(ref, {
    change: (e) => onChange?.(e.currentTarget.value ?? ""),
    input: (e) => onChange?.(e.currentTarget.value ?? ""),
  });
  useSyncedProperty(ref, "value", str);
  return <s-date-field ref={ref} value={str} {...cleanBooleans(rest, COMMON_BOOLEANS)} />;
}

/** Color field: emits #RRGGBB. Anything that is not a hex colour is ignored. */
export function ColorField({ value, onChange, ...rest }) {
  const ref = useRef(null);
  const emit = (e) => {
    const v = e.currentTarget.value;
    if (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v)) onChange?.(v);
  };
  useElementEvents(ref, { change: emit, input: emit });
  useSyncedProperty(ref, "value", value || "");
  return <s-color-field ref={ref} value={value || ""} {...cleanBooleans(rest, COMMON_BOOLEANS)} />;
}

// ─── Select ───────────────────────────────────────────────────

/** options: [{ label, value, disabled? }] — same shape as Polaris React. */
export function Select({ value, onChange, options = [], ...rest }) {
  const ref = useRef(null);
  const str = value === undefined || value === null ? "" : String(value);
  useElementEvents(ref, {
    change: (e) => onChange?.(e.currentTarget.value ?? ""),
    input: (e) => onChange?.(e.currentTarget.value ?? ""),
  });
  useSyncedProperty(ref, "value", str);
  return (
    <s-select ref={ref} value={str} {...cleanBooleans(rest, COMMON_BOOLEANS)}>
      {options.map((o) => (
        <s-option key={String(o.value)} value={String(o.value)} disabled={bool(o.disabled)} selected={bool(String(o.value) === str)}>
          {o.label}
        </s-option>
      ))}
    </s-select>
  );
}

// ─── Checkbox / Switch ────────────────────────────────────────

function makeCheckLike(tag) {
  function Check({ checked, onChange, ...rest }) {
    const ref = useRef(null);
    const isOn = !!checked;
    useElementEvents(ref, {
      change: (e) => onChange?.(!!e.currentTarget.checked),
    });
    useSyncedProperty(ref, "checked", isOn);
    const Tag = tag;
    return <Tag ref={ref} checked={bool(isOn)} {...cleanBooleans(rest, COMMON_BOOLEANS)} />;
  }
  Check.displayName = `Polaris(${tag})`;
  return Check;
}

export const Checkbox = makeCheckLike("s-checkbox");
export const Switch = makeCheckLike("s-switch");

// ─── Modal ────────────────────────────────────────────────────

/**
 * Controlled modal. `open` shows/hides it; `onClose` runs when the merchant closes it
 * (close button, Escape or backdrop).
 * primaryAction / secondaryActions: { content, onAction, loading, disabled, destructive }
 */
export function Modal({ id, open, onClose, heading, size, primaryAction, secondaryActions = [], children }) {
  const ref = useRef(null);
  const openRef = useRef(open);
  openRef.current = open;

  useElementEvents(ref, {
    hide: () => { if (openRef.current) onClose?.(); },
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    const apply = () => {
      if (cancelled) return;
      if (open) el.showOverlay?.();
      else el.hideOverlay?.();
    };
    if (typeof el.showOverlay === "function") apply();
    else if (typeof customElements !== "undefined") customElements.whenDefined("s-modal").then(apply);
    return () => { cancelled = true; };
  }, [open]);

  return (
    <s-modal ref={ref} id={id} heading={heading} size={size}>
      {children}
      {primaryAction && (
        <s-button
          slot="primary-action"
          variant="primary"
          tone={primaryAction.destructive ? "critical" : undefined}
          loading={bool(primaryAction.loading)}
          disabled={bool(primaryAction.disabled)}
          onClick={primaryAction.onAction}
        >
          {primaryAction.content}
        </s-button>
      )}
      {secondaryActions.map((a) => (
        <s-button
          key={a.content}
          slot="secondary-actions"
          variant="secondary"
          tone={a.destructive ? "critical" : undefined}
          disabled={bool(a.disabled)}
          onClick={a.onAction}
        >
          {a.content}
        </s-button>
      ))}
    </s-modal>
  );
}

// ─── Small layout helpers ─────────────────────────────────────

/** A key figure for overview rows: label, big number, optional help line. */
export function MetricCard({ label, value, help, icon, tone }) {
  return (
    <s-box padding="base" background="base" borderRadius="base" border="base">
      <s-stack gap="small-200">
        <s-stack direction="inline" gap="small-200" alignItems="center">
          {icon && <s-icon type={icon} tone={tone} size="small" />}
          <s-text color="subdued">{label}</s-text>
        </s-stack>
        <s-heading>{value}</s-heading>
        {help && <s-text color="subdued">{help}</s-text>}
      </s-stack>
    </s-box>
  );
}

/**
 * The page's right column. Polaris draws an <s-section slot="aside"> flat (square, no padding),
 * so a rounded box inside one showed its square corners behind it. Wrap the aside cards in
 * <Aside> and use <AsideCard> for each: a heading and a rounded card, like the main column.
 */
export function Aside({ children }) {
  return <s-stack slot="aside" gap="large">{children}</s-stack>;
}

export function AsideCard({ heading, children }) {
  return (
    <s-stack gap="small-300">
      {heading && <s-heading>{heading}</s-heading>}
      <s-box padding="base" background="base" border="base" borderRadius="large-100">
        {children}
      </s-box>
    </s-stack>
  );
}

/** Previous / next pager under lists. */
export function Pager({ page, totalPages, onPrevious, onNext, label }) {
  if (!totalPages || totalPages <= 1) return null;
  return (
    <s-stack direction="inline" gap="base" alignItems="center" justifyContent="center">
      <s-button variant="secondary" icon="chevron-left" accessibilityLabel="Previous page" disabled={bool(page <= 1)} onClick={onPrevious} />
      <s-text color="subdued">{label ?? `${page} / ${totalPages}`}</s-text>
      <s-button variant="secondary" icon="chevron-right" accessibilityLabel="Next page" disabled={bool(page >= totalPages)} onClick={onNext} />
    </s-stack>
  );
}
