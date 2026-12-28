# Business Requirements: Scheduling AI Assistant

Status: draft for review · Last updated: 2026-12-19 · Phase: proof of value (POV)

This file is the source of truth for **what** we build and the status of each feature. `CLAUDE.md` covers **how** we build it.

## 1. Product

A web app that helps a person manage their schedule. It collects schedule information from chat apps, analyzes it on a timer, and tells the user what tomorrow looks like, what conflicts, and what needs confirming.

**Users**

| Persona | Need |
|---|---|
| Student | Keep a timetable straight: classes, room or time changes, exams, presentations |
| Business person | Handle many meetings: overlaps, reschedules, unconfirmed invitations |

**Why these sources:** the POV covers chat apps that Claude connectors do not support yet. Zalo comes first, then WhatsApp.

**Main scenario:** a teacher or manager posts a class or meeting in a Zalo group and tags the bot. The schedule item appears in the web app of the user who connected that bot, with a notification.

**Fallback scenario:** the user sends or forwards the message to their bot in a private chat. This uses the same bot and the same processing, so the demo still works if groups are unavailable.

**Success for the demo:** a schedule message sent to the Zalo bot (in a group if available, otherwise in private chat) appears on the dashboard without a page reload, a conflict is flagged, and the daily brief arrives in Zalo and in the web app.

## 2. Scope

**In:** Zalo connector, WhatsApp connector (after Zalo), chat with the assistant, scheduled brief, realtime updates, notifications, sign-in and per-user data isolation.

**Out for this phase:** Google Calendar, Gmail and Outlook; native mobile apps; billing; caching layer; scaling beyond 2–3 simultaneous users.

## 3. Platform constraints that shape the product

### Zalo Bot Platform (checked 2026-12-19)

| Fact | Effect on us |
|---|---|
| The docs describe no way to read a user's personal chats or message history. A bot receives messages sent to it. | **We cannot scan a user's Zalo inbox.** Users send or forward schedule messages to the bot. |
| In groups, a bot receives only messages that @mention it or reply to one of its own messages. | **A teacher's normal group message is invisible to the bot.** The sender must tag the bot in the message. |
| The documented webhook payload has no field for quoted messages. | A student replying to the teacher's message and tagging the bot probably sends us only the student's own text. They should include the details or forward the message privately. |
| Only the group leader can confirm adding a bot. | A student needs the teacher, manager or other group leader to approve it. |
| Group support is labeled beta, and the group guide says it is in internal testing. | **Works for our bot** (tested 2026-12-19): it received a tagged message from a group member and posted in the group. As a beta feature it could still change, so private chat stays as the fallback. |
| A bot can message first, but only people who have already interacted with it, and subject to Zalo's proactive messaging policy. | Connecting must include the user sending the bot a first message. |
| Free plan: 3 bots, 50 users per bot, 3,000 sent messages per month, 3 groups. | Enough for the demo. Send one brief, not many small messages. |
| Text messages are limited to 2,000 characters. | Keep briefs short and link to the web app. |
| No buttons or quick replies are documented. | Confirmation questions use numbered text replies, e.g. "Reply 1 to keep, 2 to cancel". |
| Webhooks need public HTTPS and carry the secret in `X-Bot-Api-Secret-Token`. Webhook and polling cannot be used together. | Webhook when deployed; polling or a tunnel for local development. |
| Webhook retries, response deadline and per-second rate limits are not documented. | Save each message first, then process it. Ignore duplicate message IDs. |

Bots are created in the Zalo app through "Zalo Bot Manager", which sends the owner a bot token.

Sources: [Zalo Bot home, pricing and FAQ](https://bot.zaloplatforms.com/) · [Create a bot](https://bot.zaloplatforms.com/docs/create-bot/) · [Webhook](https://bot.zaloplatforms.com/docs/webhook/) · [Groups](https://bot.zaloplatforms.com/docs/build-bot-interaction-with-group/) · [sendMessage](https://bot.zaloplatforms.com/docs/apis/sendMessage/) · [getUpdates](https://bot.zaloplatforms.com/docs/apis/getUpdates/)

### WhatsApp

- Outside a 24-hour window after the user's last message, a business can send only template messages, so the daily brief will probably need a template. ([Pricing](https://developers.facebook.com/docs/whatsapp/pricing))
- The documentation we read describes no access to a user's existing personal chats.
- **Policy risk:** press reports say Meta has barred general-purpose AI assistants from the WhatsApp Business API since 2026-01-15, while allowing AI that supports a business's own service. We have not checked Meta's own terms. ([TechCrunch](https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform))
- **Demo route (Q6):** each user runs a small gateway (`gateway/whatsapp/`) that logs a spare personal number in as a linked device, like WhatsApp Web, with the unofficial Baileys library. WhatsApp's terms don't allow automating a personal account, so the number can be banned. Demo only; never a user's main number.

## 4. Features

Status values: `Todo`, `In progress`, `Done`, `Blocked`. Change a status only when its acceptance criteria have been checked.

| ID | Feature | Priority | Status |
|---|---|---|---|
| F1 | Sign-in and authorization | Must | In progress |
| F2 | Connector management | Must | In progress |
| F3 | Zalo message intake and schedule extraction | Must | In progress |
| F4 | Dashboard | Must | In progress |
| F5 | Chat with the assistant | Must | Todo |
| F6 | Scheduled analysis and daily brief | Must | Todo |
| F7 | Realtime schedule updates | Must | Todo |
| F8 | Notifications | Must | Todo |
| F9 | WhatsApp connector | Should | In progress |

### F1. Sign-in and authorization
- A user can sign up, sign in and sign out.
- Every page except sign-in requires a session.
- A user can never read or change another user's data; an automated test proves this with two accounts.

### F2. Connector management
- A user can create, view, update and delete a connection. Zalo and WhatsApp are selectable (WhatsApp through the gateway, see F9).
- Creating a Zalo connection takes a bot token, checks it with Zalo, and registers the webhook.
- Each user connects their own bot.
- The app shows a one-time code. The user sends it to the bot in a private chat, which links their Zalo account to the connection.
- To link a group, the user tags the bot in that group with a second one-time code. A connection can have up to 3 groups (free plan limit), listed in the app and removable there.
- Messages from unlinked people in private chat, and from unlinked groups, are ignored.
- Each connection shows its status: waiting for link, connected, or error with a reason.
- Tokens are encrypted when stored and never shown again after saving.
- Deleting a connection removes the webhook and the stored token. The user chooses whether to keep its schedule items.

### F3. Zalo message intake and schedule extraction
- Accepted sources: a message that tags the bot in a linked group, from any member, or a private message from the linked user.
- Each item records the group and sender it came from, and the web app shows them.
- A text message from an accepted source is turned into zero or more schedule items: title, start, end, location, type, source — or, if it's a direct question about the schedule rather than a new/changed fact, answered instead (F5), the same in Zalo as in the web app.
- Vietnamese and English both work, including relative dates such as "thứ 5 tuần sau". Dates resolve in the user's time zone (default Asia/Ho_Chi_Minh).
- Reschedules and cancellations change the existing item instead of adding a second one, once the user confirms (F5).
- A group message can create or change only items that came from the same group. The one deliberate exception: a direct schedule question asked in a group is answered using the user's full stored schedule across all sources, not just that group's — a conscious choice to prioritize a useful answer over the usual "shared space, personal content stays private" rule (CLAUDE.md rule 9). Confirmed with the product owner at the granularity that matters: since F3 already accepts a group message "from any member," this means **any member of that group**, not just the connection's own owner, can ask and get the owner's full schedule posted into that shared chat — accepted as-is, not restricted to the owner. Briefs, conflicts and the interactive question-to-confirm flow (F8) still never appear in a group.
- If the date, time or matching item is unclear, the assistant asks rather than guesses.
- The same message delivered twice has no additional effect.
- Text of messages unrelated to schedules is not kept.
- Not in the POV: reading images, voice messages or files.

### F4. Dashboard
Follows the look of the reference "Personal Calendar" page, with these sections in order:
1. **Needs attention:** conflicts, missing sessions and open questions, ranked High, Medium or Low, each with a suggestion.
2. **Next up:** next item with a live countdown, plus weekly totals.
3. **Week rhythm:** this week or next week on a 6:00–22:00 axis, with overlaps highlighted.
4. **Month/term grid:** select a day to see its items.
5. **Chat input:** always reachable (F5).

Works on phone and desktop, in light and dark mode.

### F5. Chat with the assistant
- The user can ask about their schedule ("What do I have tomorrow?") and change it ("Move my 3pm to Friday").
- Answers use only the user's stored schedule; if something isn't there, the assistant says so.
- Changing or deleting an existing item asks for confirmation first, wherever the request came from. For a Zalo or WhatsApp group, the group is told only that the change is waiting; the question goes to the user's private Zalo chat and the web chat. For a WhatsApp group it goes to the web chat only, because the backend can't start a WhatsApp message.
- Chat history survives a page reload.
- Also available through Zalo, not just the web app: a direct schedule question (private chat or group) gets answered the same way, using the user's full stored schedule regardless of which connection/group each item came from (see F3's group exception).

### F6. Scheduled analysis and daily brief
- The user sets a brief time (default 20:00) and can turn the brief off.
- The brief covers tomorrow's items, conflicts, unusual items and questions to confirm.
- **Conflict:** two items overlap in time. Code detects this, not the AI model.
- **Unusual:** for example, outside the user's normal hours, a missing recurring session, or an item on a public holiday.
- It is sent within 15 minutes of the chosen time, and at most once per user per day.
- If nothing is planned, the brief says so in one line.

### F7. Realtime schedule updates
- When a connected app adds, changes or cancels a schedule item, an open dashboard updates within 10 seconds without a reload.
- Messages that do not affect the schedule trigger nothing.

### F8. Notifications
- In-app notification list with read and unread states.
- Also sent through Zalo when a connection is linked, always to the user's private chat.
- Briefs and conflicts are never posted in a group. A group reply is always one of: a short confirmation of the item captured, the specific reason a message couldn't be acted on (the same text recorded for that question), or a generic acknowledgement when the message had nothing schedule-related in it at all (so the sender always knows the bot received it). This is a same-turn reply stating why, not the interactive confirm/deny flow this bullet's "question to confirm" trigger otherwise refers to — that flow is private-chat/web-app only (see below), and groups never get a question they're expected to answer back into the group. In private chat, that interactive question-to-confirm is a normal reply (no group restriction applies there).
- Triggers: daily brief, new conflict, schedule change, question to confirm, connector error.
- The user can reply to a confirmation question in Zalo or in the web app; answering in one closes it in the other.

### F9. WhatsApp connector
- Same behavior as F2, F3 and F8, through the same connector interface.
- Works through the user's own gateway and a spare number (Q6). Creating a connection shows the gateway URL and secret once; the user can replace the secret.
- The app says, before a user creates a WhatsApp connection, that the number can be banned and should be a spare one.
- Not yet checked with a real number. F8's proactive messages need a way for the backend to reach the gateway; not built yet.

## 5. Non-functional requirements

- **Cost:** hosting and database on free plans. AI model usage is paid separately and needs a spending cap.
- **Layers:** frontend, backend and database are separate.
- **Scale:** 2–3 simultaneous users, so no cache or queue service.
- **Privacy:** chat content is sent to an AI provider for extraction; the app says so before a user connects Zalo.

## 6. Delivery order

| Milestone | Contents | Done when |
|---|---|---|
| M0 | Zalo spike | The questions in section 7 marked "spike" are answered with a real bot. Q4 is confirmed, so the demo uses a group. Q2, Q3 and Q9 are still to test |
| M1 | Skeleton + F1 | Empty app deployed; sign-in works |
| M2 | F2, F3 | A Zalo message becomes a stored schedule item |
| M3 | F4, F7 | The item appears live on the dashboard |
| M4 | F5, F6, F8 | Chat works and the brief arrives in Zalo |
| M5 | F9, demo polish | Demo script runs start to finish |

## 7. Open questions

| # | Question | Who | Working assumption |
|---|---|---|---|
| Q1 | Does each user bring their own bot, or do all users share one app-owned bot? | Decided 2026-12-19 | One bot per user, used in groups where possible and in private chat otherwise |
| Q2 | Does a message forwarded to the bot arrive as normal text, with its original sender or date? | Spike | Text arrives; original sender and date do not |
| Q3 | When a user tags the bot in reply to a group message, does the bot receive the quoted text? | Spike | No |
| Q4 | Can our bot join a group and receive messages that tag it? | Confirmed 2026-12-19 | Yes. It can also post in the group |
| Q5 | What does Zalo's proactive messaging policy allow for a daily brief? | Product owner + spike | One brief a day to a linked user is fine |
| Q6 | Do Meta's current terms allow this app on WhatsApp? | Product owner | Business API not checked. Decided 2026-12-27: for the demo, use an unofficial gateway on a spare personal number and accept the ban risk (see WhatsApp) |
| Q7 | Is an admin role needed? | Product owner | No; every user manages only their own data |
| Q8 | What are the course deadline, rubric and AI-use rules? | Product owner | Not provided yet |
| Q9 | Can two users' bots be in the same group? If not, how do classmates share one group? | Spike | Yes, but the sender must tag each bot, so the demo uses one connected user per group |
| Q10 | How should extraction (F3) handle a recurring weekly item when this week's occurrence hasn't been mentioned? | Product owner | Don't guess a cancellation; the assistant asks the user to confirm. (F6 already flags "a missing recurring session" as an unusual item for the daily brief — this question is about what F3 does at extraction time, before F6 runs.) |
