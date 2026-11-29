-- Only the existing Hop owner can send account invitations.
create table if not exists public.hop_invite_admins (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
revoke all on public.hop_invite_admins from public, anon, authenticated;
alter table public.hop_invite_admins enable row level security;
insert into public.hop_invite_admins (owner_id)
select id from auth.users where lower(email) = 'bouchard6ril@gmail.com'
on conflict (owner_id) do nothing;
