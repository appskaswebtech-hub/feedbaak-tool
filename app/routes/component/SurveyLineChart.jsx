import React, { useState } from "react";
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend,
    ResponsiveContainer,
    LineChart,
    Line
} from "recharts";
import { Pager } from "../../components/polaris";

const SurveyBarChart = ({ surveyData, language }) => {
    const [currentPage, setCurrentPage] = useState(1);
    const questionsPerPage = 1;

    const indexOfLastQuestion = currentPage * questionsPerPage;
    const indexOfFirstQuestion = indexOfLastQuestion - questionsPerPage;

    const handlePagination = (page) => {
        setCurrentPage(page);
    };

    // Filter the survey data based on the selected language (English or French)
    // const filteredSurveyData = surveyData.filter((survey) => {
    //     if (language === "en") {
    //         return !survey.isFrenchVersion && !survey.isItalianVersion;
    //     }

    //     if (language === "fr") {
    //         return survey.isFrenchVersion === true;
    //     }

    //     if (language === "it") {
    //         return survey.isItalianVersion === true;
    //     }

    //     return false;
    // });

    return (
        <div>
            {surveyData.map((survey, surveyIndex) => {
                // Filter out questions with only "Other" answers
                const validQuestions = survey.questions.filter((question) => {
                    // Filter out answers that start with "Other"
                    const filteredAnswers = question.answersCount.filter((ans) => {
                        const value = ans.answer.toLowerCase();

                        return (
                            !value.startsWith("other") &&
                            !value.startsWith("autre") &&
                            !value.startsWith("altro") &&
                            !value.startsWith("otro")
                        );
                    });
                    return filteredAnswers.length > 0; // Keep only questions with valid answers
                });

                // Slice valid questions for pagination
                const currentQuestions = validQuestions.slice(indexOfFirstQuestion, indexOfLastQuestion);

                return (
                    <div key={surveyIndex}>
                        {/* <Text variant="headingLg" as="h5">
                            {language === "fr" ? "French Survey" : "English Survey"}
                        </Text> */}
                        {currentQuestions.map((question, index) => {
                            // Total users who took the survey
                            const totalUsers = survey.totalUsers;
                            let chartData;

                            // Filter out answers that start with "Other"
                            const filteredAnswers = question.answersCount.filter(
                                (ans) => !ans.answer.toLowerCase().startsWith("other")
                            );

                            // Check if there are any valid answers left after filtering "Other"
                            if (filteredAnswers.length === 0) {
                                return null; // This should never happen due to earlier filtering
                            }

                            if (question.isConditional) {
                                const yesLabels = ["yes", "oui", "si", "sí"];
                                const noLabels = ["no", "non"];

                                const yesAnswer = question.answersCount.find((ans) =>
                                    yesLabels.includes(ans.answer.toLowerCase())
                                );

                                const noAnswer = question.answersCount.find((ans) =>
                                    noLabels.includes(ans.answer.toLowerCase())
                                );

                                const yesCount = yesAnswer ? yesAnswer.count : 0;
                                const noCount = noAnswer ? noAnswer.count : 0;

                                chartData = [
                                    {
                                        answer:
                                            language === "fr"
                                                ? "Oui"
                                                : language === "it"
                                                    ? "Sì"
                                                    : language === "es"
                                                        ? "Sí"
                                                        : "Yes",
                                        count: yesCount,
                                    },
                                    {
                                        answer:
                                            language === "fr"
                                                ? "Non"
                                                : language === "it"
                                                    ? "No"
                                                    : language === "es"
                                                        ? "No"
                                                        : "No",
                                        count: noCount,
                                    },
                                ];
                            } else {
                                chartData = filteredAnswers;
                            }

                            return (
                                <s-stack gap="base" key={question.id}>
                                    <s-heading>{`Q${currentPage}: ${question.text}`}</s-heading>
                                    <ResponsiveContainer width="100%" height={400}>
                                        <LineChart
                                            data={chartData}
                                            margin={{ top: 20, right: 30, left: 20, bottom: 5 }}
                                        >
                                            <CartesianGrid strokeDasharray="3 3" />
                                            <XAxis dataKey="answer" />
                                            <YAxis />
                                            <Tooltip />
                                            <Legend />
                                            <Line type="monotone" dataKey="count" stroke="#82ca9d" />
                                        </LineChart>
                                    </ResponsiveContainer>
                                </s-stack>
                            );
                        })}

                        {/* If there isn't any Survey Data */}
                        {currentQuestions.length === 0 ? (
                            <s-paragraph color="subdued">{`${survey.title}: no answers to chart yet.`}</s-paragraph>

                        )
                            :
                            (
                                <Pager
                                    page={currentPage}
                                    totalPages={Math.ceil(validQuestions.length / questionsPerPage)}
                                    onPrevious={() => handlePagination(currentPage - 1)}
                                    onNext={() => handlePagination(currentPage + 1)}
                                />
                            )}
                    </div>
                );
            })}
        </div>
    );

};

export default SurveyBarChart;
