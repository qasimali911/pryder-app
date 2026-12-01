-- Private storage for driver KYC documents. No public read policies are created.
-- The Node.js backend accesses this bucket with the server-only Supabase service-role key.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pryder-driver-kyc',
  'pryder-driver-kyc',
  false,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = false,
  file_size_limit = 2097152,
  allowed_mime_types = excluded.allowed_mime_types;
