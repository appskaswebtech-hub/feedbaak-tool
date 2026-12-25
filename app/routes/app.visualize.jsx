// app/routes/app.visualize.jsx — Reports: charts of survey answers with a date filter

import React, { useState } from 'react';
import { json, useLoaderData, useNavigate } from '@remix-run/react';
import { PrismaClient } from '@prisma/client';
import SurveyLineChart from './component/SurveyLineChart';
import SurveyBarChart from './component/SurveyBarChart';
import SurveyPaiChart from './component/SurveyPaiChart';
import { authenticate } from '../shopify.server';
import { Modal, DateField } from '../components/polaris';

const prisma = new PrismaClient();

/**
 * Loader function with multi-tenancy support
 */
export const loader = async ({ request }) => {
    try {
        // Get shop from session for multi-tenancy
        const { session, admin } = await authenticate.admin(request);
        const shop = session.shop;

        // Fetch shop domain from GraphQL
        const response = await admin.graphql(
            `#graphql
            query {
                shop {
                    url
                }
            }`,
        );

        const data = await response.json();
        
        if (!data.data?.shop?.url) {
            throw new Error("Unable to fetch shop information");
        }

        const url = data.data.shop.url;
        const shopDomain = url.replace("https://", "");

        // Fetch feedbacks filtered by shop (multi-tenancy)
        const feedbacks = await prisma.apiProxyData.findMany({
            where: {
                shop: shop, // Filter by shop for multi-tenancy
            },
            orderBy: {
                createdAt: 'desc',
            },
        });

        // Fetch survey data filtered by shop (multi-tenancy)
        const surveyData = await prisma.survey.findMany({
            where: {
                shop: shop, // Filter by shop for multi-tenancy
            },
            include: {
                questions: true,
            },
        });

        return json({ 
            feedbacks, 
            surveyData,
            shop, // Pass shop to frontend
            shopDomain, // Pass shop domain for display
            success: true 
        });
    } catch (error) {
        console.error("Loader error:", error);
        return json({ 
            feedbacks: [], 
            surveyData: [],
            shop: null,
            shopDomain: null,
            success: false,
            error: error.message 
        }, { status: 500 });
    }
};

// "YYYY-MM-DD" in the merchant's local time
const toDateInput = (d) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const formatDate = (date) => date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const CHARTS = {
    bar: { icon: 'chart-vertical', label: 'Bar chart', component: SurveyBarChart },
    line: { icon: 'chart-line', label: 'Line chart', component: SurveyLineChart },
    pai: { icon: 'chart-donut', label: 'Pie chart', component: SurveyPaiChart },
};

const TestCharts = () => {
    const { feedbacks, surveyData, error } = useLoaderData();
    const navigate = useNavigate();
    const language = 'en';

    const [chartType, setChartType] = useState('bar');
    const [isModalOpen, setIsModalOpen] = useState(false);

    // Applied filter (null = all dates) and the draft values inside the modal
    const [appliedRange, setAppliedRange] = useState(null);
    const [draftStart, setDraftStart] = useState('');
    const [draftEnd, setDraftEnd] = useState(() => toDateInput(new Date()));
    const [rangeError, setRangeError] = useState('');

    const visibleFeedbacks = appliedRange
        ? feedbacks.filter((f) => {
            const at = new Date(f.createdAt);
            return at >= appliedRange.start && at <= appliedRange.end;
        })
        : feedbacks;

    const filteredData = formatSurveyData(visibleFeedbacks, surveyData);
    const ActiveChart = CHARTS[chartType].component;
    const totalResponses = filteredData[0]?.totalUsers ?? visibleFeedbacks.length;

    const openFilter = () => {
        setDraftStart(appliedRange ? toDateInput(appliedRange.start) : '');
        setDraftEnd(appliedRange ? toDateInput(appliedRange.end) : toDateInput(new Date()));
        setRangeError('');
        setIsModalOpen(true);
    };

    const applyFilter = () => {
        const start = draftStart ? new Date(`${draftStart}T00:00:00`) : new Date(0);
        const end = draftEnd ? new Date(`${draftEnd}T23:59:59.999`) : new Date();
        if (end < start) { setRangeError('The end date must be after the start date.'); return; }
        setAppliedRange({ start, end });
        setIsModalOpen(false);
    };

    const resetFilter = () => {
        setAppliedRange(null);
        setIsModalOpen(false);
    };

    if (error) {
        return (
            <s-page heading="Reports">
                <s-banner tone="critical" heading="Something went wrong">{`Failed to load analytics data: ${error}`}</s-banner>
            </s-page>
        );
    }

    if (feedbacks.length === 0 && surveyData.length === 0) {
        return (
            <s-page heading="Reports">
                <s-section>
                    <s-empty-state heading="No survey data yet">
                        <s-icon slot="graphic" type="chart-vertical" />
                        <s-text slot="subheading">Create a survey and collect responses to see charts here.</s-text>
                        <s-button slot="primary-action" variant="primary" onClick={() => navigate('/app/analytics')}>Go to surveys</s-button>
                    </s-empty-state>
                </s-section>
            </s-page>
        );
    }

    return (
        <s-page heading="Reports">
            <s-button slot="primary-action" variant="primary" icon="calendar" onClick={openFilter}>Date range</s-button>

            {appliedRange && (
                <s-banner tone="info" heading="Date filter is on">
                    {`Showing responses from ${formatDate(appliedRange.start)} to ${formatDate(appliedRange.end)}.`}
                    <s-button slot="secondary-actions" variant="secondary" onClick={resetFilter}>Show all dates</s-button>
                </s-banner>
            )}

            <s-section heading="Overview">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-badge tone="info">{`${totalResponses} responses`}</s-badge>
                    <s-badge>{`${surveyData.length} surveys`}</s-badge>
                    {appliedRange && <s-badge tone="warning">Filtered</s-badge>}
                </s-stack>
            </s-section>

            <s-section heading={CHARTS[chartType].label}>
                <s-stack gap="base">
                    <s-stack direction="inline" gap="small-200">
                        {Object.entries(CHARTS).map(([key, chart]) => (
                            <s-button
                                key={key}
                                icon={chart.icon}
                                variant={chartType === key ? 'primary' : 'secondary'}
                                onClick={() => setChartType(key)}
                            >
                                {chart.label}
                            </s-button>
                        ))}
                    </s-stack>
                    <s-divider />
                    {filteredData.length > 0 ? (
                        <ActiveChart surveyData={filteredData} language={language} />
                    ) : (
                        <s-stack gap="small-200" alignItems="start">
                            <s-paragraph color="subdued">No data available for the selected date range.</s-paragraph>
                            <s-button onClick={resetFilter}>Reset filter</s-button>
                        </s-stack>
                    )}
                </s-stack>
            </s-section>

            <Modal
                id="date-range-modal"
                open={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                heading="Select date range"
                primaryAction={{ content: 'Apply filter', onAction: applyFilter }}
                secondaryActions={[{ content: 'Clear and reset', onAction: resetFilter }]}
            >
                <s-stack gap="base">
                    <s-paragraph color="subdued">Charts only count responses submitted in this range. Leave "From" empty to start at the first response.</s-paragraph>
                    {rangeError && <s-banner tone="critical">{rangeError}</s-banner>}
                    <s-query-container>
                        <s-grid gridTemplateColumns="@container (inline-size > 480px) 1fr 1fr, 1fr" gap="base">
                            <DateField label="From" value={draftStart} onChange={(v) => { setDraftStart(v); setRangeError(''); }} />
                            <DateField label="To" value={draftEnd} onChange={(v) => { setDraftEnd(v); setRangeError(''); }} />
                        </s-grid>
                    </s-query-container>
                </s-stack>
            </Modal>
        </s-page>
    );
};

/**
 * Format survey data helper function
 */
const formatSurveyData = (feedbacks, surveyData) => {
    const totalUsers = feedbacks.length;

    const formattedData = surveyData.map(survey => {
        const questionsWithAnswers = survey.questions.map(question => {
            const answersCount = {};
            feedbacks.forEach(feedback => {
                const answers = JSON.parse(feedback.answers);
                const answer = answers.find(a => a.questionTitle === question.text)?.answer;
                if (answer) {
                    if (question.isMultiChoice) {
                        answer.split(',').forEach(a => {
                            answersCount[a] = (answersCount[a] || 0) + 1;
                        });
                    } else {
                        answersCount[answer] = (answersCount[answer] || 0) + 1;
                    }
                }
            });

            return {
                ...question,
                answersCount: Object.entries(answersCount).map(([answer, count]) => ({ answer, count }))
            };
        });

        return {
            ...survey,
            questions: questionsWithAnswers,
            totalUsers: feedbacks.length
        };
    });

    return formattedData;
};

export default TestCharts;