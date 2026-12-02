-- Email addresses are unique across rider and driver accounts.
-- Older accounts without an email remain valid until their email is updated.
create unique index if not exists app_users_email_unique_idx
  on public.app_users (lower(data->>'email'))
  where coalesce(data->>'email', '') <> '';
