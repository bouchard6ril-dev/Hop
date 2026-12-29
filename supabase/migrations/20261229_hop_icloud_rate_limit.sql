create table public.hop_icloud_auth_attempts (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  window_started timestamptz not null default now(),
  attempts integer not null default 0
);
alter table public.hop_icloud_auth_attempts enable row level security;
revoke all on public.hop_icloud_auth_attempts from public, anon, authenticated;