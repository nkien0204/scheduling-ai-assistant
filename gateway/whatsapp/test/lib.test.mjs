// Tests for the parts of the gateway that don't need Baileys or a network:
//   npm test   (or: node --test test/*.test.mjs; no npm install needed)
// All numbers and ids are invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as L from "../lib.mjs";

const BOT = "84900000001";
const BOT_LID = "300000000000001";
const ME = new Set([BOT, BOT_LID]);
const URL_OK = "https://api.example.test/api/webhooks/whatsapp/7d0c2a4e-1111-4222-8333-944455556666";

test("sender identity: phone number first, LID as the alternative", async () => {
  assert.deepEqual(await L.senderIds({ remoteJid: "84900000002@s.whatsapp.net" }), { from: "84900000002", alt: null });
  assert.deepEqual(
    await L.senderIds({ remoteJid: "201234567890123@lid", remoteJidAlt: "84900000002@s.whatsapp.net" }),
    { from: "84900000002", alt: "lid:201234567890123" },
  );
  assert.deepEqual(await L.senderIds({ remoteJid: "201234567890123@lid" }), { from: "lid:201234567890123", alt: null });
  assert.deepEqual(
    await L.senderIds({ remoteJid: "201234567890123@lid" }, async () => "84900000002@s.whatsapp.net"),
    { from: "84900000002", alt: "lid:201234567890123" },
  );
  const failed = await L.senderIds({ remoteJid: "201234567890123@lid" }, async () => { throw new Error("x"); });
  assert.equal(failed.from, "lid:201234567890123");
  // in a group the sender is the participant, not the group
  assert.deepEqual(
    await L.senderIds({ remoteJid: "120363000000000000@g.us", participant: "201234567890123@lid", participantAlt: "84900000002@s.whatsapp.net" }),
    { from: "84900000002", alt: "lid:201234567890123" },
  );
  assert.equal(L.userOf("84900000001:23@s.whatsapp.net"), BOT);
});

test("message content and group mentions", () => {
  assert.equal(L.textOf(L.unwrap({ ephemeralMessage: { message: { extendedTextMessage: { text: "lịch hôm nay" } } } })), "lịch hôm nay");
  assert.equal(L.textOf(L.unwrap({ conversation: "hi" })), "hi");
  assert.equal(L.textOf(L.unwrap({ imageMessage: { caption: "họp 9h" } })), "họp 9h");
  assert.ok(L.mentionsMe({ mentionedJid: [BOT_LID + "@lid"] }, ME), "tagged by LID");
  assert.ok(L.mentionsMe({ stanzaId: "A", participant: BOT + "@s.whatsapp.net" }, ME), "reply to the bot");
  assert.ok(!L.mentionsMe({ mentionedJid: ["84911111111@s.whatsapp.net"] }, ME), "someone else tagged");
  assert.equal(L.stripMentions("@84900000001  họp   ngày mai @84911111111", ME), "họp ngày mai @84911111111");
});

test("chat queue keeps order per chat; paced spaces out sends", async () => {
  const order = [];
  const q = L.chatQueue();
  await Promise.all([
    q("a", async () => { await L.sleep(30); order.push(1); }),
    q("a", async () => order.push(2)),
    q("b", async () => order.push(3)),
  ]);
  assert.equal(order.join(), "3,1,2");
  const times = [];
  const p = L.paced(async () => times.push(Date.now()), 60);
  await Promise.all([p(), p(), p()]);
  assert.ok(times[1] - times[0] >= 55 && times[2] - times[1] >= 55);
});

test("config needs GATEWAY_URL and GATEWAY_SECRET; .env never overrides the environment", () => {
  assert.match(L.readConfig({}).error, /GATEWAY_URL and GATEWAY_SECRET/);
  assert.match(L.readConfig({ GATEWAY_URL: "https://x.test/hook", GATEWAY_SECRET: "s" }).error, /should look like/);
  const c = L.readConfig({ GATEWAY_URL: URL_OK, GATEWAY_SECRET: "s", ALLOW_GROUPS: "0" });
  assert.equal(c.url, URL_OK);
  assert.equal(c.allowGroups, false);
  assert.equal(c.authDir, "./auth");

  const envf = join(mkdtempSync(join(tmpdir(), "gw-")), ".env");
  writeFileSync(envf, "# comment\nGW_TEST_A='quoted'\nGW_TEST_B=from-file\n");
  process.env.GW_TEST_B = "from-env";
  L.loadEnv(envf);
  assert.equal(process.env.GW_TEST_A, "quoted");
  assert.equal(process.env.GW_TEST_B, "from-env");
});

function fakeFetch(statuses, body = { ok: true, replies: ["a", "", "b"] }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const s = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    return new Response(JSON.stringify(s === 200 ? body : { error: "x" }), { status: s });
  };
  return { fn, calls };
}

test("relay sends the secret header and returns non-empty replies", async () => {
  const f = fakeFetch([200]);
  const relay = L.makeRelay({ url: URL_OK, secret: "invented", fetchImpl: f.fn });
  assert.deepEqual(await relay.message({ type: "message" }), ["a", "b"]);
  assert.equal(f.calls[0].url, URL_OK);
  assert.equal(f.calls[0].init.headers["x-gateway-secret"], "invented");
});

test("relay retries once on 5xx but not on 401, and explains a 401", async () => {
  let f = fakeFetch([500, 200]);
  let relay = L.makeRelay({ url: URL_OK, secret: "s", fetchImpl: f.fn, retryDelayMs: 5 });
  assert.deepEqual(await relay.message({}), ["a", "b"]);
  assert.equal(f.calls.length, 2);

  f = fakeFetch([401]);
  relay = L.makeRelay({ url: URL_OK, secret: "s", fetchImpl: f.fn, retryDelayMs: 5 });
  await assert.rejects(relay.message({}), (e) => e.status === 401 && /GATEWAY_SECRET/.test(L.relayHint(e)));
  assert.equal(f.calls.length, 1);
});

test("hello posts the bot number", async () => {
  const f = fakeFetch([200], { ok: true, replies: [] });
  await L.makeRelay({ url: URL_OK, secret: "s", fetchImpl: f.fn }).hello(BOT);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { type: "hello", botNumber: BOT });
});

function harness(over = {}) {
  const sent = [], bodies = [];
  const onMessages = L.createHandler({
    relay: async (b) => { bodies.push(b); return over.replies ?? ["Đã thêm lịch."]; },
    send: async (jid, text, quoted) => sent.push({ jid, text, quoted: !!quoted }),
    me: () => ME,
    resolvePn: async () => null,
    allowGroups: over.allowGroups ?? true,
    ...(over.relayError ? { relay: async () => { throw Object.assign(new Error("down"), { status: 503 }); } } : {}),
  });
  return { onMessages, sent, bodies };
}
const now = () => Math.floor(Date.now() / 1000);

test("private message becomes a PRIVATE event and the reply goes back to the sender", async () => {
  const h = harness();
  await Promise.all(h.onMessages([{
    key: { remoteJid: "84900000002@s.whatsapp.net", id: "M1" },
    messageTimestamp: now(),
    message: { conversation: "họp nhóm 9h sáng mai" },
  }], "notify"));
  assert.deepEqual(h.bodies, [{
    type: "message", messageId: "M1", chatType: "PRIVATE", chatId: "84900000002", senderId: "84900000002", text: "họp nhóm 9h sáng mai",
  }]);
  assert.deepEqual(h.sent, [{ jid: "84900000002@s.whatsapp.net", text: "Đã thêm lịch.", quoted: false }]);
});

test("group: forwarded only when the bot is tagged, with the tag stripped and the reply quoted", async () => {
  const h = harness();
  const group = "120363000000000000@g.us";
  await Promise.all(h.onMessages([
    { key: { remoteJid: group, id: "G0", participant: "84900000002@s.whatsapp.net" }, messageTimestamp: now(), message: { conversation: "chào cả nhà" } },
    {
      key: { remoteJid: group, id: "G1", participant: "84900000002@s.whatsapp.net" },
      messageTimestamp: now(),
      message: { extendedTextMessage: { text: "@84900000001 họp 3h chiều", contextInfo: { mentionedJid: [BOT + "@s.whatsapp.net"] } } },
    },
  ], "notify"));
  assert.equal(h.bodies.length, 1);
  assert.deepEqual(h.bodies[0], {
    type: "message", messageId: "G1", chatType: "GROUP", chatId: group, senderId: "84900000002", text: "họp 3h chiều",
  });
  assert.deepEqual(h.sent, [{ jid: group, text: "Đã thêm lịch.", quoted: true }]);
});

test("skips own messages, old backlog, status, empty text and groups when disabled", async () => {
  const h = harness({ allowGroups: false });
  const jobs = h.onMessages([
    { key: { remoteJid: "84900000002@s.whatsapp.net", id: "A", fromMe: true }, messageTimestamp: now(), message: { conversation: "x" } },
    { key: { remoteJid: "84900000002@s.whatsapp.net", id: "B" }, messageTimestamp: now() - 3600, message: { conversation: "x" } },
    { key: { remoteJid: "status@broadcast", id: "C" }, messageTimestamp: now(), message: { conversation: "x" } },
    { key: { remoteJid: "84900000002@s.whatsapp.net", id: "D" }, messageTimestamp: now(), message: { reactionMessage: {} } },
    {
      key: { remoteJid: "120363000000000000@g.us", id: "E", participant: "84900000002@s.whatsapp.net" },
      messageTimestamp: now(),
      message: { extendedTextMessage: { text: "@84900000001 x", contextInfo: { mentionedJid: [BOT + "@s.whatsapp.net"] } } },
    },
  ], "notify");
  await Promise.all(jobs);
  assert.equal(h.bodies.length, 0);
  assert.equal(h.onMessages([{ key: { remoteJid: "84900000002@s.whatsapp.net", id: "F" }, message: { conversation: "x" } }], "append").length, 0);
});

test("a backend failure sends nothing to the chat", async () => {
  const h = harness({ relayError: true });
  await Promise.all(h.onMessages([{
    key: { remoteJid: "84900000002@s.whatsapp.net", id: "M2" }, messageTimestamp: now(), message: { conversation: "x" },
  }], "notify"));
  assert.equal(h.sent.length, 0);
});
