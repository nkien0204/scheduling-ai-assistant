import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CHAT_MESSAGE_MAX_LENGTH,
  chatHistoryResponseSchema,
  chatUpdateResponseSchema,
  type ChatMessage,
  type ChatUpdateResponse,
} from "@scheduling/shared";
import { getJson, postJson } from "../lib/api";
import { announceScheduleChange } from "../lib/scheduleEvents";

const EXAMPLES = ["What do I have tomorrow?", "Tuần này mình có lịch gì?"];

function mergeMessages(current: ChatMessage[], updates: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const message of updates) byId.set(message.id, message);
  return [...byId.values()];
}

// F5: reachable from every signed-in page (rendered by ProtectedRoute).
export function ChatBox() {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  // The message being answered, shown before the backend has stored it.
  const [sending, setSending] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);

  const busy = sending !== null || resolvingId !== null;

  async function loadHistory() {
    setHistory("loading");
    try {
      const response = await getJson("/api/chat/messages", chatHistoryResponseSchema);
      setMessages(response.messages);
      setHistory("ready");
    } catch {
      setHistory("error");
    }
  }

  function openChat() {
    setOpen(true);
    // Every time: Zalo or WhatsApp may have added or answered a question.
    void loadHistory();
  }

  function closeChat() {
    setOpen(false);
    // The launcher only exists again after this render.
    setTimeout(() => launcherRef.current?.focus());
  }

  useEffect(() => {
    if (open && history === "ready") inputRef.current?.focus();
  }, [open, history]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, history, messages, sending, error]);

  function applyUpdate(response: ChatUpdateResponse) {
    setMessages((current) => mergeMessages(current, response.messages));
    if (response.scheduleChanged) announceScheduleChange();
  }

  async function send(text: string) {
    if (!text || busy) return;
    setError(null);
    setDraft("");
    setSending(text);
    try {
      applyUpdate(await postJson("/api/chat/messages", { text }, chatUpdateResponseSchema));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send your message.");
      setDraft(text);
    } finally {
      setSending(null);
      inputRef.current?.focus();
    }
  }

  async function resolve(id: string, choice: "confirm" | "dismiss") {
    if (busy) return;
    setError(null);
    setResolvingId(id);
    try {
      applyUpdate(await postJson(`/api/chat/messages/${id}/${choice}`, undefined, chatUpdateResponseSchema));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't update your schedule.");
      // It may have been answered in Zalo or WhatsApp meanwhile.
      void loadHistory();
    } finally {
      setResolvingId(null);
      inputRef.current?.focus();
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send(draft.trim());
  }

  if (!open) {
    return (
      <button ref={launcherRef} type="button" className="chat-launcher" onClick={openChat}>
        Ask assistant
      </button>
    );
  }

  return (
    <section
      className="chat"
      role="dialog"
      aria-label="Schedule assistant"
      onKeyDown={(event) => event.key === "Escape" && closeChat()}
    >
      <header className="chat__head">
        <h2>Schedule assistant</h2>
        <button type="button" className="chat__quiet" onClick={closeChat}>
          Close
        </button>
      </header>

      <div className="chat__list" ref={listRef} role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
        {history === "loading" && <p className="hint">Loading your conversation…</p>}
        {history === "error" && (
          <div>
            <p className="error-text">Couldn't load your conversation.</p>
            <button type="button" className="chat__quiet" onClick={() => void loadHistory()}>
              Try again
            </button>
          </div>
        )}
        {history === "ready" && messages.length === 0 && !sending && (
          <div className="chat__empty">
            <p>Ask about your schedule, or add, move or cancel something.</p>
            {EXAMPLES.map((example) => (
              <button key={example} type="button" className="chat__quiet" onClick={() => void send(example)}>
                {example}
              </button>
            ))}
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`chat__msg chat__msg--${message.role}`}>
            <p>{message.text}</p>
            {message.proposalStatus === "pending" && (
              <div className="chat__actions">
                <button type="button" disabled={busy} onClick={() => void resolve(message.id, "confirm")}>
                  Confirm
                </button>
                <button
                  type="button"
                  className="chat__quiet"
                  disabled={busy}
                  onClick={() => void resolve(message.id, "dismiss")}
                >
                  Don't change
                </button>
              </div>
            )}
          </div>
        ))}

        {sending && (
          <>
            <div className="chat__msg chat__msg--user">
              <p>{sending}</p>
            </div>
            <p className="hint">Checking your schedule…</p>
          </>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
      </div>

      <form className="chat__form" onSubmit={onSubmit}>
        <input
          ref={inputRef}
          aria-label="Message"
          placeholder="Ask or change something"
          value={draft}
          maxLength={CHAT_MESSAGE_MAX_LENGTH}
          onChange={(event) => setDraft(event.target.value)}
          disabled={history !== "ready"}
          autoComplete="off"
        />
        <button type="submit" disabled={busy || history !== "ready" || !draft.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
