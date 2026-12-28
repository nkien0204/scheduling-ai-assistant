import type { ChatMessage, ChatProposalStatus } from "@scheduling/shared";
import type { getServiceClient } from "../lib/supabase.js";
import { applyProposal, proposalSchema, type Proposal } from "./proposal.js";
import { replies } from "./replies.js";

type Db = ReturnType<typeof getServiceClient>;

export type ChatMessageRow = {
  id: string;
  // Order in the conversation. Also the short number that identifies a
  // question when the user answers it from Zalo or WhatsApp.
  seq: number;
  role: ChatMessage["role"];
  text: string;
  proposal: unknown;
  proposal_status: ChatProposalStatus | null;
  created_at: string;
};

export async function insertMessage(
  db: Db,
  userId: string,
  message: { role: ChatMessage["role"]; text: string; proposal?: Proposal },
): Promise<ChatMessageRow> {
  const { data, error } = await db
    .from("chat_messages")
    .insert({
      user_id: userId,
      role: message.role,
      text: message.text,
      proposal: message.proposal ?? null,
      proposal_status: message.proposal ? "pending" : null,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as ChatMessageRow;
}

// Confirms or dismisses a proposal, from the web app or a chat app. Null means
// it's not open: already answered (in either place), or not this user's.
export async function resolveProposal(
  db: Db,
  userId: string,
  messageId: string,
  status: "confirmed" | "dismissed",
  timeZone: string,
): Promise<{ question: ChatMessageRow; reply: ChatMessageRow; changed: boolean } | null> {
  // Claims the proposal in one step, so two answers can't both apply it.
  const { data, error } = await db
    .from("chat_messages")
    .update({ proposal_status: status })
    .eq("id", messageId)
    .eq("user_id", userId)
    .eq("proposal_status", "pending")
    .select("*")
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const question = data as ChatMessageRow;
  const proposal = proposalSchema.parse(question.proposal);
  let outcome: { text: string; changed: boolean };
  if (status === "dismissed") {
    outcome = { text: replies[proposal.language].dismissed, changed: false };
  } else {
    try {
      outcome = await applyProposal(db, userId, proposal, timeZone);
    } catch (err) {
      // Nothing was changed: reopen it so the user can try again.
      await db.from("chat_messages").update({ proposal_status: "pending" }).eq("id", messageId).eq("user_id", userId);
      throw err;
    }
  }
  const reply = await insertMessage(db, userId, { role: "assistant", text: outcome.text });
  return { question, reply, changed: outcome.changed };
}
