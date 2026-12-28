create table if not exists public.hop_catalog_members (
  owner_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner_id, member_id)
);
create index if not exists hop_catalog_members_member_idx on public.hop_catalog_members(member_id);

create table if not exists public.hop_shared_catalog (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  organizations jsonb not null default '[]'::jsonb check (jsonb_typeof(organizations) = 'array'),
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);
alter table public.hop_catalog_members enable row level security;
alter table public.hop_shared_catalog enable row level security;
revoke all on public.hop_catalog_members from anon, authenticated;
revoke all on public.hop_shared_catalog from anon, authenticated;
grant select on public.hop_catalog_members, public.hop_shared_catalog to authenticated;

create policy "Members can see own catalog membership"
on public.hop_catalog_members for select to authenticated
using (member_id = (select auth.uid()) or owner_id = (select auth.uid()));
create policy "Owners and members can read shared catalog"
on public.hop_shared_catalog for select to authenticated
using (owner_id = (select auth.uid()) or exists (
  select 1 from public.hop_catalog_members m
  where m.owner_id = hop_shared_catalog.owner_id and m.member_id = (select auth.uid())
));

create or replace function public.hop_publish_catalog()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare catalog jsonb;
begin
  if not exists (select 1 from public.hop_invite_admins where owner_id = new.owner_id) then return new; end if;
  catalog := new.settings #> '{hopPreferences,organizations}';
  if jsonb_typeof(catalog) <> 'array' then return new; end if;
  insert into public.hop_shared_catalog(owner_id, organizations)
  values (new.owner_id, catalog)
  on conflict (owner_id) do update
    set organizations = excluded.organizations,
        revision = public.hop_shared_catalog.revision + 1,
        updated_at = now()
    where public.hop_shared_catalog.organizations is distinct from excluded.organizations;
  return new;
end;
$$;
revoke all on function public.hop_publish_catalog() from public, anon, authenticated;
create trigger hop_publish_catalog_after_preferences
after insert or update of settings on public.hop_preferences
for each row execute function public.hop_publish_catalog();

insert into public.hop_shared_catalog(owner_id, organizations)
select p.owner_id, p.settings #> '{hopPreferences,organizations}'
from public.hop_preferences p join public.hop_invite_admins a on a.owner_id = p.owner_id
where jsonb_typeof(p.settings #> '{hopPreferences,organizations}') = 'array'
on conflict (owner_id) do nothing;

insert into public.hop_catalog_members(owner_id, member_id)
select a.owner_id, p.owner_id
from public.hop_invite_admins a
join public.hop_preferences p on p.owner_id <> a.owner_id
join auth.users u on u.id = p.owner_id and u.invited_at is not null
on conflict do nothing;