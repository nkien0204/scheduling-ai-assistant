-- F5: chat with the assistant in the web app.

-- An item added from the web chat has no connection, group or chat sender.
alter table schedule_items alter column connection_id drop not null;
alter table schedule_items alter column sender_chat_id drop not null;

create table chat_messages (
  id uuid primary key default gen_random_uuid(),
  -- Conversation order; created_at can tie.
  seq bigint generated always as identity,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  text text not null,
  -- A change the assistant proposed and the user must confirm before it's
  -- applied (apps/api/src/chat/proposal.ts). Null on every other message.
  proposal jsonb,
  proposal_status text check (proposal_status in ('pending', 'confirmed', 'dismissed')),
  created_at timestamptz not null default now(),
  check ((proposal is null) = (proposal_status is null))
);

create index chat_messages_user_seq_idx on chat_messages (user_id, seq desc);

alter table chat_messages enable row level security;

-- Read-only for users: only the backend (service role) writes messages, so
-- nobody can hand-write a proposal through the anon key.
create policy "chat_messages_select_own" on chat_messages
  for select using (auth.uid() = user_id);
