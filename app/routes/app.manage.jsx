// app/routes/app.manage.jsx — Responses: list, filter, view, delete and export survey answers

import { json, useLoaderData, useNavigate, useNavigation, useSubmit } from "@remix-run/react";
import { useState, useMemo, useCallback, useEffect } from "react";
import { PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { authenticate } from "../shopify.server";
import { getShopDomain } from "../utils/shopDomain.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { planAllows } from "../config/plans";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";
import { bool, Modal, MetricCard, Pager, SearchField, Select, DateField } from "../components/polaris";

const prisma = new PrismaClient();
const ITEMS_PER_PAGE = 10;

export const loader = async ({ request }) => {
  // Outside try/catch: auth redirects/responses thrown here must reach Remix
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const exportAllowed = planAllows((await getShopPlanFromDB(shop)).name, "exportResponses"); // Pro feature
  try {
    const shopDomain = await getShopDomain(admin, shop);
    const feedbacks = await prisma.apiProxyData.findMany({ where: { shop }, orderBy: { createdAt: "desc" } });
    const surveyData = await prisma.survey.findMany({ where: { shop }, include: { questions: true } });
    return json({ feedbacks, surveyData, shop, shopDomain, exportAllowed, success: true });
  } catch (error) {
    console.error("Loader error:", error);
    return json({ feedbacks: [], surveyData: [], shop, shopDomain: null, exportAllowed, success: false, error: error.message }, { status: 500 });
  }
};

export const action = async ({ request }) => {
  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const formData = await request.formData();
    const id = formData.get("id");
    const actionType = formData.get("_action");
    if (!id) return json({ success: false, error: "Missing feedback ID" }, { status: 400 });
    if (actionType === "delete") {
      const feedback = await prisma.apiProxyData.findFirst({ where: { id: parseInt(id, 10), shop } });
      if (!feedback) return json({ success: false, error: "Feedback not found or access denied" }, { status: 403 });
      await prisma.apiProxyData.delete({ where: { id: parseInt(id, 10) } });
      return json({ success: true, message: "Feedback deleted successfully" });
    }
    return json({ success: false, error: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("Action error:", error);
    return json({ success: false, error: "Failed to delete feedback" }, { status: 500 });
  }
};

const formatDate = (dateString) =>
  new Date(dateString).toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
const formatTime = (dateString) =>
  new Date(dateString).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const safeJSONParse = (jsonString, fallback = []) => {
  try { return JSON.parse(jsonString); } catch { return fallback; }
};

// "YYYY-MM-DD" in the merchant's local time
const toDateInput = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const otherText = (value) => (value?.startsWith("other(") ? value.replace(/^other\((.*?)\)$/, "$1") : value);

export default function Manage() {
  const { feedbacks = [], surveyData = [], shop, error, exportAllowed } = useLoaderData();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const submit = useSubmit();
  const isLoading = navigation.state === "loading" || navigation.state === "submitting";

  const t = getT(LANG_KEY_TO_ISO.default ?? "en");

  // ── Dropdown options ───────────────────────────────────────
  const SORT_OPTIONS = useMemo(() => [
    { label: t("fb_sort_newest"), value: "date-desc" },
    { label: t("fb_sort_oldest"), value: "date-asc" },
    { label: t("fb_sort_email_az"), value: "email-asc" },
    { label: t("fb_sort_email_za"), value: "email-desc" },
  ], [t]);

  const STATUS_FILTER_OPTIONS = useMemo(() => [
    { label: t("fb_status_all"), value: "" },
    { label: t("fb_status_completed"), value: "complete" },
    { label: t("fb_status_not_submitted"), value: "incomplete" },
    { label: t("fb_status_partial"), value: "partially" },
  ], [t]);

  const EXPORT_FORMAT_OPTIONS = useMemo(() => [
    { label: t("fb_export_excel"), value: "excel" },
    { label: t("fb_export_csv"), value: "csv" },
    { label: t("fb_export_json"), value: "json" },
  ], [t]);

  const getQuizStatus = useCallback((answers, total) => {
    const count = answers.length;
    if (count === 0) return { label: t("fb_status_not_submitted_label"), tone: "critical" };
    if (total > 0 && count >= total) return { label: t("fb_status_completed_label"), tone: "success" };
    return { label: t("fb_status_partial_label"), tone: "warning" };
  }, [t]);

  // ── State ──────────────────────────────────────────────────
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState("excel");
  const [exportStart, setExportStart] = useState(() => toDateInput(new Date(new Date().setMonth(new Date().getMonth() - 1))));
  const [exportEnd, setExportEnd] = useState(() => toDateInput(new Date()));
  const [selectedFeedback, setSelectedFeedback] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [sortField, setSortField] = useState("date");
  const [sortOrder, setSortOrder] = useState("desc");
  const [currentPage, setCurrentPage] = useState(1);
  const [quizStatusFilter, setQuizStatusFilter] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);

  const processedFeedbacks = useMemo(
    () => feedbacks.map((feedback, index) => ({
      sr: index + 1, id: feedback.id.toString(), email: feedback.email || "N/A",
      date: formatDate(feedback.createdAt), time: formatTime(feedback.createdAt),
      dateObj: new Date(feedback.createdAt), answers: safeJSONParse(feedback.answers), rawFeedback: feedback,
    })),
    [feedbacks],
  );

  const totalQuestions = useMemo(() => surveyData[0]?.questions?.length || 0, [surveyData]);

  const filteredFeedbacks = useMemo(() => {
    let result = [...processedFeedbacks];
    if (searchTerm) {
      const sl = searchTerm.toLowerCase();
      result = result.filter((f) => f.email.toLowerCase().includes(sl));
    }
    if (quizStatusFilter) {
      result = result.filter(({ answers }) => {
        const c = answers.length;
        if (quizStatusFilter === "complete") return totalQuestions > 0 && c >= totalQuestions;
        if (quizStatusFilter === "incomplete") return c === 0;
        if (quizStatusFilter === "partially") return c > 0 && c < totalQuestions;
        return true;
      });
    }
    result.sort((a, b) => {
      if (sortField === "email") { const cmp = a.email.localeCompare(b.email); return sortOrder === "asc" ? cmp : -cmp; }
      const cmp = a.dateObj - b.dateObj; return sortOrder === "asc" ? cmp : -cmp;
    });
    return result;
  }, [processedFeedbacks, searchTerm, sortField, sortOrder, quizStatusFilter, totalQuestions]);

  const statistics = useMemo(() => {
    const total = processedFeedbacks.length;
    const completed = processedFeedbacks.filter((f) => totalQuestions > 0 && f.answers.length >= totalQuestions).length;
    const partial = processedFeedbacks.filter((f) => f.answers.length > 0 && f.answers.length < totalQuestions).length;
    const notSubmitted = processedFeedbacks.filter((f) => f.answers.length === 0).length;
    return { total, completed, partial, notSubmitted };
  }, [processedFeedbacks, totalQuestions]);

  const totalPages = Math.ceil(filteredFeedbacks.length / ITEMS_PER_PAGE);
  const paginatedFeedbacks = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredFeedbacks.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredFeedbacks, currentPage]);

  const handleSearchChange = useCallback((v) => { setSearchTerm(v); setCurrentPage(1); }, []);
  const handleSortChange = useCallback((v) => { const [f, o] = String(v || "date-desc").split("-"); setSortField(f); setSortOrder(o); setCurrentPage(1); }, []);
  const handleQuizStatusChange = useCallback((v) => { setQuizStatusFilter(v); setCurrentPage(1); }, []);
  const clearAllFilters = useCallback(() => { setSearchTerm(""); setQuizStatusFilter(""); setCurrentPage(1); }, []);
  const handleDeleteConfirm = useCallback(() => {
    if (deleteConfirmId) {
      const fd = new FormData(); fd.append("id", deleteConfirmId); fd.append("_action", "delete");
      submit(fd, { method: "post" }); setDeleteConfirmId(null);
    }
  }, [deleteConfirmId, submit]);

  // Export range: whole days, inclusive of the end date
  const exportRange = useMemo(() => {
    const start = exportStart ? new Date(`${exportStart}T00:00:00`) : new Date(0);
    const end = exportEnd ? new Date(`${exportEnd}T23:59:59.999`) : new Date();
    return { start, end };
  }, [exportStart, exportEnd]);
  const exportRows = useMemo(
    () => filteredFeedbacks.filter((f) => f.dateObj >= exportRange.start && f.dateObj <= exportRange.end),
    [filteredFeedbacks, exportRange],
  );

  const closeExport = useCallback(() => setIsExportModalOpen(false), []);

  const handleExport = useCallback(() => {
    if (!exportFormat) return;
    const dataToExport = exportRows.map((f) => ({
      ID: f.id, Email: f.email, "Submitted Date": f.date, "Submitted Time": f.time,
      Status: getQuizStatus(f.answers, totalQuestions).label, "Total Answers": f.answers.length,
      "Total Questions": totalQuestions,
      Answers: f.answers.map((a) => `${a.questionTitle}: ${a.answer}`).join("; "),
    }));
    try {
      if (exportFormat === "excel") {
        const ws = XLSX.utils.json_to_sheet(dataToExport); const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Feedbacks");
        ws["!cols"] = [{ wch: 10 }, { wch: 30 }, { wch: 20 }, { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 60 }];
        XLSX.writeFile(wb, `feedbacks_${shop}_${Date.now()}.xlsx`);
      } else {
        const ws = XLSX.utils.json_to_sheet(dataToExport);
        const content = exportFormat === "csv" ? XLSX.utils.sheet_to_csv(ws) : JSON.stringify(dataToExport, null, 2);
        const type = exportFormat === "csv" ? "text/csv;charset=utf-8;" : "application/json";
        const blob = new Blob([content], { type }); const url = window.URL.createObjectURL(blob);
        const link = document.createElement("a"); link.href = url;
        link.download = `feedbacks_${shop}_${Date.now()}.${exportFormat === "csv" ? "csv" : "json"}`;
        document.body.appendChild(link); link.click(); document.body.removeChild(link); window.URL.revokeObjectURL(url);
      }
      setIsExportModalOpen(false);
    } catch (err) { console.error("Export error:", err); alert("Failed to export."); }
  }, [exportRows, exportFormat, totalQuestions, shop, getQuizStatus]);

  const hasFilters = !!searchTerm || !!quizStatusFilter;

  useEffect(() => { setCurrentPage(1); }, [searchTerm, quizStatusFilter]);

  if (error) {
    return (
      <s-page heading="Responses">
        <s-banner tone="critical" heading="Something went wrong">{t("fb_load_error", { error })}</s-banner>
      </s-page>
    );
  }

  const pctOf = (n) => (statistics.total ? `${Math.round((n / statistics.total) * 100)}% of all` : "0% of all");
  const selectedAnswers = selectedFeedback ? safeJSONParse(selectedFeedback.answers) : [];
  const selectedStatus = selectedFeedback ? getQuizStatus(selectedAnswers, totalQuestions) : null;

  return (
    <s-page heading="Responses">
      {exportAllowed ? (
        <s-button slot="primary-action" variant="primary" icon="export" disabled={bool(processedFeedbacks.length === 0)} onClick={() => setIsExportModalOpen(true)}>
          {t("fb_export_btn")}
        </s-button>
      ) : (
        // Export is a Pro feature: the button leads to the plans
        <s-button slot="primary-action" variant="secondary" icon="lock" onClick={() => navigate("/app/settings/plan")}>
          {`${t("fb_export_btn")} (Pro)`}
        </s-button>
      )}

      {/* ── Summary ── */}
      <s-section heading="Summary">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 700px) 1fr 1fr 1fr 1fr, 1fr 1fr" gap="base">
            <MetricCard icon="chat" label={t("fb_total")} value={statistics.total} help="All submissions" />
            <MetricCard icon="check-circle" tone="success" label={t("fb_completed")} value={statistics.completed} help={pctOf(statistics.completed)} />
            <MetricCard icon="in-progress" tone="warning" label={t("fb_partial")} value={statistics.partial} help={pctOf(statistics.partial)} />
            <MetricCard icon="x-circle" tone="critical" label={t("fb_not_submitted")} value={statistics.notSubmitted} help={pctOf(statistics.notSubmitted)} />
          </s-grid>
        </s-query-container>
      </s-section>

      {/* ── Responses list ── */}
      <s-section heading="All responses" padding="none">
        <s-box padding="base">
          <s-stack gap="base">
            <s-query-container>
              <s-grid gridTemplateColumns="@container (inline-size > 640px) 2fr 1fr 1fr, 1fr" gap="base" alignItems="end">
                <SearchField label={t("fb_search")} labelAccessibilityVisibility="exclusive" placeholder={t("fb_search_placeholder")} value={searchTerm} onChange={handleSearchChange} />
                <Select label={t("fb_sort_by")} labelAccessibilityVisibility="exclusive" options={SORT_OPTIONS} value={`${sortField}-${sortOrder}`} onChange={handleSortChange} />
                <Select label={t("fb_filter_status")} labelAccessibilityVisibility="exclusive" options={STATUS_FILTER_OPTIONS} value={quizStatusFilter} onChange={handleQuizStatusChange} />
              </s-grid>
            </s-query-container>
            {hasFilters && (
              <s-stack direction="inline" gap="small-200" alignItems="center">
                <s-text color="subdued">{t("fb_showing", { filtered: filteredFeedbacks.length, total: processedFeedbacks.length })}</s-text>
                <s-button variant="secondary" onClick={clearAllFilters}>{t("fb_clear_filters")}</s-button>
              </s-stack>
            )}
          </s-stack>
        </s-box>

        {paginatedFeedbacks.length === 0 ? (
          <s-box padding="base">
            <s-empty-state heading={hasFilters ? t("fb_no_match") : t("fb_no_found")}>
              <s-icon slot="graphic" type={hasFilters ? "search" : "chat"} />
              <s-text slot="subheading">{hasFilters ? t("fb_no_match_desc") : t("fb_no_found_desc")}</s-text>
              {hasFilters && <s-button slot="primary-action" variant="primary" onClick={clearAllFilters}>{t("fb_clear_filters")}</s-button>}
            </s-empty-state>
          </s-box>
        ) : (
          <s-table loading={bool(isLoading)}>
            <s-table-header-row>
              <s-table-header format="numeric">{t("fb_col_hash")}</s-table-header>
              <s-table-header listSlot="primary">{t("fb_col_email")}</s-table-header>
              <s-table-header listSlot="secondary">{t("fb_col_date")}</s-table-header>
              <s-table-header>Time</s-table-header>
              <s-table-header listSlot="inline">{t("fb_col_status")}</s-table-header>
              <s-table-header>{t("fb_col_progress")}</s-table-header>
              <s-table-header>{t("fb_col_actions")}</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {paginatedFeedbacks.map(({ sr, id, email, date, time, answers, rawFeedback }) => {
                const status = getQuizStatus(answers, totalQuestions);
                return (
                  <s-table-row key={id}>
                    <s-table-cell>{sr}</s-table-cell>
                    <s-table-cell><s-text type="strong">{email}</s-text></s-table-cell>
                    <s-table-cell>{date}</s-table-cell>
                    <s-table-cell><s-text color="subdued">{time}</s-text></s-table-cell>
                    <s-table-cell><s-badge tone={status.tone}>{status.label}</s-badge></s-table-cell>
                    <s-table-cell><s-text color="subdued">{t("fb_answers_count", { count: answers.length, total: totalQuestions })}</s-text></s-table-cell>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small-200">
                        <s-button variant="secondary" icon="view" accessibilityLabel={t("fb_view_details")} onClick={() => setSelectedFeedback(rawFeedback)}>{t("fb_view")}</s-button>
                        <s-button variant="secondary" tone="critical" icon="delete" accessibilityLabel={t("fb_delete_tooltip")} onClick={() => setDeleteConfirmId(id)} />
                      </s-stack>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}

        {totalPages > 1 && (
          <s-box padding="base">
            <Pager
              page={currentPage}
              totalPages={totalPages}
              onPrevious={() => setCurrentPage((p) => Math.max(1, p - 1))}
              onNext={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              label={t("fb_page_info", { current: currentPage, total: totalPages, count: filteredFeedbacks.length, label: filteredFeedbacks.length === 1 ? t("fb_feedback_singular") : t("fb_feedback_plural") })}
            />
          </s-box>
        )}
      </s-section>

      {/* ── View details ── */}
      <Modal id="feedback-details-modal" open={!!selectedFeedback} onClose={() => setSelectedFeedback(null)} heading={t("fb_details_title")} size="large">
        {selectedFeedback && (
          <s-stack gap="base">
            <s-box padding="base" background="subdued" borderRadius="base">
              <s-query-container>
                <s-grid gridTemplateColumns="@container (inline-size > 560px) 1fr 1fr 1fr 1fr, 1fr 1fr" gap="base">
                  <s-stack gap="small-300">
                    <s-text color="subdued">{t("fb_email_label")}</s-text>
                    <s-text type="strong">{selectedFeedback.email || "N/A"}</s-text>
                  </s-stack>
                  <s-stack gap="small-300">
                    <s-text color="subdued">{t("fb_submitted_on")}</s-text>
                    <s-text>{`${formatDate(selectedFeedback.createdAt)} ${t("fb_at")} ${formatTime(selectedFeedback.createdAt)}`}</s-text>
                  </s-stack>
                  <s-stack gap="small-300">
                    <s-text color="subdued">{t("fb_status_label")}</s-text>
                    <s-badge tone={selectedStatus.tone}>{selectedStatus.label}</s-badge>
                  </s-stack>
                  <s-stack gap="small-300">
                    <s-text color="subdued">{t("fb_progress_label")}</s-text>
                    <s-text>{t("fb_answers_count", { count: selectedAnswers.length, total: totalQuestions })}</s-text>
                  </s-stack>
                </s-grid>
              </s-query-container>
            </s-box>

            {selectedFeedback.discountCode && (
              <s-banner tone="success" heading="Reward code given">
                {`This customer got the discount code ${selectedFeedback.discountCode} for finishing the survey.`}
              </s-banner>
            )}

            <s-heading>{t("fb_responses_title")}</s-heading>
            {selectedAnswers.length === 0 ? (
              <s-paragraph color="subdued">{t("fb_no_responses")}</s-paragraph>
            ) : (
              selectedAnswers.map((ans, idx) => {
                const mq = surveyData[0]?.questions.find((q) => q.text === ans.questionTitle);
                const isMulti = mq?.isMultiChoice && ans.answer?.includes(",");
                return (
                  <s-box key={idx} padding="base" borderRadius="base" border="base">
                    <s-stack gap="small-200">
                      <s-stack direction="inline" gap="small-200" alignItems="center">
                        <s-badge tone="info">{`Q${idx + 1}`}</s-badge>
                        <s-text type="strong">{ans.questionTitle}</s-text>
                      </s-stack>
                      {isMulti ? (
                        <s-stack gap="small-300">
                          <s-text color="subdued">{t("fb_selected_answers")}</s-text>
                          <s-unordered-list>
                            {ans.answer.split(",").map((item, i) => {
                              const trimmed = item.trim();
                              const isOther = trimmed.startsWith("other(");
                              return (
                                <s-list-item key={i}>
                                  {otherText(trimmed)}
                                  {isOther && <>{" "}<s-badge>{t("fb_custom_response")}</s-badge></>}
                                </s-list-item>
                              );
                            })}
                          </s-unordered-list>
                        </s-stack>
                      ) : (
                        <s-stack direction="inline" gap="small-200" alignItems="center">
                          <s-text>{ans.answer ? otherText(ans.answer) : t("fb_no_answer")}</s-text>
                          {ans.answer?.startsWith("other(") && <s-badge>{t("fb_custom_response")}</s-badge>}
                        </s-stack>
                      )}
                    </s-stack>
                  </s-box>
                );
              })
            )}
          </s-stack>
        )}
      </Modal>

      {/* ── Export ── */}
      <Modal
        id="export-modal"
        open={isExportModalOpen}
        onClose={closeExport}
        heading={t("fb_export_title")}
        primaryAction={{ content: t("fb_export_btn"), onAction: handleExport, disabled: !exportFormat || exportRows.length === 0 }}
        secondaryActions={[{ content: t("cancel"), onAction: closeExport }]}
      >
        <s-stack gap="base">
          <s-paragraph color="subdued">{`${t("fb_export_info", { shop })}. ${t("fb_export_only")}.`}</s-paragraph>
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 480px) 1fr 1fr, 1fr" gap="base">
              <DateField label="From" value={exportStart} onChange={setExportStart} />
              <DateField label="To" value={exportEnd} onChange={setExportEnd} />
            </s-grid>
          </s-query-container>
          <Select label={t("fb_export_format")} options={EXPORT_FORMAT_OPTIONS} value={exportFormat} onChange={setExportFormat} />
          {hasFilters && <s-paragraph color="subdued">Your current search and status filters also apply to the export.</s-paragraph>}
          <s-banner tone={exportRows.length === 0 ? "warning" : "info"}>
            {exportRows.length === 0
              ? "No responses in this date range. Pick other dates."
              : `${t("fb_export_records", { count: exportRows.length })} ${t("fb_export_in_format", { format: exportFormat.toUpperCase() })}.`}
          </s-banner>
        </s-stack>
      </Modal>

      {/* ── Delete ── */}
      <Modal
        id="delete-feedback-modal"
        open={!!deleteConfirmId}
        onClose={() => setDeleteConfirmId(null)}
        heading={t("fb_delete_title")}
        primaryAction={{ content: t("fb_delete_btn"), onAction: handleDeleteConfirm, destructive: true, loading: isLoading }}
        secondaryActions={[{ content: t("cancel"), onAction: () => setDeleteConfirmId(null) }]}
      >
        <s-stack gap="base">
          <s-paragraph>{t("fb_delete_confirm")}</s-paragraph>
          <s-banner tone="warning">{t("fb_delete_warning")}</s-banner>
        </s-stack>
      </Modal>
    </s-page>
  );
}
