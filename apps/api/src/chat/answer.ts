import type { getServiceClient } from "../lib/supabase.js";
import { resolveProposal, type ChatMessageRow } from "./messages.js";
import { proposalSchema } from "./proposal.js";

// Answers to a confirmation question in the user's private Zalo or WhatsApp
// chat (F8). Matched by code, not the model: a misread "yes" would change the
// schedule. The whole message must be the answer.
const ANSWER = /^(?:(có|co|ok|okay|đồng ý|dong y|xác nhận|yes|confirm)|(không|khong|ko|no))(?:\s+#?(\d{1,15}))?[\s.!]*$/iu;

// A bare "ok" long after the question is more likely small talk.
const BARE_ANSWER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function withAnswerHint(question: string, code: number): string {
  return `${question}\nTrả lời “có ${code}” để đồng ý, hoặc “không ${code}” để giữ nguyên.`;
}

// The reply to send, or null when the message isn't an answer.
export async function answerProposal(params: {
  db: ReturnType<typeof getServiceClient>;
  userId: string;
  connectionId: string;
  text: string;
  now: Date;
  timeZone: string;
}): Promise<string | null> {
  const { db, userId, connectionId, now, timeZone } = params;
  const match = ANSWER.exec(params.text.normalize("NFC").trim());
  if (!match) return null;
  const status = match[1] ? "confirmed" : "dismissed";
  const code = match[3] ? Number(match[3]) : null;

  const { data, error } = await db
    .from("chat_messages")
    .select("*")
    .eq("user_id", userId)
    .eq("proposal_status", "pending")
    .order("seq");
  if (error) throw error;
  // Only questions raised through this connection; one asked in the web chat
  // was never shown here.
  const open = ((data ?? []) as ChatMessageRow[]).filter((row) => {
    const proposal = proposalSchema.safeParse(row.proposal);
    return proposal.success && proposal.data.connectionId === connectionId;
  });

  const candidates =
    code !== null
      ? open.filter((row) => Number(row.seq) === code)
      : open.filter((row) => now.getTime() - Date.parse(row.created_at) <= BARE_ANSWER_MAX_AGE_MS);

  if (candidates.length === 0) {
    return code !== null ? `Yêu cầu ${code} không còn chờ xác nhận.` : null;
  }
  if (candidates.length > 1) {
    return ["Có nhiều yêu cầu đang chờ, bạn chọn giúp mình nhé:", ...candidates.map((row) => withAnswerHint(row.text, row.seq))].join(
      "\n\n",
    );
  }
  const result = await resolveProposal(db, userId, candidates[0]!.id, status, timeZone);
  return result ? result.reply.text : "Yêu cầu này không còn chờ xác nhận.";
}
