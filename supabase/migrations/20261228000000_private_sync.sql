-- Data pulled in from Spotify, Goodreads and the calendar.
-- RLS is on with no policies: the public key in index.html cannot read or write
-- this table. Only the tracker-sync function (service role) can.
create table if not exists public.private_sync (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.private_sync enable row level security;
revoke all on public.private_sync from anon, authenticated;
grant select, insert, update, delete on public.private_sync to service_role;
