-- Travelpartner – påminnelser som pushnotiser.
-- Kräver att schema.sql redan är körd. Kör hela filen en gång i SQL Editor (går att köra igen).
--
--   ✈️  "Dags att checka in"            24 h före flyg
--   🚗  "Dags att åka mot flygplatsen"  X h före flyg (väljs per bokning, förval 3 h)
--   ⛴️  "Färjan går om 3 timmar"        X h före färja (förval 3 h), även tåg om man vill
--   🏨  "Utcheckning kl 11"             2 h före utcheckning
--   🧳  "Dags att packa"                 kl 18 två dagar före avresa, med hur mycket som är packat
--
-- Tiderna i appen är lokala ("07:15") och räknas om med bokningens/hotellets tidszon,
-- annars hushållets tidszon (Europe/Stockholm).

-- Telefoner som vill ha påminnelser (separat från Hundappens notiser).
create table if not exists public.travel_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count int not null default 0
);
create index if not exists travel_push_subscriptions_user on public.travel_push_subscriptions (user_id);
alter table public.travel_push_subscriptions enable row level security;

drop policy if exists "travel_push: egna telefoner" on public.travel_push_subscriptions;
create policy "travel_push: egna telefoner" on public.travel_push_subscriptions
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Vilka påminnelser som redan skickats (bara servern läser/skriver).
create table if not exists public.travel_reminder_log (
  household_id uuid not null references public.households(id) on delete cascade,
  reminder_key text not null,
  due_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (household_id, reminder_key)
);
alter table public.travel_reminder_log enable row level security;

-- Giltig tidszon eller reserv.
create or replace function public.travel_tz(tz text, fallback text) returns text
language sql stable set search_path = '' as $$
  select case when tz is not null and exists (select 1 from pg_catalog.pg_timezone_names where name = tz)
    then tz else fallback end;
$$;

-- Alla påminnelser som ska skickas nu (förfallna de senaste 20 minuterna, inte redan skickade).
-- Nyckeln innehåller tidpunkten: flyttas en bokning skickas påminnelsen på nytt.
create or replace function public.travel_due_reminders()
returns table (household_id uuid, reminder_key text, due_at timestamptz, kind text, trip_id text, item jsonb, trip jsonb)
language sql stable security definer set search_path = '' as $$
  with trips as (
    select i.household_id, i.id as key, i.data, coalesce(h.time_zone, 'Europe/Stockholm') as home_tz
    from public.travel_items i
    join public.households h on h.id = i.household_id
    where i.kind = 'trip' and not i.deleted
  ),
  bookings as (
    select b.household_id, b.id as key, b.trip_id, b.data, t.data as trip,
           public.travel_tz(b.data->>'tz', t.home_tz) as tz,
           coalesce(nullif(b.data->>'remindMinutes', ''),
                    case b.data->>'type' when 'flyg' then '180' when 'farja' then '180' else '0' end) as remind
    from public.travel_items b
    join trips t on t.household_id = b.household_id and t.data->>'id' = b.trip_id
    where b.kind = 'booking' and not b.deleted
      and b.data->>'start' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
  ),
  stops as (
    select s.household_id, s.id as key, s.trip_id, s.data, t.data as trip,
           public.travel_tz(s.data->'place'->>'timezone', t.home_tz) as tz,
           coalesce(nullif(s.data->>'checkOutTime', ''), '11:00') as out_time
    from public.travel_items s
    join trips t on t.household_id = s.household_id and t.data->>'id' = s.trip_id
    where s.kind = 'stop' and not s.deleted
      and s.data->>'checkOut' ~ '^\d{4}-\d{2}-\d{2}$'
  ),
  candidates as (
    select household_id, 'checkin:' || key as k,
           (left(data->>'start', 16)::timestamp at time zone tz) - interval '24 hours' as due,
           'checkin' as kind, trip_id, data, trip
    from bookings where data->>'type' = 'flyg'
    union all
    select household_id, 'depart:' || key,
           (left(data->>'start', 16)::timestamp at time zone tz) - make_interval(mins => remind::int),
           'depart', trip_id, data, trip
    from bookings
    where data->>'type' in ('flyg', 'farja', 'tag') and remind ~ '^\d{1,4}$' and remind::int > 0
    union all
    select household_id, 'checkout:' || key,
           ((data->>'checkOut') || ' ' || out_time)::timestamp at time zone tz - interval '2 hours',
           'checkout', trip_id, data || jsonb_build_object('checkOutTime', out_time), trip
    from stops where out_time ~ '^\d{2}:\d{2}$'
    union all
    select household_id, 'pack:' || key,
           ((data->>'start') || ' 18:00')::timestamp at time zone home_tz - interval '2 days',
           'pack', data->>'id', null::jsonb, data
    from trips where data->>'start' ~ '^\d{4}-\d{2}-\d{2}$'
  )
  select c.household_id, c.k || '@' || extract(epoch from c.due)::bigint, c.due, c.kind, c.trip_id, c.data, c.trip
  from candidates c
  where c.due <= now() and c.due > now() - interval '20 minutes'
    and not exists (
      select 1 from public.travel_reminder_log l
      where l.household_id = c.household_id and l.reminder_key = c.k || '@' || extract(epoch from c.due)::bigint
    );
$$;

-- Lämnar ut varje påminnelse exakt en gång (även om funktionen anropas två gånger samtidigt).
create or replace function public.travel_claim_due_reminders()
returns table (household_id uuid, reminder_key text, due_at timestamptz, kind text, trip_id text, item jsonb, trip jsonb)
language sql volatile security definer set search_path = '' as $$
  with due as (select * from public.travel_due_reminders()),
  ins as (
    insert into public.travel_reminder_log (household_id, reminder_key, due_at)
    select d.household_id, d.reminder_key, d.due_at from due d
    on conflict do nothing
    returning travel_reminder_log.household_id, travel_reminder_log.reminder_key
  )
  select due.* from due
  join ins on ins.household_id = due.household_id and ins.reminder_key = due.reminder_key;
$$;

-- Anropar Edge Function travel-reminders, men bara när något väntar.
create or replace function public.travel_trigger_reminders() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.travel_due_reminders()) then
    perform net.http_post(
      url := 'https://glkphbxspzhwhdveiori.supabase.co/functions/v1/travel-reminders',
      body := '{}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 10000
    );
  end if;
end $$;

create or replace function public.travel_cleanup_reminder_log() returns void
language sql security definer set search_path = '' as $$
  delete from public.travel_reminder_log where due_at < now() - interval '30 days';
$$;

revoke execute on function public.travel_due_reminders() from public, anon, authenticated;
revoke execute on function public.travel_claim_due_reminders() from public, anon, authenticated;
revoke execute on function public.travel_trigger_reminders() from public, anon, authenticated;
revoke execute on function public.travel_cleanup_reminder_log() from public, anon, authenticated;
grant execute on function public.travel_claim_due_reminders() to service_role;

-- Varje minut, som Hundappens påminnelser.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('travel-reminders', '* * * * *', 'select public.travel_trigger_reminders()');
    perform cron.schedule('travel-cleanup-reminder-log', '23 3 * * *', 'select public.travel_cleanup_reminder_log()');
  end if;
end $$;
