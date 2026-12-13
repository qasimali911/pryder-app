-- PRYDER public account-deletion request queue
-- Run this once in the Supabase SQL Editor for the project used by PRYDER.
create table if not exists public.account_deletion_requests (
  id uuid primary key,
  account_email text not null,
  phone text not null,
  account_role text not null default 'unknown' check (account_role in ('rider', 'driver', 'unknown')),
  status text not null default 'pending' check (status in ('pending', 'verified', 'processing', 'completed', 'rejected')),
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  admin_notes text
);

alter table public.account_deletion_requests enable row level security;
-- Do not add anon/authenticated policies: public users must submit only through the backend.
-- The backend Supabase service-role client performs inserts and bypasses RLS.
