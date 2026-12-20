// Stand-in for the Gemini client, shaped only as far as extractScheduleActions
// reaches into it (client.models.generateContent). Lets orchestration tests
// (apply-extraction.test.ts) exercise the real extractScheduleActions/normalizeAction
// code against a scripted model response, without a live API call. This is NOT a
// test of the model's actual NLU — that needs the real API and belongs to a
// separate eval, not CI (see team discussion on extraction-fixtures.ts).
import type { GoogleGenAI } from "@google/genai";
import type { RawAction } from "../../ai/extraction-schema.js";

const TOOL_NAME = "record_schedule_actions";

export function stubGemini(actions: RawAction[]): GoogleGenAI {
  const generateContent = async () => ({ functionCalls: [{ name: TOOL_NAME, args: { actions } }] });
  return { models: { generateContent } } as unknown as GoogleGenAI;
}

export function stubGeminiBlocked(): GoogleGenAI {
  const generateContent = async () => ({
    functionCalls: undefined,
    promptFeedback: { blockReason: "SAFETY" },
    candidates: [],
  });
  return { models: { generateContent } } as unknown as GoogleGenAI;
}

// Gemini called the tool, but with args that don't match extractionResultSchema —
// the "weaker structured-output guarantee" apps/api/src/ai/extract.ts's
// ExtractionInvalidOutputError comment warns about (no grammar-constrained
// decoding, unlike Anthropic's strict: true). Args here are missing the
// required "action" field entirely.
export function stubGeminiInvalidOutput(): GoogleGenAI {
  const generateContent = async () => ({
    functionCalls: [{ name: TOOL_NAME, args: { actions: [{ title: "missing the action field" }] } }],
  });
  return { models: { generateContent } } as unknown as GoogleGenAI;
}
