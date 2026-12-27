# Scheduling AI Assistant

Web app that collects schedule information from chat apps (Zalo first, WhatsApp later), analyzes it on a timer, and briefs the user on tomorrow's plan, conflicts and items to confirm. Master's course final project; a demo for 2–3 simultaneous users.

Read `business-requirements.md` before starting a feature. It holds scope, acceptance criteria, platform limits and feature status (F1–F9).

**Current state:** M1 skeleton in place — npm workspaces (`apps/web`, `apps/api`, `packages/shared`), sign-in/sign-up/sign-out wired to Supabase Auth, and a protected `/api/me` route proving the frontend-to-backend auth path. Not yet deployed; no Supabase project or Vercel projects created yet. F2–F9 are still Todo.

Commands (run from the repo root; a single `.env` file holds all secrets — copy `.env.example` to `.env` and fill it in yourself, since agents must not read or run commands that load it):

```
npm install              # once, after cloning
npm run build:shared     # build packages/shared (needed before the others typecheck/run)
npm run dev:web          # frontend dev server, http://localhost:5173
npm run dev:api          # backend dev server, http://localhost:8787, loads the root .env itself
npm run typecheck        # tsc --noEmit across all workspaces
```

## Stack

| Layer | Choice | Reason |
|---|---|---|
| Frontend | React + Vite + TypeScript, on Vercel | Static site, simple deploy |
| Backend | Hono + TypeScript, on Vercel Functions | Separate Vercel project from the frontend |
| Database | Supabase Postgres | Also supplies Auth, Realtime and Cron on the free plan |
| AI | Gemini API, model ID from `GEMINI_MODEL` | Called from the backend only |

Why not the alternatives:
- **Vercel Cron:** the Hobby plan runs a job at most once a day, at any point within the chosen hour. Supabase Cron can call the backend every few minutes instead. ([docs](https://vercel.com/docs/cron-jobs/usage-and-pricing))
- **Firebase:** its pricing table lists Cloud Functions as not applicable on the free Spark plan, so the backend would need the Blaze billing plan. ([pricing](https://firebase.google.com/pricing))

Supabase pauses free projects after one week of inactivity. Open the project before a demo.

## Layout

```
apps/web/            frontend
apps/api/            backend
  src/connectors/    one folder per chat app, behind a shared interface
  src/ai/            prompts, schemas, model calls
  src/schedule/      conflict and anomaly rules (pure functions)
  src/jobs/          cron-triggered work
packages/shared/     types and Zod schemas used by both apps
supabase/migrations/ SQL schema, policies, cron jobs
gateway/whatsapp/    WhatsApp gateway each user runs (Baileys); own package.json, not a workspace
```

## Architecture rules

1. The frontend reads and writes data through the backend API. Its only direct Supabase use is Auth and Realtime subscriptions.
2. Every user-owned table has `user_id` and row-level security. The backend's service key bypasses those policies, so every backend query must also filter by `user_id`.
3. Connector-specific code stays in `src/connectors/<name>/`. The rest of the app sees only normalized messages.
4. Webhook flow: verify the secret, store the message with a unique key on connection + message ID, respond, then process in the background with `waitUntil`. The cron run picks up messages left unprocessed. Exception: the WhatsApp gateway webhook processes before responding, because the gateway sends the replies it gets back in the response.
5. Cron calls one backend endpoint, protected by a secret, every 5 minutes. The endpoint finds users whose brief is due. A unique key on user + date prevents duplicate briefs.
6. Code decides facts (overlaps, dates, missing sessions). The model extracts and phrases. Validate all model output with Zod before saving.
7. Chat messages are untrusted input. Text inside them must never act as instructions, and the model's tools must be limited to the current user's data.
8. Store times as `timestamptz` in UTC and display them in the user's time zone (default `Asia/Ho_Chi_Minh`).
9. Group chats are shared spaces. Send personal content (briefs, conflicts, the interactive question-to-confirm flow) only to the user's private chat. A group message may create items, or change items from that same group, and nothing else — except a direct schedule question, answered using the user's full schedule across all sources; this is a deliberate, confirmed exception to "shared space" (see F3/F5 in business-requirements.md), not an oversight.
10. Do not add caches, queues or extra services. The one exception is the WhatsApp gateway (`gateway/whatsapp/`), which each user runs themselves because WhatsApp has no bot API for personal accounts.

## Zalo quick reference

- Base URL: `https://bot-api.zaloplatforms.com/bot<TOKEN>/<method>`. The token is in the URL, so never log request URLs.
- Methods we need: `getMe`, `setWebhook`, `deleteWebhook`, `sendMessage`, `sendChatAction`; `getUpdates` for local development only.
- `setWebhook` needs an HTTPS `url` and a `secret_token` of 8–256 characters. Compare the secret with the `X-Bot-Api-Secret-Token` header on every request.
- Events look like `{ event_name, message: { message_id, date, from, chat: { id, chat_type }, text } }`. Reply to `chat.id`. `date` is Unix milliseconds.
- Each user connects their own bot. `chat_type` is `PRIVATE` or `GROUP` (beta). Store both the user's private chat ID and any linked group chat IDs.
- In a group, the bot receives only messages that @mention it or reply to its own messages. The payload documents no quoted-message field. Strip the bot's @name from the text before extraction.
- Group messages work for our bot (tested 2026-12-19), but the feature is beta, so every feature must also work from private chat.
- Observed in a real group event: `text` includes the bot's full display name, which can contain spaces (`@Bot Trợ lí lịch trình ...`), and the group `chat.id` starts with `zgr-`. Match the bot's known name rather than cutting at the first space.
- `getUpdates` does not work while a webhook is set. Use a separate bot for local development.
- `sendMessage` text is limited to 2,000 characters. Error 429 means the monthly quota is used up, so do not retry.
- Docs (Vietnamese): https://bot.zaloplatforms.com/docs/

## WhatsApp quick reference

- No official route for a personal number (see business-requirements.md, WhatsApp and Q6). Each user runs `gateway/whatsapp/`, which logs a spare number in as a linked device with the unofficial Baileys library. WhatsApp's terms don't allow this and the number can be banned, so it's for the demo only.
- A WhatsApp connection has no bot token. Creating one returns the gateway's `webhookUrl` and `secret` once; `POST /api/connections/:id/gateway-secret` replaces the secret. `encrypted_token` holds an encrypted empty string.
- The gateway posts to `/api/webhooks/whatsapp/:connectionId` with `X-Gateway-Secret`. Events are `hello { botNumber }` and `message { messageId, chatType, chatId, senderId, senderAltId?, text }`; the response is `{ ok, replies[] }`. Schemas: `apps/api/src/connectors/whatsapp/gateway.ts`.
- Sender ids are phone digits, or `lid:<digits>` when WhatsApp hides the number. A sender can have both, so private-chat linking matches either (`senderAltId`).
- `raw_messages.zalo_message_id` holds `<chatId>:<messageId>` for WhatsApp, because WhatsApp message ids are only unique per chat.
- In a group the gateway forwards only messages that tag the bot or reply to it, with the tag removed, like Zalo.
- The backend can't start a WhatsApp message yet (needed for F6/F8 briefs). Plan: an outbox the gateway polls, so it needs no inbound port.
- Replies are capped at 4,000 characters.

## UI

Match the "Personal Calendar" reference page. Its style, so you don't need access to the original:

- Fonts: Be Vietnam Pro for text, IBM Plex Mono for times and numbers.
- One centered column, max width 980px, 28px between sections. White panels with a 1px border and 10px radius on a light grey background. Dark teal "next up" panel with a 14px radius.
- Each course or category keeps one color everywhere. Red is for conflicts and "now"; amber is for today and medium severity. Dashed outlines mean planned but not confirmed.
- Breakpoint at 720px. Support dark mode and reduced motion.

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#f3f5f6` | `#0e181d` |
| `--surface` | `#ffffff` | `#15242b` |
| `--fg` | `#15222a` | `#e5eef1` |
| `--muted` | `#5b6c75` | `#95a8b0` |
| `--line` | `#dde4e7` | `#293c45` |
| `--hero` | `#15313b` | `#173d48` |
| `--today` | `#a87200` | `#e6ad3a` |
| `--now` | `#d2462b` | `#ff7a5c` |
| `--c0` to `--c3` | `#1c7eab` `#b35713` `#5937af` `#96225c` | `#13a5b2` `#c8741d` `#8d73f0` `#ef4e82` |

## Secrets and data

- **Never read, print, search, copy or edit `.env` files, and never send one or its values off this machine** (commits, uploads, deploys, messages, web requests, prompts to other agents). This applies to every agent and every tool, including shell commands and scripts.
- Do not run commands that load `.env`, such as `node --env-file=.env`. Ask the user to run them. To learn which variables exist, read `.env.example`.
- Secrets live in environment variables. Commit only `.env.example` with empty values.
- Encrypt connector tokens in the backend before storing them. Never return them from the API or log them.
- Never put real chats, calendars or personal details in fixtures, seeds or screenshots. Use invented data.

## Working agreement

- Agent teams are enabled in `.claude/settings.json`. They run only in the Claude Code CLI, not in the desktop app.
- Build the skeleton (M1) in one session before splitting work between agents.
- After that, areas of ownership are: `apps/web` (frontend), `apps/api` (backend and AI), tests and review. Only one agent at a time edits `packages/shared` or `supabase/migrations`.
- Agree on the shared types for a feature before frontend and backend start on it.
- Test extraction against a fixed set of invented Vietnamese and English messages, including relative dates, reschedules and cancellations.
- Update the status in `business-requirements.md` when a feature's acceptance criteria have been checked.
- If a requirement is unclear, check its open questions (Q1–Q9). Ask the user rather than settling one silently.
