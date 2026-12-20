// Zalo Bot spike: prints exactly what Zalo sends to the bot.
// Run from the project root: node --env-file=.env spikes/zalo/listen.mjs
// Answers open questions Q2, Q3, Q4 and Q9 in business-requirements.md.

import { appendFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const TOKEN = process.env.ZALO_BOT_TOKEN?.trim();
const BASE = process.env.ZALO_API_BASE ?? "https://bot-api.zaloplatforms.com";
const POLL_SECONDS = 30;

if (!TOKEN) {
  console.error("ZALO_BOT_TOKEN is missing. Copy .env.example to .env and add your bot token.");
  process.exit(1);
}

const CASES = {
  1: "Private chat: send the bot a normal message",
  2: "Private chat: forward someone else's message to the bot",
  3: "Group: send a message that tags the bot",
  4: "Group: send a message WITHOUT tagging the bot (expect nothing)",
  5: "Group: reply to another person's message and tag the bot",
  6: "Group: reply to one of the bot's own messages (use 'send' first)",
  7: "Group with two bots: tag only this bot, then only the other one",
};

// Fields in Zalo's webhook docs. Anything else is worth noticing.
const DOCUMENTED = new Set([
  "message_id", "date", "message_type", "from", "chat", "text", "photo_url", "caption",
  "sticker", "sticker_url", "voice_url", "file_url", "file_name", "file_size",
  "link_url", "title", "description", "thumbnail_url",
]);

const logDir = fileURLToPath(new URL("./logs/", import.meta.url));
mkdirSync(logDir, { recursive: true });
const logFile = `${logDir}${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;

let currentCase = "unlabeled";
let lastChat = null;
const counts = {};

const redact = (value) => String(value).replaceAll(TOKEN, "<token>");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (entry) =>
  appendFileSync(logFile, redact(JSON.stringify({ at: new Date().toISOString(), ...entry })) + "\n");

async function call(method, params = {}, timeoutMs = 15_000) {
  const response = await fetch(`${BASE}/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${method}: HTTP ${response.status}, response was not JSON`);
  }
}

function showEvent(event) {
  const message = event.message ?? {};
  counts[currentCase] = (counts[currentCase] ?? 0) + 1;
  log({ case: currentCase, event });

  if (message.chat?.id) lastChat = message.chat;
  console.log(`\n=== Event received (case: ${currentCase}) ===`);
  console.log(redact(JSON.stringify(event, null, 2)));
  console.log(`Chat type: ${message.chat?.chat_type ?? "not given"}`);

  const extra = [
    ...Object.keys(event).filter((key) => !["event_name", "message"].includes(key)),
    ...Object.keys(message).filter((key) => !DOCUMENTED.has(key)).map((key) => `message.${key}`),
  ];
  if (extra.length) console.log(`>>> UNDOCUMENTED FIELDS: ${extra.join(", ")}`);
}

function showHelp() {
  console.log("\nType a case number, press Enter, then do that step in Zalo:");
  for (const [number, text] of Object.entries(CASES)) console.log(`  ${number}  ${text}`);
  console.log("\nOther commands:");
  console.log("  send <text>  send a message to the chat that last messaged the bot");
  console.log("  help         show this list");
  console.log("  quit         stop and show a summary\n");
}

function quit() {
  console.log("\nEvents received per case:");
  for (const number of Object.keys(CASES)) console.log(`  ${number}: ${counts[number] ?? 0}`);
  if (counts.unlabeled) console.log(`  unlabeled: ${counts.unlabeled}`);
  console.log(`Log: ${logFile}`);
  process.exit(0);
}

async function handleCommand(line) {
  const input = line.trim();
  if (!input) return;
  if (input === "quit") return quit();
  if (input === "help") return showHelp();
  if (Object.hasOwn(CASES, input)) {
    currentCase = input;
    console.log(`Case ${input}: ${CASES[input]}`);
    return;
  }
  if (input.startsWith("send ")) {
    if (!lastChat) return console.log("No chat yet. Message the bot first.");
    const result = await call("sendMessage", { chat_id: lastChat.id, text: input.slice(5) });
    log({ case: currentCase, sent: result });
    console.log(`Sent to ${lastChat.chat_type} chat: ${redact(JSON.stringify(result))}`);
    return;
  }
  console.log("Unknown command. Type 'help'.");
}

async function poll() {
  while (true) {
    try {
      const reply = await call("getUpdates", { timeout: String(POLL_SECONDS) }, (POLL_SECONDS + 15) * 1000);
      if (reply.ok) {
        const events = [reply.result].flat().filter((event) => event && Object.keys(event).length);
        events.forEach(showEvent);
        if (!events.length) await sleep(1000);
      } else if (reply.error_code === 401) {
        console.error("Zalo rejected the token. Check ZALO_BOT_TOKEN in .env.");
        process.exit(1);
      } else if (reply.error_code !== 408) { // 408 = no new messages
        console.error(`getUpdates failed: ${redact(JSON.stringify(reply))}`);
        console.error("If this bot has a webhook set, polling does not work. Use a separate test bot.");
        await sleep(5000);
      }
    } catch (error) {
      if (error.name !== "TimeoutError") {
        console.error(`Connection problem, retrying: ${redact(error.message)}`);
        await sleep(5000);
      }
    }
  }
}

try {
  const me = await call("getMe");
  if (!me.ok) throw new Error(`Zalo refused the request: ${JSON.stringify(me)}`);
  log({ getMe: me.result });
  console.log(`Connected as: ${me.result.account_name ?? me.result.id}`);
  console.log(`can_join_groups: ${me.result.can_join_groups ?? "not given"}`);
} catch (error) {
  console.error(`Could not connect: ${redact(error.message)}`);
  process.exit(1);
}

showHelp();
createInterface({ input: process.stdin }).on("line", (line) =>
  handleCommand(line).catch((error) => console.error(`Command failed: ${redact(error.message)}`)),
);
process.on("SIGINT", quit);
poll();
