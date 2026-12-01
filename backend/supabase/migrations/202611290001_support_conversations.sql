-- PRYDER support conversations. The backend accesses this table with the service-role key only.
create table if not exists public.support_conversations (
  id text primary key,
  user_id text not null,
  updated_at timestamptz not null default now(),
  data jsonb not null
);

create index if not exists support_conversations_user_updated_idx
  on public.support_conversations (user_id, updated_at desc);

alter table public.support_conversations enable row level security;
-- Intentionally no anon/authenticated policies: mobile clients must use the authenticated PRYDER API.
-- The service-role key bypasses RLS and must remain server-side.
