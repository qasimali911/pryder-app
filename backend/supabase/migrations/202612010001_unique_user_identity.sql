-- Prevent duplicate rider/driver accounts even when two registration requests arrive concurrently.
-- CNIC values are normalized to 13 digits by the API before being stored in data.
create unique index if not exists app_users_unique_phone
  on public.app_users ((data ->> 'phone'))
  where data ->> 'phone' is not null;

create unique index if not exists app_users_unique_cnic
  on public.app_users ((data ->> 'cnicNumber'))
  where data ->> 'cnicNumber' is not null;
