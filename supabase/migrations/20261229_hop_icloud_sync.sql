create table public.hop_icloud_connections (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  apple_id text not null,
  password_ciphertext text not null,
  calendar_url text not null,
  updated_at timestamptz not null default now()
);
create table public.hop_icloud_items (
  owner_id uuid not null references auth.users(id) on delete cascade,
  hop_id text not null,
  object_url text not null,
  etag text not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, hop_id)
);
create unique index hop_icloud_items_url_unique on public.hop_icloud_items(owner_id, object_url);
alter table public.hop_icloud_connections enable row level security;
alter table public.hop_icloud_items enable row level security;
revoke all on public.hop_icloud_connections from public, anon, authenticated;
revoke all on public.hop_icloud_items from public, anon, authenticated;
