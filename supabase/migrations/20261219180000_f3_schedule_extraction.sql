-- F3: Zalo message intake and schedule extraction.

-- CLAUDE.md architecture rule 4: a unique key on connection + message ID
-- makes a retried or duplicate-delivered webhook a no-op. No RLS: this
-- table is never read or written on behalf of a user, only by the backend
-- service role from the webhook handler.
create table raw_messages (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references connections (id) on delete cascade,
  zalo_message_id text not null,
  chat_id text not null,
  text text not null,
  created_at timestamptz not null default now(),
  unique (connection_id, zalo_message_id)
);

-- user_id + RLS per architecture rule 2; the backend's service key bypasses
-- these policies and must filter by user_id itself regardless. source
-- columns (connection_id, group_id, sender_chat_id) are what let rule 9 be
-- enforced: a group message may only create or change items with a matching
-- group_id, never another source's items.
create table schedule_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid not null references connections (id) on delete cascade,
  group_id uuid references connection_groups (id) on delete set null,
  sender_chat_id text not null,
  title text not null,
  type text not null check (type in ('class', 'exam', 'meeting', 'presentation', 'other')),
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  start timestamptz not null,
  "end" timestamptz not null,
  location text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index schedule_items_user_id_idx on schedule_items (user_id);
create index schedule_items_scope_idx on schedule_items (connection_id, group_id);

alter table schedule_items enable row level security;

create policy "schedule_items_select_own" on schedule_items
  for select using (auth.uid() = user_id);

create policy "schedule_items_insert_own" on schedule_items
  for insert with check (auth.uid() = user_id);

create policy "schedule_items_update_own" on schedule_items
  for update using (auth.uid() = user_id);

create policy "schedule_items_delete_own" on schedule_items
  for delete using (auth.uid() = user_id);

create trigger schedule_items_set_updated_at
  before update on schedule_items
  for each row execute function set_updated_at();

-- Holds the "assistant asks rather than guesses" cases (F3 criteria) until
-- F5/F8 build the actual answer flow. user_id + RLS for the same reason as
-- schedule_items.
create table pending_questions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid not null references connections (id) on delete cascade,
  group_id uuid references connection_groups (id) on delete set null,
  raw_text text not null,
  reason text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index pending_questions_user_id_idx on pending_questions (user_id);

alter table pending_questions enable row level security;

create policy "pending_questions_select_own" on pending_questions
  for select using (auth.uid() = user_id);

create policy "pending_questions_insert_own" on pending_questions
  for insert with check (auth.uid() = user_id);

create policy "pending_questions_update_own" on pending_questions
  for update using (auth.uid() = user_id);

create policy "pending_questions_delete_own" on pending_questions
  for delete using (auth.uid() = user_id);
