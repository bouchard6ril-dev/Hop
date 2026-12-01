create unique index if not exists hop_google_items_google_unique
  on public.hop_google_items(owner_id,google_type,google_id) where google_id is not null;

create or replace function public.hop_import_google_task(p_owner uuid,p_google_id text,p_task jsonb)
returns text language plpgsql security definer set search_path=public as $$
declare pref public.hop_preferences%rowtype; new_id text;
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  select * into pref from public.hop_preferences where owner_id=p_owner for update;
  if not found then raise exception 'Hop preferences missing'; end if;
  select hop_id into new_id from public.hop_google_items
    where owner_id=p_owner and google_type='task' and google_id=p_google_id;
  if new_id is not null then return new_id; end if;
  new_id=(floor(extract(epoch from clock_timestamp())*1000)::bigint*1000+floor(random()*1000)::bigint)::text;
  while (pref.settings->'hopTasks') @> jsonb_build_array(jsonb_build_object('id',new_id::bigint)) loop
    new_id=(new_id::bigint+1)::text;
  end loop;
  update public.hop_preferences set settings=jsonb_set(pref.settings,'{hopTasks}',
    coalesce(pref.settings->'hopTasks','[]'::jsonb) || jsonb_build_array(p_task || jsonb_build_object('id',new_id::bigint)))
    where id=pref.id;
  insert into public.hop_google_items(owner_id,hop_id,google_type,google_id,state)
    values(p_owner,new_id,'task',p_google_id,'idle');
  return new_id;
end $$;
revoke all on function public.hop_import_google_task(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.hop_import_google_task(uuid,text,jsonb) to service_role;
