-- Travelpartner – resedata i samma Supabase-projekt som Hundappen.
--
-- Familjen = hushållet i Hundappen. Alla fasta medlemmar i hushållet ser och ändrar resorna.
-- Tillfälliga medlemmar (hundvakter med slutdatum) har INTE åtkomst.
-- Alla objekt heter travel_* så att Hundappens tabeller inte påverkas.
--
-- Kör hela filen en gång: Supabase → SQL Editor → New query → klistra in → Run.
-- Filen går att köra igen utan att något går förlorat.

-- All reseinformation som små poster (resa, bokning, hotell, packsak, väska, person …).
-- En rad per sak gör att två personer kan bocka av packlistan samtidigt utan att skriva över varandra.
create table if not exists public.travel_items (
  household_id uuid not null references public.households(id) on delete cascade,
  id text not null,                 -- t.ex. "pack:ab12cd34"
  kind text not null,               -- member, bagtype, trip, bag, booking, stop, pack, todo
  trip_id text,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (household_id, id)
);
create index if not exists travel_items_household_updated on public.travel_items (household_id, updated_at);

create or replace function public.travel_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

drop trigger if exists travel_items_touch on public.travel_items;
create trigger travel_items_touch before update on public.travel_items
  for each row execute function public.travel_touch_updated_at();

-- Fast medlem i hushållet (hundvakter med slutdatum räknas inte).
create or replace function public.travel_is_member(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members
    where household_id = hid and user_id = (select auth.uid()) and expires_at is null
  );
$$;
revoke execute on function public.travel_is_member(uuid) from public, anon;
grant execute on function public.travel_is_member(uuid) to authenticated;

alter table public.travel_items enable row level security;

drop policy if exists "travel_items: hushållet läser och skriver" on public.travel_items;
create policy "travel_items: hushållet läser och skriver" on public.travel_items
  for all to authenticated
  using (public.travel_is_member(household_id))
  with check (public.travel_is_member(household_id));

-- Realtid: ändringar syns direkt på de andra telefonerna.
do $$
begin
  alter publication supabase_realtime add table public.travel_items;
exception when duplicate_object then null;
end $$;
