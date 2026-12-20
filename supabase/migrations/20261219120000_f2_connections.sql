-- F2: connector management. One row per connected bot (Zalo for now, WhatsApp
-- later via the same shape). Linked groups live in a child table since a
-- connection can have up to 3 (CLAUDE.md architecture rule 2: every
-- user-owned table has user_id and RLS; the backend's service key bypasses
-- these policies and must filter by user_id itself regardless).

create table connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('zalo', 'whatsapp')),
  status text not null default 'pending_link' check (status in ('pending_link', 'connected', 'error')),
  error_reason text,
  -- AES-256-GCM ciphertext (apps/api/src/lib/crypto.ts), never returned by the API.
  encrypted_token text not null,
  bot_display_name text,
  -- Per-connection secret compared against X-Bot-Api-Secret-Token on every webhook call.
  webhook_secret text not null,
  linked_chat_id text,
  private_link_code_hash text,
  private_link_code_expires_at timestamptz,
  group_link_code_hash text,
  group_link_code_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index connections_user_id_idx on connections (user_id);

create table connection_groups (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references connections (id) on delete cascade,
  chat_id text not null,
  name text,
  linked_at timestamptz not null default now(),
  unique (connection_id, chat_id)
);

create index connection_groups_connection_id_idx on connection_groups (connection_id);

alter table connections enable row level security;
alter table connection_groups enable row level security;

create policy "connections_select_own" on connections
  for select using (auth.uid() = user_id);

create policy "connections_insert_own" on connections
  for insert with check (auth.uid() = user_id);

create policy "connections_update_own" on connections
  for update using (auth.uid() = user_id);

create policy "connections_delete_own" on connections
  for delete using (auth.uid() = user_id);

create policy "connection_groups_select_own" on connection_groups
  for select using (
    exists (
      select 1 from connections c
      where c.id = connection_groups.connection_id and c.user_id = auth.uid()
    )
  );

create policy "connection_groups_insert_own" on connection_groups
  for insert with check (
    exists (
      select 1 from connections c
      where c.id = connection_groups.connection_id and c.user_id = auth.uid()
    )
  );

create policy "connection_groups_delete_own" on connection_groups
  for delete using (
    exists (
      select 1 from connections c
      where c.id = connection_groups.connection_id and c.user_id = auth.uid()
    )
  );

create or replace function set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger connections_set_updated_at
  before update on connections
  for each row execute function set_updated_at();
