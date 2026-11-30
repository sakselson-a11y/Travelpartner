// Travelpartner – skickar påminnelser som pushnotiser.
//
// Anropas varje minut av pg_cron (travel_trigger_reminders) när något väntar.
// Kräver ingen inloggning: travel_claim_due_reminders() lämnar bara ut varje påminnelse
// en gång och bara i rätt tid, så ett extra anrop gör ingen skada.
//
// Använder samma VAPID-nycklar som Hundappen (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY i projektets
// Edge Function-hemligheter) men egna prenumerationer (travel_push_subscriptions).
//
// Hela funktionen ligger i en fil så att den kan klistras in i Supabase-dashboardens editor.
import webpush from 'npm:web-push@3.6.7'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const APP_URL = 'https://sakselson-a11y.github.io/Travelpartner/'

export interface DueReminder {
  household_id: string
  reminder_key: string
  due_at: string
  kind: 'checkin' | 'depart' | 'checkout' | 'pack'
  trip_id: string
  item: Record<string, unknown> | null
  trip: Record<string, unknown> | null
}

export interface PackInfo {
  members: { id: string; name: string }[]
  items: { ownerId: string | null; packed: boolean }[]
}

export interface Message {
  title: string
  body: string
  url: string
  tag: string
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

// "07:15" ur "2026-12-20T07:15"
const timeOf = (dt: string) => dt.slice(11, 16)

// 180 -> "3 timmar", 90 -> "1,5 timme", 45 -> "45 minuter"
export function durationText(minutes: number): string {
  if (minutes < 60) return `${minutes} minuter`
  const h = minutes / 60
  const n = Number.isInteger(h) ? String(h) : h.toFixed(1).replace('.', ',')
  return h === 1 ? '1 timme' : `${n} ${h < 2 ? 'timme' : 'timmar'}`
}

function bookingTitle(b: Record<string, unknown>): string {
  const route = [str(b.from), str(b.to)].filter(Boolean).join(' → ')
  return [str(b.title), route].filter(Boolean).join(' · ')
}

export function remindMinutes(b: Record<string, unknown>): number {
  const raw = str(b.remindMinutes) || String(b.remindMinutes ?? '')
  if (/^\d+$/.test(raw)) return Number(raw)
  return b.type === 'flyg' || b.type === 'farja' ? 180 : 0
}

export function buildMessage(r: DueReminder, pack?: PackInfo): Message {
  const item = r.item ?? {}
  const trip = r.trip ?? {}
  const tripName = str(trip.name) || 'resan'
  const code = str(item.code) ? ` · Kod ${str(item.code)}` : ''
  const tag = `travel-${r.reminder_key}`

  switch (r.kind) {
    case 'checkin': {
      return {
        title: '✈️ Dags att checka in',
        body: `${bookingTitle(item) || 'Flyget'} · avgång ${timeOf(str(item.start))}${code}`,
        url: `#/trip/${r.trip_id}/bokningar`,
        tag,
      }
    }
    case 'depart': {
      const mins = remindMinutes(item)
      const when = durationText(mins)
      const what = bookingTitle(item)
      const at = timeOf(str(item.start))
      if (item.type === 'flyg') {
        return {
          title: '🚗 Dags att åka mot flygplatsen',
          body: `${what || 'Flyget'} går ${at} (om ${when})${code}`,
          url: `#/trip/${r.trip_id}/bokningar`,
          tag,
        }
      }
      const noun = item.type === 'farja' ? '⛴️ Färjan' : '🚆 Tåget'
      return {
        title: `${noun} går om ${when}`,
        body: `${what ? `${what} · ` : ''}avgång ${at}${code}`,
        url: `#/trip/${r.trip_id}/bokningar`,
        tag,
      }
    }
    case 'checkout': {
      const place = (item.place ?? {}) as Record<string, unknown>
      const where = [str(item.hotel), str(place.name)].filter(Boolean).join(', ')
      return {
        title: `🏨 Utcheckning kl ${str(item.checkOutTime) || '11:00'}`,
        body: `${where || 'Boendet'} · om 2 timmar${code}`,
        url: `#/trip/${r.trip_id}/rutt`,
        tag,
      }
    }
    case 'pack': {
      const items = pack?.items ?? []
      const done = items.filter((i) => i.packed).length
      const travelers = Array.isArray(trip.travelers) ? (trip.travelers as string[]) : []
      const names = new Map((pack?.members ?? []).map((m) => [m.id, m.name]))
      const parts: string[] = []
      for (const id of travelers) {
        const own = items.filter((i) => i.ownerId === id)
        if (own.length) parts.push(`${names.get(id) ?? id} ${own.filter((i) => i.packed).length}/${own.length}`)
      }
      const shared = items.filter((i) => !i.ownerId)
      if (shared.length) parts.push(`Gemensamt ${shared.filter((i) => i.packed).length}/${shared.length}`)
      return {
        title: `🧳 Dags att packa – två dagar kvar till ${tripName}`,
        body: items.length
          ? `${done === items.length ? 'Allt packat! ' : ''}${parts.join(' · ')}`
          : 'Packlistan är tom – tryck för att fylla den',
        url: `#/trip/${r.trip_id}/packning`,
        tag,
      }
    }
  }
}

// ---------- Server ----------

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (legacy) return legacy
  const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')
  return keys.default ?? Object.values(keys)[0]
}

interface Sub {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  failure_count: number
}

async function packInfo(admin: SupabaseClient, r: DueReminder): Promise<PackInfo> {
  const { data } = await admin
    .from('travel_items')
    .select('kind, data')
    .eq('household_id', r.household_id)
    .eq('deleted', false)
    .or(`and(kind.eq.pack,trip_id.eq.${r.trip_id}),kind.eq.member`)
  const rows = (data ?? []) as { kind: string; data: Record<string, unknown> }[]
  return {
    members: rows.filter((x) => x.kind === 'member').map((x) => ({ id: str(x.data.id), name: str(x.data.name) })),
    items: rows
      .filter((x) => x.kind === 'pack')
      .map((x) => ({ ownerId: (x.data.ownerId as string | null) ?? null, packed: !!x.data.packed })),
  }
}

async function send(admin: SupabaseClient, subs: Sub[], msg: Message): Promise<number> {
  let sent = 0
  const payload = JSON.stringify({ ...msg, url: APP_URL + msg.url })
  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: 60 * 60, urgency: 'high' },
      )
      sent++
      await admin.from('travel_push_subscriptions')
        .update({ last_success_at: new Date().toISOString(), failure_count: 0 }).eq('id', sub.id)
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode
      console.error('push misslyckades', status, (err as Error).message)
      // 404/410: prenumerationen finns inte längre (appen borttagen, notiser avstängda).
      if (status === 404 || status === 410 || sub.failure_count >= 5) {
        await admin.from('travel_push_subscriptions').delete().eq('id', sub.id)
      } else {
        await admin.from('travel_push_subscriptions').update({ failure_count: sub.failure_count + 1 }).eq('id', sub.id)
      }
    }
  }))
  return sent
}

async function handle(): Promise<Response> {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  webpush.setVapidDetails(
    Deno.env.get('VAPID_SUBJECT') ?? APP_URL,
    Deno.env.get('VAPID_PUBLIC_KEY')!,
    Deno.env.get('VAPID_PRIVATE_KEY')!,
  )

  const { data: due, error } = await admin.rpc('travel_claim_due_reminders')
  if (error) {
    console.error('travel_claim_due_reminders', error)
    return Response.json({ error: 'db' }, { status: 500 })
  }
  const reminders = (due ?? []) as DueReminder[]
  let sent = 0
  for (const r of reminders) {
    // Fasta medlemmar i hushållet (hundvakter med slutdatum får inga resenotiser).
    const { data: members } = await admin.from('household_members')
      .select('user_id').eq('household_id', r.household_id).is('expires_at', null)
    const userIds = (members ?? []).map((m: { user_id: string }) => m.user_id)
    if (!userIds.length) continue
    const { data: subs } = await admin.from('travel_push_subscriptions')
      .select('id, endpoint, p256dh, auth, failure_count').in('user_id', userIds)
    if (!subs?.length) continue
    const msg = buildMessage(r, r.kind === 'pack' ? await packInfo(admin, r) : undefined)
    sent += await send(admin, subs as Sub[], msg)
  }
  return Response.json({ reminders: reminders.length, sent })
}

if (import.meta.main) {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok')
    try {
      return await handle()
    } catch (e) {
      console.error(e)
      return Response.json({ error: String(e) }, { status: 500 })
    }
  })
}
