// WhatsApp gateway (F9). Keeps a spare WhatsApp number logged in as a linked
// device — the way WhatsApp Web works — forwards each message to the backend
// and sends the backend's replies back to the chat.
//
// This uses Baileys, an unofficial library: WhatsApp's terms don't allow
// automating a personal account, and the number can be banned. Use a spare
// number only, never your main one. See README.md.
import * as B from "baileys";
import pino from "pino";
import QRCode from "qrcode";
import { existsSync, renameSync, rmSync } from "node:fs";
import { loadEnv, readConfig, makeRelay, relayHint, createHandler, paced, userOf } from "./lib.mjs";

if (Number(process.versions.node.split(".")[0]) < 20) {
  console.error("Node.js 20 or newer is required (this is " + process.versions.node + ").");
  process.exit(1);
}
loadEnv();
const config = readConfig();
if (config.error) {
  console.error(config.error + ".\nCopy GATEWAY_URL and GATEWAY_SECRET from the app: Connections -> Add connection -> WhatsApp (or \"New gateway secret\").");
  process.exit(1);
}

const makeWASocket = B.makeWASocket ?? B.default;
const logger = pino({ level: config.logLevel });
const say = (...a) => console.log("[" + new Date().toLocaleTimeString() + "]", ...a);
const relay = makeRelay({ url: config.url, secret: config.secret });

// Messages the bot sent, so Baileys can re-send one if a recipient's phone asks (getMessage).
const sentCache = new Map();
function remember(msg) {
  if (!msg?.key?.id || !msg.message) return;
  sentCache.set(msg.key.id, msg.message);
  if (sentCache.size > 500) sentCache.delete(sentCache.keys().next().value);
}

let sock = null, me = new Set(), botNumber = null, retry = 0, beatTimer = null;

// Tells the backend which number the bot runs on; repeated so the app can see it's alive.
async function beat() {
  if (!botNumber) return;
  try { await relay.hello(botNumber); }
  catch (e) { say("Could not reach the backend:", e.message, relayHint(e)); }
}

const sendPaced = paced(async (jid, text, quoted) => {
  let msg;
  try {
    msg = await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
  } catch (e) {
    // A quoted reply can be refused in some groups (for example when the
    // sender is addressed by a hidden linked id); the reply still matters more
    // than the quote, so send it plain.
    if (!quoted) throw e;
    say("Quoted reply failed (" + (e?.message || e) + "), sending it without the quote.");
    msg = await sock.sendMessage(jid, { text });
  }
  remember(msg);
}, 800);

const onMessages = createHandler({
  relay: (b) => relay.message(b),
  send: (jid, text, quoted) => sendPaced(jid, text, quoted),
  markRead: (key) => sock.readMessages([key]).catch(() => {}),
  typing: (jid, on) => sock.sendPresenceUpdate(on ? "composing" : "paused", jid).catch(() => {}),
  me: () => me,
  resolvePn: async (lid) => (await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid)) ?? null,
  allowGroups: config.allowGroups,
  log: say,
});

async function onConnection({ connection, lastDisconnect, qr }) {
  if (qr) {
    console.log(await QRCode.toString(qr, { type: "terminal", small: true }));
    await QRCode.toFile("qr.png", qr, { width: 360 }).catch(() => {});
    say("Scan this QR code: on the spare phone open WhatsApp -> Linked devices -> Link a device. (Also saved as qr.png.)");
  }
  if (connection === "open") {
    retry = 0;
    if (existsSync("qr.png")) rmSync("qr.png");
    botNumber = userOf(sock.user?.id);
    me = new Set([botNumber, userOf(sock.user?.lid)].filter(Boolean));
    say("Connected to WhatsApp as +" + botNumber + (config.allowGroups ? " · answers in groups when tagged" : " · private chats only"));
    await beat();
    clearInterval(beatTimer);
    beatTimer = setInterval(beat, 2 * 60_000);
  }
  if (connection === "close") {
    clearInterval(beatTimer);
    const code = lastDisconnect?.error?.output?.statusCode;
    if (code === (B.DisconnectReason?.loggedOut ?? 401)) {
      const backup = config.authDir + ".logged-out-" + Date.now();
      try { renameSync(config.authDir, backup); } catch (_) { /* no session yet */ }
      say("The phone logged this device out. Old session moved to " + backup + ". Showing a new QR code…");
      setTimeout(() => start().catch(fatal), 2000);
      return;
    }
    const wait = code === (B.DisconnectReason?.restartRequired ?? 515) ? 500 : Math.min(60_000, 2000 * 2 ** retry++);
    say("Disconnected" + (code ? " (code " + code + ")" : "") + ", retrying in " + Math.round(wait / 1000) + "s…");
    setTimeout(() => start().catch(fatal), wait);
  }
}

async function start() {
  const { state, saveCreds } = await B.useMultiFileAuthState(config.authDir);
  let version;
  try { ({ version } = await B.fetchLatestBaileysVersion()); } catch (_) { /* use the library's default */ }
  sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore ? B.makeCacheableSignalKeyStore(state.keys, logger) : state.keys },
    logger,
    ...(B.Browsers?.ubuntu ? { browser: B.Browsers.ubuntu("Chrome") } : {}),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    getMessage: async (key) => sentCache.get(key.id),
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", (u) => onConnection(u).catch((e) => say("Connection handler failed:", e.message)));
  sock.ev.on("messages.upsert", ({ messages, type }) => { onMessages(messages, type); });
}

function fatal(e) {
  console.error("Unrecoverable error:", e);
  process.exit(1);
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    say("Stopping (the session is kept; no new QR code needed next time).");
    try { sock?.end?.(undefined); } catch (_) { /* ignore */ }
    process.exit(0);
  });
}

say("WhatsApp gateway · backend: " + new URL(config.url).host);
start().catch(fatal);
