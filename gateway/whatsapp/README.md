# WhatsApp gateway (F9)

WhatsApp has no bot API for personal accounts, and its Business API needs a Meta business app and, per press reports, bars general-purpose AI assistants (see `business-requirements.md`, WhatsApp). For the demo, each user runs this small gateway instead. It keeps a **spare** WhatsApp number logged in as a linked device, the way WhatsApp Web works, using the unofficial [Baileys](https://github.com/WhiskeySockets/Baileys) library.

> **Risk:** WhatsApp's terms don't allow automating a personal account. The number can be banned without warning. Use a spare SIM only, never your main number, and don't use this for anything beyond the course demo.

```
WhatsApp chat ──> gateway (this folder, runs on your machine or a small server)
                    │  POST GATEWAY_URL   header X-Gateway-Secret
                    ▼
                  apps/api  /api/webhooks/whatsapp/:connectionId
                    │  stores the message, extracts items with Gemini
                    ▼
                  { ok: true, replies: ["..."] }  ──> gateway sends them back to the chat
```

## Hướng dẫn nhanh (tiếng Việt)

1. Trên web app: **Connections → Add connection → WhatsApp**. Trang hiện `GATEWAY_URL`, `GATEWAY_SECRET` (chỉ hiện một lần) và một **mã liên kết**.
2. Trên máy chạy cổng (cần Node.js 20 trở lên):
   ```
   cd gateway/whatsapp
   npm install
   cp .env.example .env      # rồi tự dán GATEWAY_URL và GATEWAY_SECRET vào .env
   npm start
   ```
3. Terminal hiện mã QR (cũng lưu ở `qr.png`). Trên **điện thoại SIM phụ**: WhatsApp → **Thiết bị đã liên kết** → **Liên kết thiết bị** → quét mã.
4. Web app đổi từ "gateway not connected yet" sang số của SIM phụ.
5. Từ **số chính** của bạn, nhắn riêng cho số SIM phụ đúng mã liên kết. Bot không trả lời tin này; thẻ kết nối trên web chuyển sang "Connected" là xong. Từ đó tin nhắn riêng của bạn được đưa vào lịch.
6. Dùng trong nhóm: thêm số SIM phụ vào nhóm, bấm **Get group link code** trên web, rồi trong nhóm **tag bot kèm mã** (`@số bot K7M2QX`). Sau đó bot chỉ xử lý tin có tag nó hoặc trả lời tin của nó.

Giữ cổng chạy liên tục (máy tính để bật, hoặc VPS nhỏ với `pm2`/`systemd`). Tắt rồi bật lại thì không cần quét QR lại; phiên đăng nhập nằm trong thư mục `auth/`, hãy giữ nó như mật khẩu.

## Setup

1. In the app, go to **Connections → Add connection → WhatsApp**. The page shows `GATEWAY_URL` and `GATEWAY_SECRET` once, plus a link code.
2. On the machine that will run the gateway (Node.js 20+):
   ```
   cd gateway/whatsapp
   npm install
   cp .env.example .env
   ```
   Paste `GATEWAY_URL` and `GATEWAY_SECRET` into `.env` yourself. Agents must not read or edit `.env` files (CLAUDE.md, Secrets and data).
3. `npm start`, then scan the QR code with the spare phone: WhatsApp → **Linked devices** → **Link a device**. The QR code is also written to `qr.png`.
4. The connection card in the app shows the bot's number once the gateway has said hello.
5. From your main number, send the link code to the bot's number in a private chat. The bot doesn't reply to it; the card in the app turns "Connected". For a group, add the bot's number to the group, click **Get group link code** on the card, and tag the bot with that code in the group.

Lost the secret, or think it leaked? Click **New gateway secret** on the connection card, put the new value in `.env` and restart the gateway. The old secret stops working immediately.

## Settings (`.env`)

| Name | Default | Meaning |
|---|---|---|
| `GATEWAY_URL` | (required) | From the app. `https://<API host>/api/webhooks/whatsapp/<connection id>` |
| `GATEWAY_SECRET` | (required) | From the app. Sent as `X-Gateway-Secret` on every request |
| `AUTH_DIR` | `./auth` | Where the WhatsApp session is kept. Anyone with this folder can use the number |
| `ALLOW_GROUPS` | `1` | `0` = private chats only |
| `LOG_LEVEL` | `warn` | Baileys log level: `warn`, `info` or `debug` |

## Behaviour

- **Private chats:** every text message (or image caption) is forwarded. The backend decides whether the sender is linked; unlinked senders get no reply unless they send a valid link code.
- **Groups:** only messages that tag the bot or reply to one of its messages are forwarded, with the bot's tag removed. Replies are quoted under the original message. Personal content (briefs, conflicts, confirm questions) never goes to a group (CLAUDE.md, rule 9).
- **Order:** messages in one chat are handled one at a time; sends are at least 0.8 s apart.
- **Skipped:** the bot's own messages, status updates, broadcasts, newsletters, reactions, media without a caption, and backlog older than 15 minutes delivered after a reconnect.
- **Duplicates:** WhatsApp sometimes delivers a message twice. The backend stores each message once per connection, so a repeat gets no second reply.
- **Errors:** if the backend can't be reached, the gateway retries once and then logs the reason without writing anything into the chat. HTTP 401 means the secret doesn't match (connection deleted, or secret replaced).
- **Heartbeat:** the gateway posts `hello` with its number on connect and every 2 minutes.

## Protocol

Defined by `apps/api/src/connectors/whatsapp/gateway.ts` (backend) and `lib.mjs` (gateway). Every request is `POST GATEWAY_URL` with `Content-Type: application/json` and `X-Gateway-Secret`.

```jsonc
// on connect and every 2 minutes
{ "type": "hello", "botNumber": "84900000001" }

// each forwarded message
{
  "type": "message",
  "messageId": "3EB0C0FFEE",
  "chatType": "PRIVATE",            // or "GROUP"
  "chatId": "84900000002",          // PRIVATE: the sender; GROUP: the group JID, "...@g.us"
  "senderId": "84900000002",        // phone digits, or "lid:<digits>" when WhatsApp hides the number
  "senderAltId": "lid:20123456789", // optional: the sender's other identity
  "text": "họp nhóm 9h sáng mai"
}

// response
{ "ok": true, "replies": ["Đã thêm: Họp nhóm, 09:00 thứ Bảy."] }
```

The backend processes a message before responding, so the replies come back in the same request. The gateway waits up to 90 seconds.

The backend can't yet send a message on its own (for the daily brief in F6/F8). When that's built, add an outbox the gateway polls, so the gateway still needs no inbound port.

## Tests

```
npm test
```

Runs `test/lib.test.mjs` with Node's built-in test runner. It needs neither `npm install` nor a network; `gateway.mjs` (the Baileys part) isn't covered and needs a real spare number to try.
