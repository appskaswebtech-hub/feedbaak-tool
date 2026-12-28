import { json } from "@remix-run/node";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

// POST { surveyId } — deletes one of the signed-in shop's surveys (with its questions and answers).
// Only the shop that owns the survey can delete it; responses (ApiProxyData) are kept.
export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);

  let surveyId;
  try {
    ({ surveyId } = await request.json());
  } catch (_) {
    return json({ error: "Invalid request." }, { status: 400 });
  }
  const id = Number(surveyId);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Survey ID is required." }, { status: 400 });
  }

  try {
    const survey = await prisma.survey.findFirst({ where: { id, shop: session.shop }, select: { id: true } });
    if (!survey) return json({ error: "Survey not found." }, { status: 404 });

    await prisma.$transaction([
      prisma.answer.deleteMany({ where: { question: { surveyId: id } } }),
      prisma.question.deleteMany({ where: { surveyId: id } }),
      prisma.survey.delete({ where: { id } }),
    ]);

    return json({ ok: true });
  } catch (error) {
    console.error("Error deleting survey:", error?.message || error);
    return json({ error: "Error deleting survey." }, { status: 500 });
  }
};
