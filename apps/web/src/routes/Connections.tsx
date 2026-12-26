import { useEffect, useState } from "react";
import { z } from "zod";
import {
  connectionsListResponseSchema,
  createConnectionResponseSchema,
  gatewaySecretResponseSchema,
  groupLinkCodeResponseSchema,
  updateConnectionResponseSchema,
  type Connection,
  type ConnectionPlatform,
  type LinkCode,
  type WhatsappGatewayConfig,
} from "@scheduling/shared";
import { deleteJson, getJson, patchJson, postJson } from "../lib/api";

const okResponseSchema = z.object({ ok: z.literal(true) });

const STATUS_LABEL: Record<Connection["status"], string> = {
  pending_link: "Waiting for link",
  connected: "Connected",
  error: "Error",
};

function statusColor(status: Connection["status"]): string {
  if (status === "connected") return "var(--c0)";
  if (status === "error") return "var(--now)";
  return "var(--today)";
}

function StatusBadge({ connection }: { connection: Connection }) {
  return (
    <span
      className="mono"
      style={{
        color: statusColor(connection.status),
        border: `1px solid ${statusColor(connection.status)}`,
        borderRadius: 999,
        padding: "2px 10px",
        fontSize: "0.8rem",
      }}
    >
      {STATUS_LABEL[connection.status]}
    </span>
  );
}

function LinkCodePanel({ title, instructions, code }: { title: string; instructions: string; code: LinkCode }) {
  return (
    <div className="panel" style={{ borderColor: "var(--c0)" }}>
      <p style={{ marginTop: 0, fontWeight: 600 }}>{title}</p>
      <p>{instructions}</p>
      <p className="mono" style={{ fontSize: "1.4rem", letterSpacing: "0.1em" }}>
        {code.code}
      </p>
      <p className="error-text" style={{ color: "var(--muted)" }}>
        Expires at {new Date(code.expiresAt).toLocaleTimeString()}
      </p>
    </div>
  );
}

// F9: the two values for the WhatsApp gateway's config file. The backend shows
// the secret only here (on create or rotate), never again.
function GatewayConfigPanel({ config }: { config: WhatsappGatewayConfig }) {
  const [copied, setCopied] = useState(false);
  const envText = `GATEWAY_URL=${config.webhookUrl}\nGATEWAY_SECRET=${config.secret}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(envText);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="panel" style={{ borderColor: "var(--c0)" }} aria-label="WhatsApp gateway settings">
      <p style={{ marginTop: 0, fontWeight: 600 }}>WhatsApp gateway settings</p>
      <p>
        Put these two lines in the gateway's <span className="mono">.env</span> file (see{" "}
        <span className="mono">gateway/whatsapp/README.md</span>), start it, and scan the QR code with the WhatsApp app
        on the spare phone. The secret is shown only now.
      </p>
      <pre className="mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "0 0 10px" }}>
        {envText}
      </pre>
      <button type="button" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function Connections() {
  const [connections, setConnections] = useState<Connection[] | "loading" | "error">("loading");
  const [platform, setPlatform] = useState<ConnectionPlatform>("zalo");
  const [botToken, setBotToken] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [newLinkCode, setNewLinkCode] = useState<{
    connectionId: string;
    platform: ConnectionPlatform;
    code: LinkCode;
  } | null>(null);
  const [gatewayByConnection, setGatewayByConnection] = useState<Record<string, WhatsappGatewayConfig>>({});
  const [groupCodeByConnection, setGroupCodeByConnection] = useState<Record<string, LinkCode>>({});
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotateToken, setRotateToken] = useState("");
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [keepScheduleItems, setKeepScheduleItems] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);

  function load() {
    getJson("/api/connections", connectionsListResponseSchema)
      .then((r) => setConnections(r.connections))
      .catch(() => setConnections("error"));
  }

  useEffect(load, []);

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);
    try {
      const result = await postJson(
        "/api/connections",
        platform === "whatsapp" ? { platform } : { platform, botToken },
        createConnectionResponseSchema,
      );
      setConnections((prev) => (prev === "loading" || prev === "error" ? [result.connection] : [...prev, result.connection]));
      setNewLinkCode({ connectionId: result.connection.id, platform: result.connection.platform, code: result.linkCode });
      const gateway = result.gateway;
      if (gateway) setGatewayByConnection((prev) => ({ ...prev, [result.connection.id]: gateway }));
      setBotToken("");
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function handleRequestGroupCode(connectionId: string) {
    setActionError(null);
    try {
      const code = await postJson(
        `/api/connections/${connectionId}/groups/link-code`,
        undefined,
        groupLinkCodeResponseSchema,
      );
      setGroupCodeByConnection((prev) => ({ ...prev, [connectionId]: code }));
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function handleUnlinkGroup(connectionId: string, groupId: string) {
    setActionError(null);
    try {
      const result = await deleteJson(
        `/api/connections/${connectionId}/groups/${groupId}`,
        undefined,
        updateConnectionResponseSchema,
      );
      replaceConnection(result.connection);
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  function replaceConnection(updated: Connection) {
    setConnections((prev) => (prev === "loading" || prev === "error" ? prev : prev.map((c) => (c.id === updated.id ? updated : c))));
  }

  async function handleRotateToken(connectionId: string) {
    setRotateError(null);
    try {
      const result = await patchJson(
        `/api/connections/${connectionId}`,
        { botToken: rotateToken },
        updateConnectionResponseSchema,
      );
      // A 2xx here means the token was at least valid; replaceConnection also
      // picks up status: "error" if the webhook re-registration failed.
      replaceConnection(result.connection);
      setRotatingId(null);
      setRotateToken("");
    } catch (e) {
      // 4xx (bad token) leaves the existing connection untouched server-side;
      // show the error next to the token field, not as a page banner.
      setRotateError((e as Error).message);
    }
  }

  async function handleRotateGatewaySecret(connectionId: string) {
    setActionError(null);
    try {
      const result = await postJson(
        `/api/connections/${connectionId}/gateway-secret`,
        undefined,
        gatewaySecretResponseSchema,
      );
      setGatewayByConnection((prev) => ({ ...prev, [connectionId]: result.gateway }));
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function handleDelete(connectionId: string) {
    setActionError(null);
    try {
      await deleteJson(`/api/connections/${connectionId}`, { keepScheduleItems }, okResponseSchema);
      setConnections((prev) => (prev === "loading" || prev === "error" ? prev : prev.filter((c) => c.id !== connectionId)));
      setDeletingId(null);
      if (newLinkCode?.connectionId === connectionId) setNewLinkCode(null);
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  return (
    <div className="page">
      <div className="panel-hero">
        <h1>Connections</h1>
        <p>Link a Zalo bot or a WhatsApp number to collect schedule messages from chats.</p>
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Add connection</h2>
        <form onSubmit={handleCreate}>
          <label htmlFor="platform">Platform</label>
          <select
            id="platform"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as ConnectionPlatform)}
            style={{
              width: "100%",
              padding: "8px 10px",
              marginBottom: 14,
              border: "1px solid var(--line)",
              borderRadius: 6,
              background: "var(--surface)",
              color: "var(--fg)",
              font: "inherit",
            }}
          >
            <option value="zalo">Zalo</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          {platform === "zalo" ? (
            <>
              <label htmlFor="bot-token">Bot token</label>
              <input
                id="bot-token"
                type="password"
                required
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder="From Zalo's BotFather-equivalent"
              />
            </>
          ) : (
            <p style={{ color: "var(--muted)" }}>
              WhatsApp works through a small gateway program you run with a spare WhatsApp number (not your main
              one): it logs that number in like WhatsApp Web and forwards messages here. WhatsApp doesn't officially
              allow this for personal accounts, so the number can be banned.
            </p>
          )}
          {createError && <p className="error-text">{createError}</p>}
          <button type="submit" disabled={creating}>
            {creating ? (platform === "zalo" ? "Checking with Zalo…" : "Creating…") : "Add connection"}
          </button>
        </form>
      </div>

      {newLinkCode && newLinkCode.platform === "whatsapp" && gatewayByConnection[newLinkCode.connectionId] && (
        <GatewayConfigPanel config={gatewayByConnection[newLinkCode.connectionId]!} />
      )}

      {newLinkCode && (
        <LinkCodePanel
          title={newLinkCode.platform === "whatsapp" ? "Link your WhatsApp account" : "Link your Zalo account"}
          instructions={
            newLinkCode.platform === "whatsapp"
              ? "Once the gateway is running, send this code from your own WhatsApp to the bot's number in a private chat."
              : "Send this code to the bot in a private chat to link your account."
          }
          code={newLinkCode.code}
        />
      )}

      {actionError && <p className="error-text">{actionError}</p>}

      {connections === "loading" && <p>Loading connections…</p>}
      {connections === "error" && <p className="error-text">Couldn't load connections.</p>}

      {Array.isArray(connections) &&
        (connections.length === 0 ? (
          <p>No connections yet.</p>
        ) : (
          connections.map((connection) => (
            <div className="panel" key={connection.id}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0 }}>
                  {connection.platform === "zalo" ? "Zalo" : "WhatsApp"}
                  {connection.botDisplayName && (
                    <span style={{ color: "var(--muted)", fontWeight: 400 }}> — {connection.botDisplayName}</span>
                  )}
                  {connection.platform === "whatsapp" && !connection.botDisplayName && (
                    <span style={{ color: "var(--muted)", fontWeight: 400 }}> — gateway not connected yet</span>
                  )}
                </h3>
                <StatusBadge connection={connection} />
              </div>
              {connection.status === "error" && connection.errorReason && (
                <p className="error-text">{connection.errorReason}</p>
              )}
              <p className="mono" style={{ color: "var(--muted)" }}>
                {connection.linkedChatId ? "Private chat linked" : "Waiting for private chat link"}
              </p>

              <h4>Groups ({connection.groups.length}/3)</h4>
              {connection.groups.length === 0 ? (
                <p style={{ color: "var(--muted)" }}>No groups linked.</p>
              ) : (
                <ul>
                  {connection.groups.map((group) => (
                    <li key={group.id}>
                      {group.name ?? group.chatId}{" "}
                      <button onClick={() => handleUnlinkGroup(connection.id, group.id)}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
              {connection.groups.length < 3 && connection.status === "connected" && (
                <>
                  <button onClick={() => handleRequestGroupCode(connection.id)}>Get group link code</button>
                  {(() => {
                    const code = groupCodeByConnection[connection.id];
                    return (
                      code && (
                        <LinkCodePanel
                          title="Link a group"
                          instructions="Tag the bot with this code in the group chat."
                          code={code}
                        />
                      )
                    );
                  })()}
                </>
              )}

              {connection.platform === "whatsapp" ? (
                <div style={{ marginTop: 14 }}>
                  {gatewayByConnection[connection.id] && newLinkCode?.connectionId !== connection.id && (
                    <GatewayConfigPanel config={gatewayByConnection[connection.id]!} />
                  )}
                  <button onClick={() => handleRotateGatewaySecret(connection.id)}>New gateway secret</button>
                </div>
              ) : (
                <div style={{ marginTop: 14 }}>
                  {rotatingId === connection.id ? (
                    <>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          type="password"
                          placeholder="New bot token"
                          value={rotateToken}
                          onChange={(e) => setRotateToken(e.target.value)}
                          style={{ marginBottom: 0 }}
                        />
                        <button onClick={() => handleRotateToken(connection.id)}>Save</button>
                        <button
                          onClick={() => {
                            setRotatingId(null);
                            setRotateToken("");
                            setRotateError(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                      {rotateError && <p className="error-text">{rotateError}</p>}
                    </>
                  ) : (
                    <button onClick={() => setRotatingId(connection.id)}>Replace token</button>
                  )}
                </div>
              )}

              {deletingId === connection.id ? (
                <div style={{ marginTop: 14 }}>
                  <label>
                    <input
                      type="checkbox"
                      checked={keepScheduleItems}
                      onChange={(e) => setKeepScheduleItems(e.target.checked)}
                      style={{ width: "auto", marginRight: 8, marginBottom: 0 }}
                    />
                    Keep schedule items from this connection
                  </label>
                  <button onClick={() => handleDelete(connection.id)}>Confirm delete</button>
                  <button onClick={() => setDeletingId(null)}>Cancel</button>
                </div>
              ) : (
                <button style={{ marginTop: 14, background: "var(--now)" }} onClick={() => setDeletingId(connection.id)}>
                  Delete connection
                </button>
              )}
            </div>
          ))
        ))}
    </div>
  );
}
