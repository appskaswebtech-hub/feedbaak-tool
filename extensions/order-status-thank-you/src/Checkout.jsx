import '@shopify/ui-extensions/preact';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { sanitizeCheckoutStyle } from './style.js';

// The live app. Live builds always use it.
const PRODUCTION_URL = 'https://quiz.kaswebtechsolutions.com';

// `shopify app dev` builds this extension with NODE_ENV=development and APP_URL set to the dev tunnel;
// `shopify app deploy` builds it with NODE_ENV=production and no APP_URL. Both values are replaced at
// build time, so a deployed extension can only ever talk to PRODUCTION_URL, and local testing needs
// no setting in the checkout editor.
function appUrl() {
  let mode = 'production';
  let devUrl = '';
  try { mode = process.env.NODE_ENV; } catch (_) { /* not replaced at build time */ }
  try { devUrl = process.env.APP_URL; } catch (_) { /* only provided by shopify app dev */ }
  if (mode === 'development' && typeof devUrl === 'string' && /^https:\/\/[^/\s]+/.test(devUrl)) {
    return devUrl.replace(/\/+$/, '');
  }
  return PRODUCTION_URL;
}
const API_BASE_URL = appUrl();

const TONES = ['info', 'success', 'warning', 'critical'];

/** "10%" or the fixed amount in the shop currency the discount is created in */
function rewardAmount(reward) {
  if (!reward) return '';
  if (reward.type === 'percentage') return `${reward.value}%`;
  if (reward.currency) {
    try { return shopify.i18n.formatCurrency(reward.value, { currency: reward.currency }); } catch (_) { /* fall through */ }
    return `${reward.value} ${reward.currency}`;
  }
  try { return shopify.i18n.formatCurrency(reward.value); } catch (_) { return String(reward.value); }
}

/** Replaces {name} placeholders */
const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (values[k] !== undefined ? String(values[k]) : m));

/**
 * A text in the style the merchant picked. Checkout components only allow these looks and the
 * checkout's own tones (no CSS), on every plan. Returns null for an empty text.
 */
function styledText(text, look, color, align) {
  if (text === undefined || text === null || String(text).trim() === '') return null;
  let node;
  if (look === 'heading') {
    node = <s-heading>{text}</s-heading>;
  } else {
    const props = {};
    if (color === 'subdued') props.color = 'subdued';
    else if (TONES.includes(color)) props.tone = color;
    if (look === 'bold') props.type = 'strong';
    else if (look === 'small') props.type = 'small';
    else if (look === 'italic') props.type = 'emphasis';
    node = <s-text {...props}>{text}</s-text>;
  }
  return align === 'center' ? <s-stack alignItems="center">{node}</s-stack> : node;
}

/** s-box properties of the survey card */
function cardProps(st) {
  const props = { padding: st.padding, borderRadius: st.radius };
  props.border = st.border === 'none' ? 'none' : st.borderStyle === 'solid' ? st.border : `${st.border} base ${st.borderStyle}`;
  if (st.background !== 'auto') props.background = st.background;
  return props;
}

export default async () => {
  render(<ProductReview />, document.body);
};

/** Where to go after an answer: a question number (1-based), 'end', or null for "next question" */
function nextStep(question, answerText) {
  const rules = Array.isArray(question.branchRules) ? question.branchRules : [];
  const answer = String(answerText ?? '');
  for (const rule of rules) {
    const a = Number(answer);
    const v = Number(rule.value);
    const hit =
      rule.op === 'eq' ? answer.toLowerCase() === String(rule.value).toLowerCase()
      : rule.op === 'lte' ? !Number.isNaN(a) && !Number.isNaN(v) && a <= v
      : rule.op === 'gte' ? !Number.isNaN(a) && !Number.isNaN(v) && a >= v
      : false;
    if (hit) return rule.goTo;
  }
  // Original behaviour for Yes/No questions without custom rules
  if (rules.length === 0 && question.isConditional && ['no', 'non'].includes(answer.toLowerCase())) return 'end';
  return null;
}

function ProductReview() {
  const orderId = String(shopify.orderConfirmation?.value?.order?.id ?? '').match(/\d+/g)?.pop() ?? '';
  const userEmail = shopify.buyerIdentity?.email?.value;
  const shop = String(shopify.shop?.myshopifyDomain || shopify.shop?.storefrontUrl || '').replace(/^https?:\/\//, '');

  const [survey, setSurvey] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [answers, setAnswers] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selected, setSelected] = useState([]); // selected answer ids (strings) for the current question
  const [textInput, setTextInput] = useState('');
  const [done, setDone] = useState(false);
  const [alreadyReviewed, setAlreadyReviewed] = useState(false);
  const [reward, setReward] = useState(null); // { code, type, value } once the survey is finished
  const [copied, setCopied] = useState(false);
  const saveQueue = useRef(Promise.resolve()); // saves run one after another, so the server never sees two at once

  // Design and texts chosen by the merchant (defaults = the original look)
  const st = sanitizeCheckoutStyle(survey?.design?.checkout);

  // Skip the form if this buyer already answered for this order
  useEffect(() => {
    let active = true;
    Promise.resolve(shopify.storage?.read?.('product-reviewed'))
      .then((value) => { if (active && value && String(value) === orderId) setAlreadyReviewed(true); })
      .catch(() => {});
    // Keep showing an earned code if the buyer reloads the page
    Promise.resolve(shopify.storage?.read?.('survey-reward'))
      .then((value) => {
        const saved = typeof value === 'string' ? JSON.parse(value) : value;
        if (active && saved && String(saved.orderId) === orderId && saved.code) setReward(saved);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [orderId]);

  // Ask the server which survey fits this order (active, scheduled, targeted)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const productIds = (shopify.lines?.value ?? [])
          .map((line) => line?.merchandise?.product?.id)
          .filter(Boolean)
          .join(',');
        const params = new URLSearchParams({
          shop,
          // Shipping country is the order's real destination; storefront country is the fallback
          country: String(shopify.shippingAddress?.value?.countryCode || shopify.localization?.country?.value?.isoCode || ''),
          total: String(shopify.cost?.totalAmount?.value?.amount ?? '0'),
          productIds,
        });
        const res = await fetch(`${API_BASE_URL}/app/active-survey?${params}`);
        const data = await res.json();
        if (!active) return;
        if (res.ok && data.survey) setSurvey(data.survey);
        else setLoadError(true); // no survey for this order: show nothing
      } catch (error) {
        console.error('Failed to fetch survey:', error);
        if (active) setLoadError(true);
      }
    })();
    return () => { active = false; };
  }, [shop]);

  function send(updatedAnswers, complete = false) {
    const run = () => sendNow(updatedAnswers, complete);
    const next = saveQueue.current.then(run, run);
    saveQueue.current = next.catch(() => {});
    return next;
  }

  async function sendNow(updatedAnswers, complete) {
    const params = new URLSearchParams({
      shop,
      shopDomain: shop,
      email: userEmail ?? '',
      surveyTitle: survey?.title ?? '',
      orderId,
      answers: JSON.stringify(updatedAnswers.filter(Boolean)),
    });
    if (complete) {
      params.set('complete', '1');
      // Signed by Shopify: lets the server verify this checkout before it creates a reward code
      try { params.set('token', await shopify.sessionToken.get()); } catch (_) { /* no token: answers still save */ }
    }
    const res = await fetch(`${API_BASE_URL}/app/proxy?${params}`, { method: 'GET' });
    if (!res.ok) throw new Error('Failed to submit review');
    return res.json();
  }

  async function saveProgress(updatedAnswers) {
    try { await send(updatedAnswers); } catch (error) { console.error('Error saving answer:', error); }
  }

  async function finish(updatedAnswers) {
    if (!updatedAnswers.some(Boolean)) return; // nothing answered yet: don't save an empty response
    setLoading(true);
    try {
      const result = await send(updatedAnswers, true);
      if (result?.discountCode && survey?.reward) {
        const earned = { orderId, code: result.discountCode, type: survey.reward.type, value: survey.reward.value, currency: survey.reward.currency ?? null };
        setReward(earned);
        try { await shopify.storage?.write?.('survey-reward', JSON.stringify(earned)); } catch (_) { /* optional */ }
      }
      try { await shopify.storage?.write?.('product-reviewed', orderId); } catch (_) { /* optional */ }
      setDone(true);
    } catch (error) {
      console.error('Error submitting review:', error);
    } finally {
      setLoading(false);
    }
  }

  const rewardBox = reward ? (
    <s-box border="base" padding="base" borderRadius="base" {...(st.rewardBackground !== 'auto' ? { background: st.rewardBackground } : {})}>
      <s-stack direction="block" gap="small">
        <s-heading>{fill(st.rewardTitle, { amount: rewardAmount(reward) })}</s-heading>
        <s-text>{st.rewardText}</s-text>
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-text type="strong">{reward.code}</s-text>
          <s-clipboard-item id="survey-reward-code" text={reward.code} onCopy={() => setCopied(true)} />
          <s-button variant="secondary" commandFor="survey-reward-code" command="--copy">
            {copied ? st.copiedText : st.copyText}
          </s-button>
        </s-stack>
        <s-text color="subdued">{st.rewardNote}</s-text>
      </s-stack>
    </s-box>
  ) : null;

  if (alreadyReviewed && !done) return rewardBox;

  if (done) {
    return (
      <s-box {...cardProps(st)}>
        <s-stack direction="block" gap={st.spacing}>
          <s-stack direction="block" gap="small">
            {styledText(st.thanksTitle, st.thanksTitleLook, st.thanksTitleColor, st.align)}
            {styledText(st.thanksText, st.thanksTextLook, st.thanksTextColor, st.align)}
          </s-stack>
          {rewardBox}
        </s-stack>
      </s-box>
    );
  }

  if (loadError) return null;

  if (!survey) {
    return (
      <s-box border="base" padding="base" borderRadius="base">
        <s-text>{st.loadingText}</s-text>
      </s-box>
    );
  }

  const questions = survey.questions ?? [];
  const question = questions[currentIndex];
  if (!question) return null;

  const isLast = currentIndex === questions.length - 1;
  const answerOptions = question.answers ?? [];
  const isScale = question.questionType === 'rating' || question.questionType === 'nps';
  const textBoxSelected = answerOptions.some((o) => o.haveTextBox && selected.includes(String(o.id)));
  const buttonSize = st.buttonWidth === 'fill' ? { inlineSize: 'fill' } : {};

  function record(answerText) {
    const updated = [...answers];
    updated[currentIndex] = {
      questionTitle: question.text,
      questionNumber: currentIndex + 1,
      answer: answerText,
    };
    setAnswers(updated);
    return updated;
  }

  function goTo(step) {
    if (step === 'end' || step === null || step === undefined) {
      if (step === 'end') return false;
      if (isLast) return false;
      setCurrentIndex(currentIndex + 1);
    } else {
      const target = Number(step) - 1;
      if (!(target > currentIndex) || target >= questions.length) return false;
      setCurrentIndex(target);
    }
    setSelected([]);
    setTextInput('');
    return true;
  }

  // Move on after an answer, or finish when the survey ends here
  function advance(updated, step) {
    if (step === 'end') { finish(updated); return; }
    goTo(step);
  }

  function formatMulti(ids, text) {
    const chosen = answerOptions.filter((o) => ids.includes(String(o.id)));
    const parts = chosen.filter((o) => !o.haveTextBox).map((o) => o.text);
    if (chosen.some((o) => o.haveTextBox) && text.trim() !== '') parts.push(`other(${text})`);
    return parts.join(',');
  }

  function onChoiceChange(event) {
    const values = (event.currentTarget.values ?? []).map(String);

    if (question.isMultiChoice) {
      setSelected(values);
      saveProgress(record(formatMulti(values, textInput)));
      return;
    }

    const id = values[values.length - 1];
    if (id === undefined) return;
    const option = answerOptions.find((o) => String(o.id) === id);
    if (!option) return;
    setSelected([id]);
    const updated = record(option.haveTextBox && textInput ? `other(${textInput})` : option.text);
    const step = nextStep(question, option.text);

    if (step === 'end') { finish(updated); return; }
    saveProgress(updated);
    if (!option.haveTextBox) setTimeout(() => goTo(step), 100);
  }

  function onScalePick(value) {
    setSelected([value]);
    const updated = record(value);
    const step = nextStep(question, value);
    if (step === 'end') { finish(updated); return; }
    saveProgress(updated);
    if (!isLast) setTimeout(() => goTo(step), 150);
  }

  function onTextChange(value) {
    setTextInput(value);
    if (question.isMultiChoice) record(formatMulti(selected, value));
    else record(`other(${value})`);
  }

  // Next button: go to the next question, honouring any skip rule on the saved answer
  function onSave() {
    const saved = answers[currentIndex]?.answer;
    advance(answers, nextStep(question, saved));
  }

  const scaleValues = question.questionType === 'rating'
    ? ['1', '2', '3', '4', '5']
    : ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
  const scaleLow = question.questionType === 'rating' ? st.ratingLow : st.npsLow;
  const scaleHigh = question.questionType === 'rating' ? st.ratingHigh : st.npsHigh;
  const onFirstQuestion = currentIndex === 0;

  return (
    <s-box {...cardProps(st)}>
      <s-stack direction="block" gap={st.spacing}>
        {onFirstQuestion && styledText(st.title, st.titleLook, st.titleColor, st.align)}
        {onFirstQuestion && styledText(st.description, st.descriptionLook, st.descriptionColor, st.align)}
        {survey.reward && onFirstQuestion
          && styledText(fill(st.teaserText, { amount: rewardAmount(survey.reward) }), st.teaserLook, st.teaserColor, st.align)}
        {st.showCounter
          && styledText(fill(st.counterText, { n: currentIndex + 1, total: questions.length }), st.counterLook, st.counterColor, st.align)}
        {styledText(question.text, st.questionLook, st.questionColor, st.align)}

        {isScale ? (
          <s-stack direction="block" gap="small">
            <s-stack direction="inline" gap="small">
              {scaleValues.map((value) => (
                <s-button
                  key={`${currentIndex}-${value}`}
                  variant={selected.includes(value) ? 'primary' : 'secondary'}
                  onClick={() => onScalePick(value)}
                >
                  {value}
                </s-button>
              ))}
            </s-stack>
            <s-stack direction="inline" gap="base">
              <s-text color="subdued">{scaleLow}</s-text>
              <s-text color="subdued">{scaleHigh}</s-text>
            </s-stack>
          </s-stack>
        ) : question.isTextBox ? (
          <s-text-field
            label={st.textFieldLabel}
            value={textInput}
            onInput={(e) => onTextChange(e.currentTarget.value)}
          />
        ) : (
          <s-choice-list
            name={`quiz-response-${currentIndex}`}
            multiple={question.isMultiChoice}
            {...(st.choiceLayout !== 'auto' ? { variant: st.choiceLayout } : {})}
            onChange={onChoiceChange}
          >
            {answerOptions.map((option) => (
              <s-choice
                key={`${currentIndex}-${option.id}`}
                value={String(option.id)}
                selected={selected.includes(String(option.id))}
              >
                {option.text}
              </s-choice>
            ))}
          </s-choice-list>
        )}

        {textBoxSelected && !question.isTextBox && (
          <s-text-field
            label={st.otherLabel}
            value={textInput}
            onInput={(e) => onTextChange(e.currentTarget.value)}
          />
        )}

        {isLast ? (
          <s-button variant={st.submitVariant} {...buttonSize} loading={loading} onClick={() => finish(answers)}>
            {st.submitText}
          </s-button>
        ) : (question.isMultiChoice || question.isTextBox || textBoxSelected) ? (
          <s-button variant={st.nextVariant} {...buttonSize} onClick={onSave}>
            {st.nextText}
          </s-button>
        ) : null}
      </s-stack>
    </s-box>
  );
}
