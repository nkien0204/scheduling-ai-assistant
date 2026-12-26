// The parts of the WhatsApp gateway that don't depend on Baileys: config,
// sender identities, message filtering, queues, and calls to the backend.
// Kept separate so they can be tested without a real WhatsApp connection.
// Protocol: apps/api/src/connectors/whatsapp/gateway.ts.
import { readFileSync, existsSync } from "node:fs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- config (simple .env: KEY=VALUE) ---------- */
export function loadEnv(file = ".env") {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// GATEWAY_URL and GATEWAY_SECRET come from the app's Connections page
// (Add connection -> WhatsApp, or "New gateway secret").
export function readConfig(env = process.env) {
  const missing = ["GATEWAY_URL", "GATEWAY_SECRET"].filter((k) => !env[k]);
  if (missing.length) return { error: `Missing ${missing.join(" and ")} in .env` };
  if (!/^https?:\/\/.+\/api\/webhooks\/whatsapp\/[0-9a-f-]{36}$/i.test(env.GATEWAY_URL)) {
    return { error: "GATEWAY_URL should look like https://<api host>/api/webhooks/whatsapp/<connection id>" };
  }
  return {
    url: env.GATEWAY_URL,
    secret: env.GATEWAY_SECRET,
    authDir: env.AUTH_DIR || "./auth",
    allowGroups: env.ALLOW_GROUPS !== "0",
    logLevel: env.LOG_LEVEL || "warn",
  };
}

/* ---------- WhatsApp identities ---------- */
// "84912345678:12@s.whatsapp.net" -> "84912345678"; "1234567890:3@lid" -> "1234567890"
export const userOf = (jid) => String(jid || "").split("@")[0].split(":")[0];
export const isPn = (jid) => /@s\.whatsapp\.net$/.test(String(jid || ""));
export const isLid = (jid) => /@lid$/.test(String(jid || ""));
export const isGroup = (jid) => /@g\.us$/.test(String(jid || ""));
const skipChat = (jid) => jid === "status@broadcast" || /@(broadcast|newsletter)$/.test(jid);

// The sender: the phone number when known, else "lid:<digits>" (WhatsApp hides
// some numbers behind a linked id). Returns { from, alt }: from is the main
// identity, alt the other one when both are known.
export async function senderIds(key, resolvePn) {
  const cands = isGroup(key?.remoteJid)
    ? [key?.participant, key?.participantAlt, key?.participantPn]
    : [key?.remoteJid, key?.remoteJidAlt, key?.senderPn];
  let pn = cands.find(isPn) || null;
  const lid = cands.find(isLid) || null;
  if (!pn && lid && resolvePn) {
    try { const r = await resolvePn(lid); if (isPn(r)) pn = r; } catch (_) { /* unknown: keep the LID */ }
  }
  const P = pn ? userOf(pn) : null, L = lid ? "lid:" + userOf(lid) : null;
  return { from: P || L, alt: P && L ? L : null };
}

/* ---------- message content ---------- */
export function unwrap(message) {
  let m = message;
  for (let i = 0; i < 5 && m; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m || null;
}
export function textOf(c) {
  if (!c) return "";
  return String(
    c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || c.videoMessage?.caption ||
    c.documentMessage?.caption || c.buttonsResponseMessage?.selectedButtonId ||
    c.listResponseMessage?.singleSelectReply?.selectedRowId || c.templateButtonReplyMessage?.selectedId || ""
  );
}
export function contextOf(c) {
  for (const v of Object.values(c || {})) if (v && typeof v === "object" && v.contextInfo) return v.contextInfo;
  return null;
}
const MEDIA = ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage", "locationMessage", "contactMessage", "ptvMessage"];
export const hasMedia = (c) => MEDIA.some((k) => c?.[k]);

// In a group the bot handles only messages that tag it or reply to one of its
// messages, like Zalo's group bots (CLAUDE.md, Zalo quick reference).
export function mentionsMe(ctx, me) {
  if (!ctx || !me?.size) return false;
  if ((ctx.mentionedJid || []).some((j) => me.has(userOf(j)))) return true;
  return !!(ctx.stanzaId && ctx.participant && me.has(userOf(ctx.participant)));
}
export const stripMentions = (text, me) =>
  String(text).replace(/@(\d{5,})/g, (m, d) => (me.has(d) ? "" : m)).replace(/\s+/g, " ").trim();

/* ---------- queues ---------- */
// Messages in one chat are handled in order; different chats don't wait.
export function chatQueue(log = () => {}) {
  const tails = new Map();
  return (key, job) => {
    const next = (tails.get(key) || Promise.resolve()).then(job).catch((e) => log("message handling failed:", e?.message || e));
    tails.set(key, next);
    next.finally(() => { if (tails.get(key) === next) tails.delete(key); });
    return next;
  };
}
// Space out sends so the account never bursts messages.
export function paced(fn, gapMs) {
  let chain = Promise.resolve(), last = 0;
  return (...a) => {
    const p = chain.then(async () => {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      return fn(...a);
    });
    chain = p.catch(() => {});
    return p;
  };
}

/* ---------- calls to the backend ---------- */
export function makeRelay({ url, secret, fetchImpl = (...a) => fetch(...a), timeoutMs = 90_000, retryDelayMs = 3000 }) {
  async function post(body) {
    const r = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gateway-secret": secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error("backend answered HTTP " + r.status + (j.error ? " (" + j.error + ")" : ""));
      e.status = r.status;
      throw e;
    }
    return j;
  }
  return {
    // one message in, the reply texts out; retried once on network errors and 5xx
    async message(body) {
      let err;
      for (let i = 0; i < 2; i++) {
        try {
          const j = await post(body);
          return (Array.isArray(j.replies) ? j.replies : []).filter((x) => typeof x === "string" && x.trim());
        } catch (e) {
          err = e;
          if (e.status && e.status < 500) break;
          if (i === 0) await sleep(retryDelayMs);
        }
      }
      throw err;
    },
    hello: (botNumber) => post({ type: "hello", botNumber }),
  };
}
export function relayHint(e) {
  if (e?.status === 401) return "GATEWAY_SECRET doesn't match: the connection was deleted, or its secret was replaced in the app.";
  if (e?.status === 404) return "Wrong GATEWAY_URL: check the API address and connection id.";
  if (e?.status === 400) return "The backend rejected the message format: update the gateway and the backend together.";
  return "";
}

/* ---------- the messages.upsert event ---------- */
// deps: relay(body) -> replies[] · send(jid, text, quotedMsg|null) · markRead(key) · typing(jid, on)
//       me() -> Set of the bot's own ids · resolvePn(lidJid) -> pnJid|null · allowGroups · maxAgeSec · log
export function createHandler(deps) {
  const { relay, send, markRead = async () => {}, typing = async () => {}, me, resolvePn, allowGroups = true, maxAgeSec = 900, log = () => {} } = deps;
  const enqueue = chatQueue(log);

  async function processOne(m, jid, group, text) {
    const { from, alt } = await senderIds(m.key, resolvePn);
    if (!from) return;
    await markRead(m.key);
    await typing(jid, true);
    let replies;
    try {
      replies = await relay({
        type: "message",
        messageId: String(m.key.id).slice(0, 128),
        chatType: group ? "GROUP" : "PRIVATE",
        chatId: group ? jid : from,
        senderId: from,
        ...(alt ? { senderAltId: alt } : {}),
        text: text.slice(0, 8000),
      });
    } catch (e) {
      // Stay silent rather than tell a possibly-unlinked sender that a bot
      // exists; the reason is in the gateway's log.
      log("backend call failed:", e?.message || e, relayHint(e));
      replies = [];
    } finally {
      await typing(jid, false);
    }
    log("message", m.key.id, group ? "(group)" : "(private)", "->", replies.length, "replies");
    for (const r of replies) await send(jid, r, group ? m : null);
  }

  return function onMessages(messages, type) {
    if (type && type !== "notify") return [];
    const jobs = [];
    for (const m of messages || []) {
      const jid = m?.key?.remoteJid;
      if (!jid || m.key.fromMe || !m.key.id || skipChat(jid)) continue;
      const ts = Number(m.messageTimestamp ?? 0);
      if (ts && Date.now() / 1000 - ts > maxAgeSec) continue; // backlog delivered after a reconnect
      const content = unwrap(m.message);
      if (!content) continue;
      let text = textOf(content).trim();
      if (!text) continue; // media without a caption, reactions, edits, system messages
      const group = isGroup(jid);
      if (group) {
        if (!allowGroups) continue;
        const mine = me();
        if (!mentionsMe(contextOf(content), mine)) continue;
        text = stripMentions(text, mine);
        if (!text) continue;
      }
      jobs.push(enqueue(jid, () => processOne(m, jid, group, text)));
    }
    return jobs;
  };
}
