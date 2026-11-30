import { assertEquals } from 'jsr:@std/assert@1'
import { buildMessage, durationText, type DueReminder } from './index.ts'

const base: DueReminder = {
  household_id: 'h', reminder_key: 'k@1', due_at: '2026-12-19T06:15:00Z', kind: 'checkin', trip_id: 't1',
  item: { type: 'flyg', title: 'SK 1415', from: 'ARN', to: 'GVA', start: '2026-12-20T07:15', code: 'X7K2PQ' },
  trip: { id: 't1', name: 'Jul i Alperna', travelers: ['sven', 'emma', 'ester', 'lykke'] },
}

Deno.test('incheckning', () => {
  assertEquals(buildMessage(base), {
    title: '✈️ Dags att checka in',
    body: 'SK 1415 · ARN → GVA · avgång 07:15 · Kod X7K2PQ',
    url: '#/trip/t1/bokningar',
    tag: 'travel-k@1',
  })
})

Deno.test('åk mot flygplatsen, förval 3 h', () => {
  const m = buildMessage({ ...base, kind: 'depart' })
  assertEquals(m.title, '🚗 Dags att åka mot flygplatsen')
  assertEquals(m.body, 'SK 1415 · ARN → GVA går 07:15 (om 3 timmar) · Kod X7K2PQ')
})

Deno.test('färja med egen tid', () => {
  const m = buildMessage({ ...base, kind: 'depart', item: { type: 'farja', title: 'Stena Line', from: 'Göteborg', to: 'Kiel', start: '2026-12-19T18:45', remindMinutes: '90' } })
  assertEquals(m.title, '⛴️ Färjan går om 1,5 timme')
  assertEquals(m.body, 'Stena Line · Göteborg → Kiel · avgång 18:45')
})

Deno.test('utcheckning', () => {
  const m = buildMessage({ ...base, kind: 'checkout', item: { hotel: 'Ibis Centre', place: { name: 'Lyon' }, checkOutTime: '11:00', code: 'LY88Z' } })
  assertEquals(m.title, '🏨 Utcheckning kl 11:00')
  assertEquals(m.body, 'Ibis Centre, Lyon · om 2 timmar · Kod LY88Z')
  assertEquals(m.url, '#/trip/t1/rutt')
})

Deno.test('packa med status per person', () => {
  const m = buildMessage({ ...base, kind: 'pack', item: null }, {
    members: [{ id: 'sven', name: 'Sven' }, { id: 'emma', name: 'Emma' }, { id: 'ester', name: 'Ester' }, { id: 'lykke', name: 'Lykke' }],
    items: [
      { ownerId: 'sven', packed: true }, { ownerId: 'sven', packed: false },
      { ownerId: 'emma', packed: true }, { ownerId: 'ester', packed: false },
      { ownerId: null, packed: true }, { ownerId: null, packed: false }, { ownerId: null, packed: false },
    ],
  })
  assertEquals(m.title, '🧳 Dags att packa – två dagar kvar till Jul i Alperna')
  assertEquals(m.body, 'Sven 1/2 · Emma 1/1 · Ester 0/1 · Gemensamt 1/3')
})

Deno.test('tom packlista', () => {
  assertEquals(buildMessage({ ...base, kind: 'pack' }, { members: [], items: [] }).body, 'Packlistan är tom – tryck för att fylla den')
})

Deno.test('tidstexter', () => {
  assertEquals([durationText(45), durationText(60), durationText(90), durationText(120), durationText(150)],
    ['45 minuter', '1 timme', '1,5 timme', '2 timmar', '2,5 timmar'])
})
