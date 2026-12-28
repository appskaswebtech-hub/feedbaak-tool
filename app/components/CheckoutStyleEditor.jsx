// Settings and preview for the thank-you page survey form (Survey.design.checkout).
// The allowed values come from utils/checkoutStyle.js; the checkout extension renders them with
// Shopify's checkout components, so the preview below is an approximation of the default branding.

import { useState } from "react";
import { bool, TextField, TextArea, Select, Switch } from "./polaris";
import { CHECKOUT_STYLE_DEFAULTS } from "../utils/checkoutStyle";

const LOOK_OPTIONS = [
  { label: "Heading (large, bold)", value: "heading" },
  { label: "Bold", value: "bold" },
  { label: "Normal", value: "normal" },
  { label: "Small", value: "small" },
  { label: "Italic", value: "italic" },
];
const COLOR_OPTIONS = [
  { label: "Default", value: "default" },
  { label: "Subdued (grey)", value: "subdued" },
  { label: "Info (blue)", value: "info" },
  { label: "Success (green)", value: "success" },
  { label: "Warning (orange)", value: "warning" },
  { label: "Critical (red)", value: "critical" },
];
const BACKGROUND_OPTIONS = [
  { label: "Default", value: "auto" },
  { label: "White", value: "base" },
  { label: "Light grey", value: "subdued" },
  { label: "None (transparent)", value: "transparent" },
];

// Rough look of Shopify's default checkout branding, for the preview only
const PREVIEW = {
  colors: { default: "#1a1a1a", subdued: "#707070", info: "#005bd3", success: "#0a7d48", warning: "#9a5b00", critical: "#c5280c" },
  background: { auto: "transparent", transparent: "transparent", base: "#ffffff", subdued: "#f4f4f4" },
  border: { none: 0, base: 1, large: 2, "large-100": 3 },
  radius: { none: 0, small: 4, base: 8, large: 12, "large-100": 16 },
  padding: { small: 8, base: 14, large: 20, "large-200": 28 },
  spacing: { small: 8, base: 14, large: 20 },
  primary: "#1773b0",
};

function previewTextStyle(look, color) {
  const base = { margin: 0, lineHeight: 1.4, color: PREVIEW.colors.default };
  if (look === "heading") return { ...base, fontSize: 17, fontWeight: 700 };
  const c = { color: PREVIEW.colors[color] ?? PREVIEW.colors.default };
  if (look === "bold") return { ...base, ...c, fontSize: 14, fontWeight: 600 };
  if (look === "small") return { ...base, ...c, fontSize: 12 };
  if (look === "italic") return { ...base, ...c, fontSize: 14, fontStyle: "italic" };
  return { ...base, ...c, fontSize: 14 };
}

function PreviewText({ look, color, align, children }) {
  if (!children) return null;
  return <div style={{ ...previewTextStyle(look, color), textAlign: align === "center" ? "center" : "left" }}>{children}</div>;
}

function PreviewButton({ variant, width, children }) {
  const primary = variant === "primary";
  return (
    <div style={{
      display: width === "fill" ? "block" : "inline-block", textAlign: "center", padding: "10px 18px", borderRadius: 6, fontSize: 14, fontWeight: 600,
      background: primary ? PREVIEW.primary : "transparent", color: primary ? "#ffffff" : PREVIEW.primary, border: `1px solid ${PREVIEW.primary}`,
    }}>{children}</div>
  );
}

function PreviewChoices({ layout, options }) {
  if (layout === "auto" || layout === "list") {
    return (
      <div style={{ display: "grid", gap: 10 }}>
        {options.map((o, i) => (
          <div key={o} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14, color: PREVIEW.colors.default }}>
            <span style={{ width: 16, height: 16, borderRadius: "50%", border: `1px solid ${i === 0 ? PREVIEW.primary : "#b5b5b5"}`, boxShadow: i === 0 ? `inset 0 0 0 4px ${PREVIEW.primary}` : "none" }} />
            {o}
          </div>
        ))}
      </div>
    );
  }
  const grid = layout === "grid" ? "1fr 1fr" : layout === "inline" ? `repeat(${options.length}, auto)` : "1fr";
  return (
    <div style={{ display: "grid", gridTemplateColumns: grid, gap: 8, justifyContent: "start" }}>
      {options.map((o, i) => (
        <div key={o} style={{ padding: "10px 12px", borderRadius: 6, fontSize: 14, border: `1px solid ${i === 0 ? PREVIEW.primary : "#d4d4d4"}`, color: PREVIEW.colors.default, boxShadow: i === 0 ? `inset 0 0 0 1px ${PREVIEW.primary}` : "none" }}>{o}</div>
      ))}
    </div>
  );
}

const fill = (text, values) => String(text).replace(/\{(\w+)\}/g, (m, k) => (values[k] !== undefined ? values[k] : m));

function rewardLabel(reward) {
  if (!reward) return "10%";
  return reward.type === "percentage" ? `${reward.value || 0}%` : `${reward.value || 0}${reward.currency ? ` ${reward.currency}` : ""}`;
}

/** One text with its style and colour on a single row */
function TextRow({ s, set, disabled, label, textKey, lookKey, colorKey, multiline, details, placeholder }) {
  const Field = multiline ? TextArea : TextField;
  return (
    <s-grid gridTemplateColumns="@container (inline-size > 560px) 2fr 1fr 1fr, 1fr" gap="small-200" alignItems="start">
      <Field label={label} value={s[textKey]} onChange={(v) => set({ [textKey]: v })} details={details} placeholder={placeholder}
        rows={multiline ? 2 : undefined} maxLength={multiline ? 300 : 120} disabled={disabled} />
      <Select label="Style" options={LOOK_OPTIONS} value={s[lookKey]} onChange={(v) => set({ [lookKey]: v })} disabled={disabled} />
      <Select label="Color" options={COLOR_OPTIONS} value={s[colorKey]} onChange={(v) => set({ [colorKey]: v })}
        disabled={bool(disabled || s[lookKey] === "heading")} details={s[lookKey] === "heading" ? "Headings use the checkout heading color" : undefined} />
    </s-grid>
  );
}

function Group({ title, children }) {
  return (
    <s-stack gap="small-200">
      <s-text type="strong">{title}</s-text>
      {children}
      <s-divider />
    </s-stack>
  );
}

export default function CheckoutStyleEditor({ value, onChange, disabled, sampleQuestion, reward }) {
  const s = { ...CHECKOUT_STYLE_DEFAULTS, ...(value || {}) };
  const set = (patch) => onChange(patch);
  const [view, setView] = useState("question");

  const options = (sampleQuestion?.options ?? []).map((o) => o.text).filter(Boolean).slice(0, 4);
  const previewOptions = options.length ? options : ["Google search", "Facebook / Instagram", "Friend or family"];
  const amount = rewardLabel(reward);
  const card = {
    background: PREVIEW.background[s.background], borderRadius: PREVIEW.radius[s.radius], padding: PREVIEW.padding[s.padding],
    border: PREVIEW.border[s.border] ? `${PREVIEW.border[s.border]}px ${s.borderStyle} #d4d4d4` : "none",
    display: "grid", gap: PREVIEW.spacing[s.spacing],
  };

  return (
    <s-section heading="Design and texts (thank-you page)">
      <s-stack gap="base">
        <s-banner tone="info">
          Shopify does not let apps use custom colors or fonts on the checkout and thank-you pages, on any plan. The colors below are the checkout&apos;s own text colors, and their exact shades follow your checkout branding (Settings &gt; Checkout &gt; Customize).
        </s-banner>

        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 760px) 3fr 2fr, 1fr" gap="base" alignItems="start">
            <s-stack gap="base">
              <Group title="Card">
                <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr 1fr, 1fr" gap="small-200">
                  <Select label="Background" options={BACKGROUND_OPTIONS} value={s.background} onChange={(v) => set({ background: v })} disabled={disabled} />
                  <Select label="Border" options={[{ label: "None", value: "none" }, { label: "Thin", value: "base" }, { label: "Medium", value: "large" }, { label: "Thick", value: "large-100" }]} value={s.border} onChange={(v) => set({ border: v })} disabled={disabled} />
                  <Select label="Border style" options={[{ label: "Solid", value: "solid" }, { label: "Dashed", value: "dashed" }, { label: "Dotted", value: "dotted" }]} value={s.borderStyle} onChange={(v) => set({ borderStyle: v })} disabled={bool(disabled || s.border === "none")} />
                  <Select label="Corners" options={[{ label: "Square", value: "none" }, { label: "Slightly rounded", value: "small" }, { label: "Rounded", value: "base" }, { label: "More rounded", value: "large" }, { label: "Very rounded", value: "large-100" }]} value={s.radius} onChange={(v) => set({ radius: v })} disabled={disabled} />
                  <Select label="Inner space" options={[{ label: "Compact", value: "small" }, { label: "Normal", value: "base" }, { label: "Comfortable", value: "large" }, { label: "Spacious", value: "large-200" }]} value={s.padding} onChange={(v) => set({ padding: v })} disabled={disabled} />
                  <Select label="Space between items" options={[{ label: "Small", value: "small" }, { label: "Normal", value: "base" }, { label: "Large", value: "large" }]} value={s.spacing} onChange={(v) => set({ spacing: v })} disabled={disabled} />
                </s-grid>
                <Select label="Text alignment" options={[{ label: "Left", value: "start" }, { label: "Center", value: "center" }]} value={s.align} onChange={(v) => set({ align: v })} details="For the title, texts and question. Answers and buttons stay in place." disabled={disabled} />
              </Group>

              <Group title="Title and description (optional)">
                <TextRow s={s} set={set} disabled={disabled} label="Title" textKey="title" lookKey="titleLook" colorKey="titleColor" placeholder="For example: Help us improve" details="Leave empty to hide it" />
                <TextRow s={s} set={set} disabled={disabled} label="Description" textKey="description" lookKey="descriptionLook" colorKey="descriptionColor" multiline placeholder="For example: It takes less than 30 seconds." details="Leave empty to hide it" />
              </Group>

              {reward && (
                <Group title="Reward line">
                  <TextRow s={s} set={set} disabled={disabled} label="Text" textKey="teaserText" lookKey="teaserLook" colorKey="teaserColor" details="{amount} becomes the reward, for example 10%" />
                </Group>
              )}

              <Group title="Question counter">
                <Switch label="Show the question counter" checked={s.showCounter} onChange={(v) => set({ showCounter: v })} disabled={disabled} />
                {s.showCounter && (
                  <TextRow s={s} set={set} disabled={disabled} label="Text" textKey="counterText" lookKey="counterLook" colorKey="counterColor" details="{n} is the question number and {total} the number of questions" />
                )}
              </Group>

              <Group title="Questions and answers">
                <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr 1fr, 1fr" gap="small-200">
                  <Select label="Question style" options={LOOK_OPTIONS} value={s.questionLook} onChange={(v) => set({ questionLook: v })} disabled={disabled} />
                  <Select label="Question color" options={COLOR_OPTIONS} value={s.questionColor} onChange={(v) => set({ questionColor: v })} disabled={bool(disabled || s.questionLook === "heading")} details={s.questionLook === "heading" ? "Headings use the checkout heading color" : undefined} />
                  <Select label="Answer layout" options={[{ label: "Automatic", value: "auto" }, { label: "List", value: "list" }, { label: "Stacked buttons", value: "block" }, { label: "Buttons in a row", value: "inline" }, { label: "Grid", value: "grid" }]} value={s.choiceLayout} onChange={(v) => set({ choiceLayout: v })} disabled={disabled} />
                </s-grid>
                <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr, 1fr" gap="small-200">
                  <TextField label="Text box label" value={s.textFieldLabel} onChange={(v) => set({ textFieldLabel: v })} maxLength={60} disabled={disabled} />
                  <TextField label='"Other" answer label' value={s.otherLabel} onChange={(v) => set({ otherLabel: v })} maxLength={60} disabled={disabled} />
                  <TextField label="Star rating: low label" value={s.ratingLow} onChange={(v) => set({ ratingLow: v })} maxLength={40} disabled={disabled} />
                  <TextField label="Star rating: high label" value={s.ratingHigh} onChange={(v) => set({ ratingHigh: v })} maxLength={40} disabled={disabled} />
                  <TextField label="NPS: low label" value={s.npsLow} onChange={(v) => set({ npsLow: v })} maxLength={40} disabled={disabled} />
                  <TextField label="NPS: high label" value={s.npsHigh} onChange={(v) => set({ npsHigh: v })} maxLength={40} disabled={disabled} />
                </s-grid>
              </Group>

              <Group title="Buttons">
                <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr, 1fr" gap="small-200">
                  <TextField label="Submit button text" value={s.submitText} onChange={(v) => set({ submitText: v })} maxLength={30} disabled={disabled} />
                  <Select label="Submit button style" options={[{ label: "Primary (filled)", value: "primary" }, { label: "Secondary (outline)", value: "secondary" }]} value={s.submitVariant} onChange={(v) => set({ submitVariant: v })} disabled={disabled} />
                  <TextField label="Next button text" value={s.nextText} onChange={(v) => set({ nextText: v })} maxLength={30} details="Shown on multiple choice and text questions" disabled={disabled} />
                  <Select label="Next button style" options={[{ label: "Primary (filled)", value: "primary" }, { label: "Secondary (outline)", value: "secondary" }]} value={s.nextVariant} onChange={(v) => set({ nextVariant: v })} disabled={disabled} />
                </s-grid>
                <Select label="Button width" options={[{ label: "Fit the text", value: "auto" }, { label: "Full width", value: "fill" }]} value={s.buttonWidth} onChange={(v) => set({ buttonWidth: v })} disabled={disabled} />
              </Group>

              <Group title="After the survey">
                <TextRow s={s} set={set} disabled={disabled} label="Thank-you title" textKey="thanksTitle" lookKey="thanksTitleLook" colorKey="thanksTitleColor" />
                <TextRow s={s} set={set} disabled={disabled} label="Thank-you message" textKey="thanksText" lookKey="thanksTextLook" colorKey="thanksTextColor" multiline />
              </Group>

              {reward && (
                <Group title="Reward code box">
                  <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr, 1fr" gap="small-200">
                    <Select label="Box background" options={BACKGROUND_OPTIONS} value={s.rewardBackground} onChange={(v) => set({ rewardBackground: v })} disabled={disabled} />
                    <TextField label="Title" value={s.rewardTitle} onChange={(v) => set({ rewardTitle: v })} details="{amount} becomes the reward" maxLength={80} disabled={disabled} />
                    <TextField label="Text above the code" value={s.rewardText} onChange={(v) => set({ rewardText: v })} maxLength={120} disabled={disabled} />
                    <TextField label="Note below the code" value={s.rewardNote} onChange={(v) => set({ rewardNote: v })} maxLength={120} disabled={disabled} />
                    <TextField label="Copy button text" value={s.copyText} onChange={(v) => set({ copyText: v })} maxLength={30} disabled={disabled} />
                    <TextField label="Text after copying" value={s.copiedText} onChange={(v) => set({ copiedText: v })} maxLength={30} disabled={disabled} />
                  </s-grid>
                </Group>
              )}

              <s-stack direction="inline" gap="small-200" alignItems="center">
                <TextField label="Loading text" value={s.loadingText} onChange={(v) => set({ loadingText: v })} maxLength={40} disabled={disabled} />
              </s-stack>
              <s-paragraph color="subdued">An empty text goes back to its default when you save.</s-paragraph>
              <s-stack direction="inline">
                <s-button variant="secondary" icon="reset" disabled={bool(disabled)} onClick={() => set({ ...CHECKOUT_STYLE_DEFAULTS })}>Reset design and texts</s-button>
              </s-stack>
            </s-stack>

            {/* Preview */}
            <s-stack gap="small-200">
              <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                <s-text type="strong">Preview</s-text>
                <Select label="Show" labelAccessibilityVisibility="exclusive" options={[{ label: "Question", value: "question" }, { label: "After the survey", value: "done" }]} value={view} onChange={setView} />
              </s-stack>
              <div style={{ background: "#ffffff", border: "1px solid #e3e3e3", borderRadius: 12, padding: 16 }}>
                {view === "question" ? (
                  <div style={card}>
                    <PreviewText look={s.titleLook} color={s.titleColor} align={s.align}>{s.title}</PreviewText>
                    <PreviewText look={s.descriptionLook} color={s.descriptionColor} align={s.align}>{s.description}</PreviewText>
                    {reward && <PreviewText look={s.teaserLook} color={s.teaserColor} align={s.align}>{fill(s.teaserText, { amount })}</PreviewText>}
                    {s.showCounter && <PreviewText look={s.counterLook} color={s.counterColor} align={s.align}>{fill(s.counterText, { n: 1, total: 3 })}</PreviewText>}
                    <PreviewText look={s.questionLook} color={s.questionColor} align={s.align}>{sampleQuestion?.text || "How did you hear about us?"}</PreviewText>
                    <PreviewChoices layout={s.choiceLayout} options={previewOptions} />
                    <div><PreviewButton variant={s.submitVariant} width={s.buttonWidth}>{s.submitText}</PreviewButton></div>
                  </div>
                ) : (
                  <div style={card}>
                    <PreviewText look={s.thanksTitleLook} color={s.thanksTitleColor} align={s.align}>{s.thanksTitle}</PreviewText>
                    <PreviewText look={s.thanksTextLook} color={s.thanksTextColor} align={s.align}>{s.thanksText}</PreviewText>
                    {reward && (
                      <div style={{ background: PREVIEW.background[s.rewardBackground] === "transparent" ? "transparent" : PREVIEW.background[s.rewardBackground], border: "1px solid #d4d4d4", borderRadius: 8, padding: 14, display: "grid", gap: 8 }}>
                        <div style={previewTextStyle("heading")}>{fill(s.rewardTitle, { amount })}</div>
                        <div style={previewTextStyle("normal", "default")}>{s.rewardText}</div>
                        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                          <span style={previewTextStyle("bold", "default")}>THANKS-AB12CD34</span>
                          <PreviewButton variant="secondary" width="auto">{s.copyText}</PreviewButton>
                        </div>
                        <div style={previewTextStyle("normal", "subdued")}>{s.rewardNote}</div>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <s-text color="subdued">Approximate preview. On the thank-you page the form uses your checkout&apos;s fonts and colors.</s-text>
            </s-stack>
          </s-grid>
        </s-query-container>
      </s-stack>
    </s-section>
  );
}
