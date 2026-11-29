create table public.hop_google_items (
  owner_id uuid not null references auth.users(id) on delete cascade,
  hop_id text not null check (length(hop_id) between 1 and 100),
  google_type text check (google_type in ('event','task')),
  google_id text,
  state text not null default 'idle' check (state in ('idle','pending','uncertain')),
  request_id uuid,
  operation text,
  updated_at timestamptz not null default now(),
  primary key (owner_id, hop_id),
  check ((google_type is null) = (google_id is null))
);
alter table public.hop_google_items enable row level security;
revoke all on public.hop_google_items from public, anon, authenticated;
grant select, insert, update on public.hop_google_items to service_role;

create function public.hop_claim_google_item(p_owner uuid,p_hop_id text,p_request uuid,p_operation text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v public.hop_google_items%rowtype;
begin
  if length(p_hop_id) not between 1 and 100 or p_operation not in ('sync','remove') then
    raise exception 'invalid operation';
  end if;
  insert into public.hop_google_items(owner_id,hop_id)
  values(p_owner,p_hop_id) on conflict do nothing;
  select * into v from public.hop_google_items
  where owner_id=p_owner and hop_id=p_hop_id for update;
  if v.state='pending' and v.updated_at > now()-interval '90 seconds' then
    return jsonb_build_object('state','busy');
  end if;
  update public.hop_google_items set state='pending',request_id=p_request,
    operation=p_operation,updated_at=now()
  where owner_id=p_owner and hop_id=p_hop_id;
  return jsonb_build_object('state','claimed','previous_state',v.state,
    'google_type',v.google_type,'google_id',v.google_id);
end $$;
revoke all on function public.hop_claim_google_item(uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.hop_claim_google_item(uuid,text,uuid,text) to service_role;
