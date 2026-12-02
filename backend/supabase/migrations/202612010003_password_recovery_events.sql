-- Audit trail for successful password resets. OTPs and plaintext passwords are never stored.
create table if not exists public.password_recovery_events (
  id uuid primary key,
  user_id text not null references public.app_users(id) on delete cascade,
  event_type text not null check (event_type = 'password_reset_completed'),
  created_at timestamptz not null default now()
);

create index if not exists password_recovery_events_user_created_idx
  on public.password_recovery_events (user_id, created_at desc);

alter table public.password_recovery_events enable row level security;
-- Backend uses the Supabase service-role key; clients receive no direct table access.
