-- Travelpartner – databas för synk mellan familjens telefoner.
-- Kör hela filen en gång i Supabase: SQL Editor → New query → klistra in → Run.

-- En familj (resesällskap). Man går med via en kod.
create table if not exists public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Familjen',
  join_code text not null unique default upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
  created_at timestamptz not null default now()
);

create table if not exists public.family_members (
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (family_id, user_id)
);

-- All reseinformation som små poster (resa, bokning, hotell, packsak, väska, person …).
-- En rad per sak gör att två personer kan bocka av packlistan samtidigt utan att skriva över varandra.
create table if not exists public.items (
  family_id uuid not null references public.families(id) on delete cascade,
  id text not null,                 -- t.ex. "pack:ab12cd34"
  kind text not null,               -- member, bagtype, trip, bag, booking, stop, pack, todo
  trip_id text,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (family_id, id)
);
create index if not exists items_family_updated on public.items (family_id, updated_at);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items
  for each row execute function public.touch_updated_at();

-- Säkerhet: man ser och ändrar bara sin egen familjs data.
create or replace function public.is_family_member(fid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from family_members where family_id = fid and user_id = auth.uid());
$$;

alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.items enable row level security;

drop policy if exists "families: medlemmar läser" on public.families;
create policy "families: medlemmar läser" on public.families
  for select to authenticated using (public.is_family_member(id));

drop policy if exists "families: medlemmar ändrar namn" on public.families;
create policy "families: medlemmar ändrar namn" on public.families
  for update to authenticated using (public.is_family_member(id)) with check (public.is_family_member(id));

drop policy if exists "family_members: läs egna familjen" on public.family_members;
create policy "family_members: läs egna familjen" on public.family_members
  for select to authenticated using (user_id = auth.uid() or public.is_family_member(family_id));

drop policy if exists "family_members: lämna familjen" on public.family_members;
create policy "family_members: lämna familjen" on public.family_members
  for delete to authenticated using (user_id = auth.uid());

drop policy if exists "items: familjen läser och skriver" on public.items;
create policy "items: familjen läser och skriver" on public.items
  for all to authenticated
  using (public.is_family_member(family_id))
  with check (public.is_family_member(family_id));

-- Skapa familj / gå med via kod.
create or replace function public.create_family(family_name text default 'Familjen')
returns public.families
language plpgsql security definer set search_path = public as $$
declare f families;
begin
  if auth.uid() is null then raise exception 'Inte inloggad'; end if;
  insert into families (name) values (coalesce(nullif(trim(family_name), ''), 'Familjen')) returning * into f;
  insert into family_members (family_id, user_id) values (f.id, auth.uid());
  return f;
end $$;

create or replace function public.join_family(code text)
returns public.families
language plpgsql security definer set search_path = public as $$
declare f families;
begin
  if auth.uid() is null then raise exception 'Inte inloggad'; end if;
  select * into f from families where join_code = upper(trim(code));
  if f.id is null then raise exception 'Hittade ingen familj med den koden'; end if;
  insert into family_members (family_id, user_id) values (f.id, auth.uid()) on conflict do nothing;
  return f;
end $$;

revoke all on function public.create_family(text) from public, anon;
revoke all on function public.join_family(text) from public, anon;
grant execute on function public.create_family(text) to authenticated;
grant execute on function public.join_family(text) to authenticated;

-- Realtid: ändringar syns direkt på de andra telefonerna.
do $$
begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null;
end $$;
