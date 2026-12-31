// app/routes/app.analytics.jsx — Surveys list (status, targeting, edit, delete)

import { json } from "@remix-run/node";
import { useLoaderData, useNavigate } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { useState } from "react";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";
import { getSurveyStatus, STATUS_BADGE, describeTarget } from "../utils/surveyStatus";
import { bool, Modal, MetricCard } from "../components/polaris";

import { MAX_SURVEYS, PLAN_LABELS, questionLimitFor } from "../config/plans";

const prisma = new PrismaClient();

const LANGUAGES = {
  default: { label: "English" },
  french: { label: "French" },
  spanish: { label: "Spanish" },
  italian: { label: "Italian" },
  german: { label: "German" },
};

const getLang = (survey) =>
  survey.language ?? (survey.isFrenchVersion ? "french" : "default");

// Survey status → Polaris web component badge tone ("attention" only exists in Polaris React)
const statusTone = (status) => {
  const tone = STATUS_BADGE[status]?.tone;
  return tone === "attention" ? "warning" : tone;
};

const PLACEMENT_LABELS = { storefront: "Storefront", both: "Thank-you page + storefront" };

const questionKind = (q) =>
  q.questionType === "rating" ? { label: "Star rating", tone: "info" }
  : q.questionType === "nps" ? { label: "NPS", tone: "info" }
  : q.isConditional ? { label: "Yes / No", tone: "warning" }
  : q.isMultiChoice ? { label: "Multiple choice", tone: "success" }
  : q.isTextBox ? { label: "Text box", tone: "neutral" }
  : { label: "Single choice", tone: "info" };

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const shopPlan = await getShopPlanFromDB(shop);
  const planName = shopPlan.name ?? "free";
  const rawLimit = questionLimitFor(planName);

  const surveys = await prisma.survey.findMany({
    where: { shop },
    include: { questions: { include: { answers: true } } },
  });

  const usedLanguages = surveys.map((s) => getLang(s));
  const totalQuestions = surveys.reduce((sum, s) => sum + (s.questions?.length || 0), 0);

  // Star rating and NPS questions have their own type (they used to be counted as single choice)
  let singleCount = 0, multiCount = 0, condCount = 0, textCount = 0, ratingCount = 0, npsCount = 0;
  surveys.forEach((s) =>
    s.questions?.forEach((q) => {
      if (q.questionType === "rating") ratingCount++;
      else if (q.questionType === "nps") npsCount++;
      else if (q.isConditional) condCount++;
      else if (q.isMultiChoice) multiCount++;
      else if (q.isTextBox) textCount++;
      else singleCount++;
    })
  );

  return json({
    surveys, shop, planName,
    questionLimit: rawLimit === Infinity ? null : rawLimit,
    maxSurveys: MAX_SURVEYS, usedLanguages, totalQuestions,
    typeCounts: { singleCount, multiCount, condCount, textCount, ratingCount, npsCount },
  });
};

// ─── COMPONENT ────────────────────────────────────────────────
export default function AnalyticsDashboard() {
  const {
    surveys, planName, questionLimit,
    maxSurveys, totalQuestions, typeCounts,
  } = useLoaderData();

  const navigate = useNavigate();
  const t = getT(LANG_KEY_TO_ISO.default ?? "en");

  const limitLabel = questionLimit === null ? "Unlimited" : questionLimit;
  const hasReachedLimit = surveys.length >= maxSurveys;
  const goCreate = () => navigate("/app/create-survey?surveyLang=default");

  // Delete state
  const [surveyToDelete, setSurveyToDelete] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  // View modal
  const [activeSurvey, setActiveSurvey] = useState(null);

  // Toggle state (one survey at a time)
  const [togglingId, setTogglingId] = useState(null);
  const [toggleError, setToggleError] = useState("");

  const handleToggleSurvey = async (survey) => {
    setTogglingId(survey.id); setToggleError("");
    try {
      const res = await fetch("/api/toggle-survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ surveyId: survey.id, isActive: survey.isActive === false }),
      });
      if (!res.ok) throw new Error("toggle failed");
      navigate("/app/analytics", { replace: true });
    } catch (e) {
      console.error(e);
      setToggleError("Could not change the survey status. Please try again.");
    } finally {
      setTogglingId(null);
    }
  };

  const cancelDeleteSurvey = () => { if (!isDeleting) { setSurveyToDelete(null); setDeleteError(""); } };

  const confirmDeleteSurvey = async () => {
    if (!surveyToDelete) return;
    setIsDeleting(true); setDeleteError("");
    try {
      const res = await fetch("/api/delete-survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ surveyId: surveyToDelete.id }),
      });
      if (res.ok) {
        setIsDeleting(false); setSurveyToDelete(null);
        navigate("/app/analytics", { replace: true });
      } else { setIsDeleting(false); setDeleteError("Failed to delete survey."); }
    } catch (e) { console.error(e); setIsDeleting(false); setDeleteError("Failed to delete survey."); }
  };

  const { singleCount, multiCount, condCount, textCount, ratingCount = 0, npsCount = 0 } = typeCounts;
  const pct = (n) => totalQuestions > 0 ? Math.round((n / totalQuestions) * 100) : 0;

  return (
    <s-page heading="Surveys">
      <s-button slot="primary-action" variant="primary" icon="plus" disabled={bool(hasReachedLimit)} onClick={goCreate}>
        {t("create_new_survey")}
      </s-button>
      <s-button slot="secondary-actions" variant="secondary" onClick={() => navigate("/app/settings/plan")}>
        {t("manage_plan")}
      </s-button>

      {hasReachedLimit && (
        <s-banner tone="warning" heading={`${t("max_survey_limit")} (${maxSurveys}/${maxSurveys})`}>
          {t("delete_to_create")}
        </s-banner>
      )}
      {toggleError && <s-banner tone="critical">{toggleError}</s-banner>}

      {/* ── Overview ── */}
      <s-section heading="Overview">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr, 1fr" gap="base">
            <MetricCard icon="clipboard-checklist" label={t("total_surveys")} value={`${surveys.length} / ${maxSurveys}`} help="You can keep up to 10 surveys" />
            <MetricCard icon="list-numbered" label={t("total_questions")} value={totalQuestions}
              help={surveys.length ? `About ${Math.round(totalQuestions / surveys.length)} per survey` : "No questions yet"} />
            <MetricCard icon="plan" label={t("questions_per_survey")} value={limitLabel} help={`${PLAN_LABELS[planName] ?? planName} plan limit`} />
          </s-grid>
        </s-query-container>
        {planName !== "advanced" && (
          <s-box paddingBlockStart="base">
            <s-button variant="secondary" icon="arrow-up-right" onClick={() => navigate("/app/settings/plan")}>{t("upgrade_for_more")}</s-button>
          </s-box>
        )}
      </s-section>

      {/* ── All surveys ── */}
      <s-section heading={t("your_surveys")} padding="none">
        {surveys.length === 0 ? (
          <s-box padding="base">
            <s-empty-state heading={t("no_surveys_yet")}>
              <s-icon slot="graphic" type="clipboard-checklist" />
              <s-text slot="subheading">{t("no_surveys_desc")}</s-text>
              <s-button slot="primary-action" variant="primary" icon="plus" disabled={bool(hasReachedLimit)} onClick={goCreate}>
                {t("create_new_survey")}
              </s-button>
            </s-empty-state>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Survey</s-table-header>
              <s-table-header listSlot="inline">Status</s-table-header>
              <s-table-header>Shows on</s-table-header>
              <s-table-header>Who sees it</s-table-header>
              <s-table-header format="numeric">Questions</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {surveys.map((survey) => {
                const status = getSurveyStatus(survey);
                const isOff = survey.isActive === false;
                return (
                  <s-table-row key={survey.id}>
                    <s-table-cell><s-text type="strong">{survey.title}</s-text></s-table-cell>
                    <s-table-cell><s-badge tone={statusTone(status)}>{STATUS_BADGE[status]?.label ?? status}</s-badge></s-table-cell>
                    <s-table-cell>{PLACEMENT_LABELS[survey.placement] ?? "Thank-you page"}</s-table-cell>
                    <s-table-cell>{describeTarget(survey)}</s-table-cell>
                    <s-table-cell>{survey.questions?.length || 0}</s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200">
                        <s-button
                          variant="secondary"
                          icon={isOff ? "play" : "pause-circle"}
                          loading={bool(togglingId === survey.id)}
                          disabled={bool(togglingId !== null && togglingId !== survey.id)}
                          onClick={() => handleToggleSurvey(survey)}
                        >
                          {isOff ? "Turn on" : "Turn off"}
                        </s-button>
                        <s-button variant="secondary" icon="view" accessibilityLabel={`${t("view_survey")}: ${survey.title}`} onClick={() => setActiveSurvey(survey)} />
                        <s-button variant="secondary" icon="edit" accessibilityLabel={`${t("edit_survey")}: ${survey.title}`} onClick={() => navigate(`/app/create-survey?edit=${survey.id}`)} />
                        <s-button variant="secondary" tone="critical" icon="delete" accessibilityLabel={`${t("delete_survey")}: ${survey.title}`} onClick={() => setSurveyToDelete(survey)} />
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {/* ── Question types ── */}
      {totalQuestions > 0 && (
        <s-section heading={t("question_types_breakdown")}>
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr, 1fr 1fr" gap="base">
              {[
                { label: t("single_choice"), count: singleCount },
                { label: t("multi_choice"), count: multiCount },
                { label: t("conditional"), count: condCount },
                { label: t("text_box"), count: textCount },
                { label: "Star rating", count: ratingCount },
                { label: "NPS score", count: npsCount },
              ].map(({ label, count }) => (
                <s-box key={label} padding="base" borderRadius="base" border="base">
                  <s-stack gap="small-200">
                    <s-text color="subdued">{label}</s-text>
                    <s-heading>{`${count}`}</s-heading>
                    <s-progress value={count} max={totalQuestions || 1} accessibilityLabel={`${label}: ${pct(count)}%`} />
                    <s-text color="subdued">{`${pct(count)}%`}</s-text>
                  </s-stack>
                </s-box>
              ))}
            </s-grid>
          </s-query-container>
        </s-section>
      )}

      {/* ── Delete modal ── */}
      <Modal
        id="delete-survey-modal"
        open={!!surveyToDelete}
        onClose={cancelDeleteSurvey}
        heading={t("confirm_deletion")}
        primaryAction={{ content: isDeleting ? t("deleting") : t("delete_permanently"), onAction: confirmDeleteSurvey, destructive: true, loading: isDeleting, disabled: isDeleting }}
        secondaryActions={[{ content: t("cancel"), onAction: cancelDeleteSurvey, disabled: isDeleting }]}
      >
        <s-stack gap="base">
          {surveyToDelete && <s-paragraph><s-text type="strong">{surveyToDelete.title}</s-text></s-paragraph>}
          {deleteError && <s-banner tone="critical">{deleteError}</s-banner>}
          <s-banner tone="critical" heading={t("cannot_undo")}>
            <s-stack gap="small-200">
              <s-paragraph>{t("delete_warning")}</s-paragraph>
              <s-unordered-list>
                <s-list-item>{t("delete_item_survey")}</s-list-item>
                <s-list-item>{t("delete_item_responses")}</s-list-item>
                <s-list-item>{t("delete_item_analytics")}</s-list-item>
              </s-unordered-list>
            </s-stack>
          </s-banner>
        </s-stack>
      </Modal>

      {/* ── View modal ── */}
      <Modal
        id="view-survey-modal"
        open={!!activeSurvey}
        onClose={() => setActiveSurvey(null)}
        heading={activeSurvey?.title ?? ""}
        size="large"
        secondaryActions={activeSurvey ? [{ content: t("edit_survey"), onAction: () => { const id = activeSurvey.id; setActiveSurvey(null); navigate(`/app/create-survey?edit=${id}`); } }] : []}
      >
        {activeSurvey && (
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200">
              <s-badge tone={statusTone(getSurveyStatus(activeSurvey))}>{STATUS_BADGE[getSurveyStatus(activeSurvey)]?.label}</s-badge>
              <s-badge>{`${activeSurvey.questions?.length || 0} ${t("questions_label")}`}</s-badge>
              <s-badge>{LANGUAGES[getLang(activeSurvey)]?.label ?? "English"}</s-badge>
            </s-stack>
            {(activeSurvey.questions || []).map((question, qIdx) => {
              const kind = questionKind(question);
              return (
                <s-box key={question.id} padding="base" borderRadius="base" border="base">
                  <s-stack gap="small-200">
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-text color="subdued">{`Q${qIdx + 1}`}</s-text>
                      <s-text type="strong">{question.text}</s-text>
                      <s-badge tone={kind.tone}>{kind.label}</s-badge>
                    </s-stack>
                    {!question.isTextBox && !question.questionType && (question.answers || []).length > 0 && (
                      <s-unordered-list>
                        {question.answers.map((a) => <s-list-item key={a.id}>{a.text}</s-list-item>)}
                      </s-unordered-list>
                    )}
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        )}
      </Modal>
    </s-page>
  );
}
