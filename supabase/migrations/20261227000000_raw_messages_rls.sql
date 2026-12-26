-- raw_messages holds chat text and had no RLS. In Supabase a public table
-- without RLS is readable and writable by anyone holding the anon key, which
-- ships in the frontend. Only the backend's service role uses this table
-- (webhook intake), and the service role bypasses RLS, so enabling it with no
-- policies closes the table to everyone else without changing the backend.
alter table raw_messages enable row level security;
