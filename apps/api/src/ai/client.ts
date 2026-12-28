import { GoogleGenAI } from "@google/genai";

export function getGeminiModel(): { client: GoogleGenAI; model: string } {
  const model = process.env.GEMINI_MODEL;
  if (!model) throw new Error("Missing required env var: GEMINI_MODEL");
  return { client: new GoogleGenAI({}), model };
}
