// Zalo Bot API client. Connector-specific code stays here (CLAUDE.md rule 3);
// the rest of the app never sees a bot token or a Zalo-shaped payload.
//
// The token lives in the request path, so callers must never log the URLs
// this module builds (CLAUDE.md: "never log request URLs").

const BASE_URL = "https://bot-api.zaloplatforms.com";

export class ZaloApiError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: number | undefined,
    message: string,
  ) {
    super(`Zalo ${method} failed: ${message}`);
  }
}

type ZaloEnvelope<T> = { ok: boolean; result?: T; error_code?: number; description?: string };

export type ZaloMe = {
  id: string;
  display_name: string;
  username?: string;
};

async function call<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${BASE_URL}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });

  let payload: ZaloEnvelope<T>;
  try {
    payload = (await res.json()) as ZaloEnvelope<T>;
  } catch {
    throw new ZaloApiError(method, res.status, `non-JSON response (HTTP ${res.status})`);
  }

  if (!res.ok || !payload.ok) {
    throw new ZaloApiError(method, payload.error_code ?? res.status, payload.description ?? "unknown error");
  }
  return payload.result as T;
}

export class ZaloClient {
  constructor(private readonly token: string) {}

  // Verifies the token is valid and gets the bot's own identity.
  getMe(): Promise<ZaloMe> {
    return call<ZaloMe>(this.token, "getMe");
  }

  setWebhook(url: string, secretToken: string): Promise<true> {
    return call<true>(this.token, "setWebhook", { url, secret_token: secretToken });
  }

  deleteWebhook(): Promise<true> {
    return call<true>(this.token, "deleteWebhook");
  }

  sendMessage(chatId: string, text: string): Promise<unknown> {
    if (text.length > 2000) {
      throw new RangeError("Zalo sendMessage text must be 2000 characters or fewer");
    }
    return call(this.token, "sendMessage", { chat_id: chatId, text });
  }

  sendChatAction(chatId: string, action: string): Promise<unknown> {
    return call(this.token, "sendChatAction", { chat_id: chatId, action });
  }
}
