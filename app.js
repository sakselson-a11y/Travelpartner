/* Travelpartner – familjens reseplanerare.
 * Ren JavaScript utan byggsteg. All data sparas lokalt i webbläsaren (localStorage)
 * och kan exporteras/importeras som JSON för att dela mellan familjens telefoner.
 * Väder och geokodning: Open-Meteo (gratis, ingen API-nyckel).
 */
'use strict';

// ---------- Hjälpfunktioner ----------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDate(new Date());
const parseDate = (iso) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (iso, n) => { const d = parseDate(iso); d.setDate(d.getDate() + n); return isoDate(d); };
const diffDays = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000);
const minStr = (a, b) => (a < b ? a : b);
const maxStr = (a, b) => (a > b ? a : b);

const fmtDate = (iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  iso ? parseDate(iso).toLocaleDateString('sv-SE', opts) : '';
const fmtTime = (dt) => (dt && dt.length > 10 ? dt.slice(11, 16) : '');
const fmtRange = (a, b) => {
  if (!a) return 'Datum saknas';
  if (!b || a === b) return fmtDate(a, { day: 'numeric', month: 'short', year: 'numeric' });
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${fmtDate(a, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} – ${fmtDate(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 1800);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast(`Kopierat: ${text}`); }
  catch { prompt('Kopiera:', text); }
}

function haversineKm(a, b) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ---------- Data ----------
const STORE_KEY = 'travelpartner.v1';
const COLORS = ['#1f5fd1', '#d14b8f', '#1d8a4e', '#d68a00', '#7a4fd1', '#0e8fa3'];

const BOOKING_TYPES = {
  flyg: { icon: '✈️', label: 'Flyg' },
  tag: { icon: '🚆', label: 'Tåg' },
  farja: { icon: '⛴️', label: 'Färja' },
  hyrbil: { icon: '🚗', label: 'Hyrbil' },
  transfer: { icon: '🚕', label: 'Transfer/taxi' },
  parkering: { icon: '🅿️', label: 'Parkering' },
  aktivitet: { icon: '🎟️', label: 'Aktivitet/biljett' },
  restaurang: { icon: '🍽️', label: 'Restaurang' },
  forsakring: { icon: '🛡️', label: 'Försäkring' },
  ovrigt: { icon: '📌', label: 'Övrigt' },
};

const MODES = {
  flyg: '✈️ Flyg',
  bil: '🚗 Bil',
  tag: '🚆 Tåg',
  blandat: '🔀 Blandat',
};

function defaultState() {
  return {
    version: 1,
    members: [
      { id: 'sven', name: 'Sven', color: COLORS[0], passportExpiry: '' },
      { id: 'emma', name: 'Emma', color: COLORS[1], passportExpiry: '' },
      { id: 'ester', name: 'Ester', color: COLORS[2], passportExpiry: '' },
      { id: 'lykke', name: 'Lykke', color: COLORS[3], passportExpiry: '' },
    ],
    bagTypes: [
      { id: 'stor', name: 'Stor gemensam väska', icon: '🧳', shared: true, note: 'Incheckad' },
      { id: 'polis', name: 'Polisväska', icon: '💼', shared: false, note: 'Handbagage' },
      { id: 'kabin', name: 'Kabinväska', icon: '🛄', shared: false, note: 'Handbagage' },
      { id: 'ryggsack', name: 'Ryggsäck', icon: '🎒', shared: false, note: 'Under sätet' },
      { id: 'necessar', name: 'Gemensam necessär', icon: '🧴', shared: true, note: '' },
      { id: 'kylvaska', name: 'Kylväska', icon: '🧊', shared: true, note: 'Bra i bilen' },
    ],
    trips: [],
  };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && Array.isArray(s.trips) && Array.isArray(s.members)) return s;
    }
  } catch (e) { console.warn('Kunde inte läsa sparad data', e); }
  return defaultState();
}

// Spara lokalt (utan att synka) – används när ändringar kommer från molnet.
function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('Kunde inte spara – är lagringen full?'); console.error(e); }
}

// Spara lokalt och skicka ändringen till de andra telefonerna.
function save() {
  persist();
  Sync.changed();
}

const member = (id) => state.members.find((m) => m.id === id);
const bagType = (id) => state.bagTypes.find((b) => b.id === id);
const getTrip = (id) => state.trips.find((t) => t.id === id);

function tripLength(t) {
  if (!t.start || !t.end) return null;
  const nights = diffDays(t.start, t.end);
  return { days: nights + 1, nights };
}

function tripStatus(t) {
  const now = today();
  if (!t.start) return { kind: 'plan', text: 'Planeras' };
  if (now < t.start) {
    const d = diffDays(now, t.start);
    return { kind: 'upcoming', text: d === 1 ? 'Imorgon!' : `Om ${d} dagar` };
  }
  if (!t.end || now <= t.end) {
    const day = diffDays(t.start, now) + 1;
    const len = tripLength(t);
    return { kind: 'now', text: len ? `Pågår – dag ${day} av ${len.days}` : 'Pågår' };
  }
  return { kind: 'past', text: 'Avslutad' };
}

function bagLabel(trip, bag) {
  const type = bagType(bag.typeId);
  const owner = bag.ownerId ? member(bag.ownerId)?.name : null;
  return `${type?.icon || '👜'} ${bag.name}${owner ? ` (${owner})` : ''}`;
}

function defaultBagFor(trip, ownerId) {
  if (ownerId) {
    const own = trip.bags.find((b) => b.ownerId === ownerId);
    if (own) return own.id;
    return null;
  }
  const shared = trip.bags.find((b) => !b.ownerId);
  return shared ? shared.id : null;
}

// Väskor per ägare: spec = { [ownerId | SHARED]: { [typeId]: antal } }.
// Befintliga väskor behålls (så packade saker ligger kvar), överskott tas bort.
const SHARED = '_shared';

function bagSpecFromTrip(trip) {
  const spec = {};
  for (const b of trip.bags) {
    const k = b.ownerId || SHARED;
    spec[k] = spec[k] || {};
    spec[k][b.typeId] = (spec[k][b.typeId] || 0) + 1;
  }
  return spec;
}

function setBags(trip, spec) {
  const keep = [];
  const removed = new Set(trip.bags.map((b) => b.id));
  const owners = [SHARED, ...trip.travelers];
  for (const owner of owners) {
    const ownerId = owner === SHARED ? null : owner;
    for (const type of state.bagTypes) {
      const want = spec[owner]?.[type.id] || 0;
      const existing = trip.bags.filter((b) => (b.ownerId || null) === ownerId && b.typeId === type.id);
      for (let i = 0; i < want; i++) {
        const bag = existing[i] || { id: uid(), typeId: type.id, ownerId };
        bag.name = want > 1 ? `${type.name} ${i + 1}` : type.name;
        removed.delete(bag.id);
        keep.push(bag);
      }
    }
  }
  trip.bags = keep;
  trip.packing.forEach((it) => { if (removed.has(it.bagId)) it.bagId = null; });
}

// Förval när man väljer färdsätt – går att ändra i nästa steg.
function defaultBagSpec(mode, travelers) {
  const has = (id) => !!bagType(id);
  const spec = { [SHARED]: {} };
  const shared = { flyg: ['stor'], bil: ['stor', 'kylvaska'], tag: [], blandat: ['stor'] }[mode] || [];
  const personal = { flyg: 'polis', bil: null, tag: 'polis', blandat: 'polis' }[mode];
  shared.filter(has).forEach((id) => { spec[SHARED][id] = 1; });
  travelers.forEach((m) => { spec[m] = personal && has(personal) ? { [personal]: 1 } : {}; });
  return spec;
}

// ---------- Väder (Open-Meteo) ----------
const WMO = (code) => {
  if (code == null) return '🌡️';
  if (code === 0) return '☀️';
  if (code <= 2) return '🌤️';
  if (code === 3) return '☁️';
  if (code <= 48) return '🌫️';
  if (code <= 57) return '🌦️';
  if (code <= 67) return '🌧️';
  if (code <= 77) return '🌨️';
  if (code <= 82) return '🌧️';
  if (code <= 86) return '🌨️';
  return '⛈️';
};

async function geocode(q) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=sv&format=json`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Platssökning misslyckades');
  const j = await r.json();
  return (j.results || []).map((x) => ({
    name: x.name,
    region: [x.admin1, x.country].filter(Boolean).join(', '),
    country: x.country || '',
    lat: x.latitude,
    lon: x.longitude,
    timezone: x.timezone || '',
  }));
}

function shiftYear(iso, delta) {
  const y = Number(iso.slice(0, 4)) + delta;
  let rest = iso.slice(4);
  if (rest === '-02-29') rest = '-02-28';
  return `${y}${rest}`;
}

const wxMemory = new Map();

/** Hämtar väder för en plats och ett datumintervall.
 *  - Inom 16 dagar: prognos.
 *  - Längre fram: "normalväder" = snitt av samma datum de senaste 3 åren.
 *  - Passerat: faktiskt väder.
 */
async function getWeather(place, start, end) {
  if (!place || !start) return null;
  end = end && end >= start ? end : start;
  if (diffDays(start, end) > 30) end = addDays(start, 30);
  const key = `${place.lat.toFixed(2)},${place.lon.toFixed(2)},${start},${end}`;
  const cached = wxMemory.get(key) || readWxCache(key);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < (cached.kind === 'prognos' ? 3 * 3600e3 : 30 * 86400e3)) return cached;

  const t = today();
  const horizon = addDays(t, 15);
  const loc = `latitude=${place.lat}&longitude=${place.lon}&timezone=auto`;
  let result;

  if (start <= horizon && end >= t) {
    const s = maxStr(start, t), e = minStr(end, horizon);
    const url = `https://api.open-meteo.com/v1/forecast?${loc}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max&start_date=${s}&end_date=${e}`;
    const j = await (await fetch(url)).json();
    const d = j.daily || {};
    const days = (d.time || []).map((date, i) => ({
      date, code: d.weather_code?.[i], max: d.temperature_2m_max?.[i], min: d.temperature_2m_min?.[i],
      precip: d.precipitation_sum?.[i], prob: d.precipitation_probability_max?.[i],
    }));
    result = { kind: 'prognos', ...summarize(days), days, partial: s !== start || e !== end };
  } else {
    const years = end < t ? [0] : [1, 2, 3];
    const all = await Promise.all(years.map(async (dy) => {
      const s = shiftYear(start, -dy), e = shiftYear(end, -dy);
      const url = `https://archive-api.open-meteo.com/v1/archive?${loc}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum&start_date=${s}&end_date=${e}`;
      const j = await (await fetch(url)).json();
      const d = j.daily || {};
      return (d.time || []).map((date, i) => ({
        date, code: d.weather_code?.[i], max: d.temperature_2m_max?.[i], min: d.temperature_2m_min?.[i], precip: d.precipitation_sum?.[i],
      }));
    }));
    const days = all.flat().filter((x) => x.max != null);
    result = { kind: end < t ? 'utfall' : 'normal', ...summarize(days), years: years.length, days: end < t ? days : [] };
  }
  result.fetchedAt = now;
  wxMemory.set(key, result);
  writeWxCache(key, result);
  return result;
}

function summarize(days) {
  const ok = days.filter((d) => d.max != null && d.min != null);
  if (!ok.length) return { n: 0 };
  const avg = (arr) => Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;
  return {
    n: ok.length,
    avgMax: avg(ok.map((d) => d.max)),
    avgMin: avg(ok.map((d) => d.min)),
    hi: Math.max(...ok.map((d) => d.max)),
    lo: Math.min(...ok.map((d) => d.min)),
    rainShare: ok.filter((d) => (d.precip || 0) >= 1).length / ok.length,
  };
}

function readWxCache(key) {
  try { return JSON.parse(localStorage.getItem('travelpartner.wx') || '{}')[key] || null; } catch { return null; }
}
function writeWxCache(key, val) {
  try {
    const all = JSON.parse(localStorage.getItem('travelpartner.wx') || '{}');
    all[key] = val;
    const keys = Object.keys(all);
    if (keys.length > 60) keys.slice(0, keys.length - 60).forEach((k) => delete all[k]);
    localStorage.setItem('travelpartner.wx', JSON.stringify(all));
  } catch { /* cache är valfri */ }
}

function wxHtml(w) {
  if (!w || !w.n) return '<span class="muted">Ingen väderdata för perioden.</span>';
  const label = { prognos: 'Prognos', normal: `Normalväder (snitt ${w.years} år)`, utfall: 'Så blev vädret' }[w.kind];
  const rain = Math.round(w.rainShare * 100);
  let html = `<div><strong>${label}:</strong> ${Math.round(w.avgMin)}° – ${Math.round(w.avgMax)}° i snitt · regn ${rain}% av dagarna</div>`;
  html += `<div class="muted small">Lägst ${Math.round(w.lo)}°, högst ${Math.round(w.hi)}°${w.partial ? ' · prognosen täcker inte hela perioden än' : ''}</div>`;
  if (w.kind === 'prognos' && w.days?.length) {
    html += `<div class="wx-days">${w.days.map((d) => `
      <div class="wx-day"><div>${esc(fmtDate(d.date, { weekday: 'short' }))}</div>
      <div class="e">${WMO(d.code)}</div><div><strong>${Math.round(d.max)}°</strong> ${Math.round(d.min)}°</div>
      ${d.prob != null ? `<div class="muted">${d.prob}%</div>` : ''}</div>`).join('')}</div>`;
  }
  return html;
}

// Fyller alla [data-wx]-platshållare efter rendering.
function hydrateWeather(root = document) {
  $$('[data-wx]', root).forEach(async (el) => {
    const { lat, lon, start, end } = el.dataset;
    if (!lat || !start) { el.innerHTML = '<span class="muted small">Ange plats och datum för väder.</span>'; return; }
    el.innerHTML = '<span class="muted small">Hämtar väder…</span>';
    try {
      const w = await getWeather({ lat: Number(lat), lon: Number(lon) }, start, end);
      el.innerHTML = wxHtml(w);
    } catch (e) {
      el.innerHTML = '<span class="muted small">Kunde inte hämta väder (offline?).</span>';
    }
  });
}

const wxSlot = (place, start, end) =>
  `<div class="wx" data-wx data-lat="${place?.lat ?? ''}" data-lon="${place?.lon ?? ''}" data-start="${start || ''}" data-end="${end || ''}"></div>`;

// ---------- Packlistförslag ----------
async function tripWeatherSummary(trip) {
  const places = [];
  if (trip.destination) places.push([trip.destination, trip.start, trip.end]);
  trip.stops.forEach((s) => s.place && s.checkIn && places.push([s.place, s.checkIn, s.checkOut || s.checkIn]));
  const res = await Promise.all(places.map(([p, s, e]) => getWeather(p, s, e).catch(() => null)));
  const ok = res.filter((w) => w && w.n);
  if (!ok.length) return null;
  return {
    avgMax: Math.max(...ok.map((w) => w.avgMax)),
    avgMin: Math.min(...ok.map((w) => w.avgMin)),
    lo: Math.min(...ok.map((w) => w.lo)),
    rainShare: Math.max(...ok.map((w) => w.rainShare)),
  };
}

function buildSuggestions(trip, w) {
  const len = tripLength(trip) || { days: 3, nights: 2 };
  const d = len.days;
  const wash = d > 7; // räkna med tvätt på långa resor
  const n = (perDay, cap) => Math.max(1, Math.min(wash ? cap : d * perDay, cap));
  const cold = w && w.lo < 3;
  const cool = w && w.avgMin < 12;
  const warm = w && w.avgMax >= 22;
  const rainy = w && w.rainShare >= 0.25;
  const car = trip.mode === 'bil';
  const fly = trip.mode === 'flyg' || trip.mode === 'blandat';

  const personal = [
    ['Underkläder', Math.min(d + 1, 8)], ['Strumpor', Math.min(d + 1, 8)],
    ['T-shirts/toppar', n(1, 6)], ['Byxor/shorts', Math.min(Math.ceil(d / 3) + 1, 4)],
    ['Pyjamas', 1], ['Tandborste', 1], ['Mobil + laddare', 1], ['Hörlurar', 1],
    ['Pass/ID-kort', 1], ['Bekväma skor', 1], ['Något att göra (bok, spel, surfplatta)', 1],
  ];
  if (cool) personal.push(['Tröja/fleece', 1], ['Jacka', 1]);
  if (cold) personal.push(['Vinterjacka', 1], ['Mössa', 1], ['Vantar', 1], ['Halsduk', 1], ['Långkalsonger', 1]);
  if (warm) personal.push(['Badkläder', 2], ['Solhatt/keps', 1], ['Sandaler', 1], ['Solglasögon', 1]);
  if (rainy) personal.push(['Regnjacka', 1]);
  if (fly) personal.push(['Nackkudde', 1]);

  const shared = [
    ['Reseapotek (plåster, värktabletter, termometer)', 1], ['Tandkräm', 1], ['Schampo & tvål', 1],
    ['Powerbank', 1], ['Grenuttag/reseadapter', 1], ['Reseförsäkringsbevis & EU-kort', 1],
    ['Betalkort & lite kontanter', 1], ['Våtservetter', 1], ['Påsar för smutstvätt', 2],
  ];
  if (warm) shared.push(['Solkräm', 1], ['Myggmedel', 1], ['After sun', 1]);
  if (d > 7) shared.push(['Tvättmedel (resestorlek)', 1]);
  if (fly) shared.push(['Vätskepåse (max 1 l)', 1], ['Boardingkort (i appen/utskrivna)', 1], ['Bagagevåg', 1]);
  if (car) {
    shared.push(
      ['Körkort, registreringsbevis & försäkring', 1], [`Varningsvästar (${trip.travelers.length} st)`, 1],
      ['Varningstriangel', 1], ['Mobilhållare & billaddare', 1], ['Vignett/vägtullsbrickor', 1],
      ['Miljözonsdekal (t.ex. Crit\'Air, Umweltplakette)', 1], ['Snacks & vatten', 1], ['Filt & kuddar', 1],
      ['Sopsäckar', 1], ['Spolarvätska', 1], ['Kylväska', 1], ['Offline-kartor nedladdade', 1],
    );
    if (cold) shared.push(['Isskrapa & snöborste', 1]);
  }

  const items = [];
  for (const id of trip.travelers) personal.forEach(([text, qty]) => items.push({ text, qty, ownerId: id }));
  shared.forEach(([text, qty]) => items.push({ text, qty, ownerId: null }));
  return items;
}

async function addSuggestions(trip) {
  toast('Tar fram förslag…');
  const w = await tripWeatherSummary(trip).catch(() => null);
  const items = buildSuggestions(trip, w);
  const exists = new Set(trip.packing.map((p) => `${p.text.toLowerCase()}|${p.ownerId || ''}`));
  let added = 0;
  for (const it of items) {
    const k = `${it.text.toLowerCase()}|${it.ownerId || ''}`;
    if (exists.has(k)) continue;
    trip.packing.push({ id: uid(), packed: false, bagId: defaultBagFor(trip, it.ownerId), ...it });
    added++;
  }
  save();
  render();
  toast(added ? `La till ${added} saker${w ? ' (anpassat efter vädret)' : ''}` : 'Inget nytt att lägga till');
}

const DEFAULT_TODOS = (trip) => [
  'Kolla att alla pass/ID-kort är giltiga',
  'Reseförsäkring och EU-kort',
  'Checka in online',
  'Ladda ner boardingkort/biljetter',
  'Ordna med post och tidningar',
  'Vattna blommor / be grannen titta till',
  'Töm kylskåpet och ta ut soporna',
  'Sänk värmen, stäng av vatten och diskmaskin',
  'Ladda ner offline-kartor och spellistor',
  ...(trip.mode === 'bil' ? ['Kolla däck, olja och spolarvätska', 'Köp vignett/vägtullar för länderna', 'Kolla miljözoner i städerna längs vägen'] : []),
];

// ---------- Formulär ----------
function fieldHtml(f) {
  if (f.type === 'row') return `<div class="grid2">${f.fields.map(fieldHtml).join('')}</div>`;
  const req = f.required ? 'required' : '';
  const lbl = `<span>${esc(f.label)}</span>`;
  switch (f.type) {
    case 'select':
      return `<label class="field">${lbl}<select name="${f.name}">${f.options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
    case 'textarea':
      return `<label class="field">${lbl}<textarea name="${f.name}" placeholder="${esc(f.placeholder || '')}">${esc(f.value)}</textarea></label>`;
    case 'checks':
      return `<div class="field">${lbl}<div class="checks">${f.options.map((o) => `<label><input type="checkbox" name="${f.name}" value="${esc(o.value)}" ${(f.value || []).includes(o.value) ? 'checked' : ''}> ${esc(o.label)}</label>`).join('')}</div></div>`;
    case 'place':
      return `<div class="field place" data-place="${f.name}">${lbl}
        <div class="row"><input type="search" class="place-q" placeholder="${esc(f.placeholder || 'Sök stad eller ort…')}" value="${esc(f.value ? f.value.name : '')}" style="flex:1">
        <button type="button" class="btn" data-geo>Sök</button></div>
        <div class="place-picked small muted">${f.value ? `📍 ${esc(f.value.name)}, ${esc(f.value.region || '')}` : ''}</div>
        <div class="place-results"></div>
        <input type="hidden" name="${f.name}" value="${esc(f.value ? JSON.stringify(f.value) : '')}"></div>`;
    default:
      return `<label class="field">${lbl}<input type="${f.type || 'text'}" name="${f.name}" value="${esc(f.value)}" placeholder="${esc(f.placeholder || '')}" ${req} ${f.attrs || ''}></label>`;
  }
}

function flatFields(fields) { return fields.flatMap((f) => (f.type === 'row' ? flatFields(f.fields) : [f])); }

function collect(form, fields) {
  const out = {};
  for (const f of flatFields(fields)) {
    if (f.type === 'checks') out[f.name] = $$(`input[name="${f.name}"]:checked`, form).map((i) => i.value);
    else if (f.type === 'place') {
      const wrap = $(`[data-place="${f.name}"]`, form);
      const v = $(`input[type=hidden]`, wrap).value;
      const q = $('.place-q', wrap).value.trim();
      let p = v ? JSON.parse(v) : null;
      if (p && q && q !== p.name) p = { ...p, name: q }; // tillåt eget namn på vald plats
      if (!p && q) p = { name: q }; // namn utan koordinater
      if (!q) p = null;
      out[f.name] = p;
    } else {
      const el = form.elements[f.name];
      out[f.name] = el ? el.value.trim() : '';
    }
  }
  return out;
}

function wirePlaces(root) {
  $$('[data-place]', root).forEach((wrap) => {
    const q = $('.place-q', wrap), res = $('.place-results', wrap), hidden = $('input[type=hidden]', wrap), picked = $('.place-picked', wrap);
    const search = async () => {
      if (!q.value.trim()) return;
      res.innerHTML = '<span class="muted small">Söker…</span>';
      try {
        const list = await geocode(q.value.trim());
        res.innerHTML = list.length
          ? list.map((p, i) => `<button type="button" class="btn sm" data-i="${i}">📍 ${esc(p.name)} <span class="muted">${esc(p.region)}</span></button>`).join('')
          : '<span class="muted small">Hittade inget.</span>';
        $$('button', res).forEach((b) => b.addEventListener('click', () => {
          const p = list[Number(b.dataset.i)];
          hidden.value = JSON.stringify(p);
          q.value = p.name;
          picked.textContent = `📍 ${p.name}, ${p.region}`;
          res.innerHTML = '';
        }));
      } catch { res.innerHTML = '<span class="muted small">Sökningen misslyckades (offline?). Namnet sparas ändå.</span>'; }
    };
    $('[data-geo]', wrap).addEventListener('click', search);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  });
}

function openForm({ title, fields, submitLabel = 'Spara', onSubmit, onDelete }) {
  const dlg = $('#dialog');
  dlg.innerHTML = `<form class="form" novalidate>
    <h2>${esc(title)}</h2>
    ${fields.map(fieldHtml).join('')}
    <div class="actions">
      ${onDelete ? '<button type="button" class="btn danger" data-del>Ta bort</button>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn ghost" data-cancel>Avbryt</button>
      <button type="submit" class="btn primary">${esc(submitLabel)}</button>
    </div></form>`;
  const form = $('form', dlg);
  wirePlaces(form);
  $('[data-cancel]', form).onclick = () => dlg.close();
  if (onDelete) $('[data-del]', form).onclick = () => { if (confirm('Ta bort?')) { onDelete(); dlg.close(); } };
  form.onsubmit = (e) => {
    e.preventDefault();
    const missing = flatFields(fields).find((f) => f.required && !form.elements[f.name]?.value.trim());
    if (missing) { form.elements[missing.name].focus(); toast(`Fyll i ${missing.label.toLowerCase()}`); return; }
    if (onSubmit(collect(form, fields)) !== false) dlg.close();
  };
  dlg.showModal();
  const first = $('input:not([type=hidden]), select, textarea', form);
  if (first && !('ontouchstart' in window)) first.focus();
}

// ---------- Vyer ----------
function render() {
  const [, view, id, tab] = (location.hash || '#/').split('/');
  const app = $('#app');
  let html;
  if (view === 'trip' && getTrip(id)) {
    if (tab === 'edit') {
      if (!draft || draft.tripId !== id) draft = draftFor(getTrip(id));
      html = viewTripForm(getTrip(id));
    }
    else html = viewTrip(getTrip(id), tab || 'oversikt');
  } else if (view === 'new') {
    if (!draft || draft.tripId) draft = draftFor(null);
    html = viewTripForm(null);
  }
  else if (view === 'settings') html = viewSettings();
  else html = viewHome();
  // Bevara det man håller på att skriva om skärmen ritas om (t.ex. av synk).
  const a = document.activeElement;
  const keyOf = (el) => (el?.closest?.('#app') ? (el.matches('[data-notes]') ? '[data-notes]' : el.form?.dataset.form && el.name ? `form[data-form="${el.form.dataset.form}"] [name="${el.name}"]` : null) : null);
  const k = keyOf(a);
  const saved = k && { value: a.value, start: a.selectionStart, end: a.selectionEnd };
  const scroll = window.scrollY;
  app.innerHTML = html;
  bind(app);
  hydrateWeather(app);
  if (saved) {
    const el = $(k, app);
    if (el) {
      el.value = saved.value;
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(saved.start, saved.end); } catch { /* number-fält */ }
      window.scrollTo(0, scroll);
    }
  }
}

function viewHome() {
  const now = today();
  const upcoming = state.trips.filter((t) => !t.end || t.end >= now).sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
  const past = state.trips.filter((t) => t.end && t.end < now).sort((a, b) => b.start.localeCompare(a.start));
  const card = (t) => {
    const st = tripStatus(t), len = tripLength(t);
    const packed = t.packing.filter((p) => p.packed).length;
    return `<a class="card trip-card" href="#/trip/${t.id}">
      <div class="spread"><span class="title">${esc(t.name)}</span><span class="badge ${st.kind === 'past' ? 'muted' : st.kind === 'now' ? 'ok' : ''}">${esc(st.text)}</span></div>
      <div class="muted small">${MODES[t.mode] || ''} · ${esc(t.destination?.name || 'Inget resmål')} · ${fmtRange(t.start, t.end)}${len ? ` · ${len.days} dagar` : ''}</div>
      ${t.packing.length ? `<div class="row small muted" style="margin-top:.4rem"><div class="progress" style="flex:1"><span style="width:${(packed / t.packing.length) * 100}%"></span></div> ${packed}/${t.packing.length} packat</div>` : ''}
    </a>`;
  };
  return `
    <div class="spread" style="margin-bottom:1rem"><h1>Våra resor</h1><a class="btn primary" href="#/new">＋ Ny resa</a></div>
    ${upcoming.length ? upcoming.map(card).join('') : `<div class="card empty">Inga planerade resor än.<br><br><a class="btn primary" href="#/new">Planera första resan</a></div>`}
    ${past.length ? `<h2 style="margin-top:1.5rem">Tidigare resor</h2>${past.map(card).join('')}` : ''}`;
}

// ---------- Guide: ny resa / ändra resa ----------
let draft = null;

function draftFor(trip) {
  if (trip) {
    return {
      tripId: trip.id, step: 0, mode: trip.mode, travelers: [...trip.travelers], bags: bagSpecFromTrip(trip),
      name: trip.name, destination: trip.destination, start: trip.start, end: trip.end, suggest: false,
    };
  }
  return {
    tripId: null, step: 1, mode: null, travelers: state.members.map((m) => m.id), bags: {},
    name: '', destination: null, start: '', end: '', suggest: true,
  };
}

function bagCount(spec) {
  return Object.values(spec).reduce((s, o) => s + Object.values(o).reduce((a, b) => a + b, 0), 0);
}

function viewTripForm(trip) {
  const d = draft;
  const edit = !!trip;
  const steps = ['Färdsätt', 'Väskor', 'Resmål & datum'];
  const head = edit
    ? '<h1>Ändra resa</h1>'
    : `<h1>Ny resa</h1><div class="steps">${steps.map((s, i) => `<span class="${i + 1 === d.step ? 'on' : i + 1 < d.step ? 'done' : ''}">${i + 1}. ${s}</span>`).join('')}</div>`;
  const show = (n) => edit || d.step === n;
  return `${head}
  <div id="wizard">
    ${show(1) ? wizMode(d, edit) : ''}
    ${show(2) ? wizBags(d, edit) : ''}
    ${show(3) ? wizDetails(d, edit) : ''}
    <div class="actions">
      ${edit ? '<button type="button" class="btn danger" data-wiz="delete">Ta bort resan</button>' : ''}
      ${!edit && d.step > 1 ? '<button type="button" class="btn ghost" data-wiz="back">← Tillbaka</button>' : ''}
      <span class="spacer"></span>
      <a class="btn ghost" href="${edit ? `#/trip/${trip.id}` : '#/'}">Avbryt</a>
      ${!edit && d.step === 2 ? '<button type="button" class="btn primary" data-wiz="next">Nästa →</button>' : ''}
      ${edit || d.step === 3 ? `<button type="button" class="btn primary" data-wiz="save">${edit ? 'Spara' : 'Skapa resa'}</button>` : ''}
    </div>
  </div>`;
}

function wizMode(d, edit) {
  const big = [['bil', '🚗', 'Bil', 'Roadtrip, hotell längs vägen'], ['flyg', '✈️', 'Flyg', 'Handbagage och incheckat']];
  const small = [['tag', '🚆 Tåg'], ['blandat', '🔀 Blandat']];
  return `<div class="card">
    <h2>${edit ? 'Färdsätt' : 'Hur reser ni?'}</h2>
    <div class="modes">${big.map(([k, ico, l, sub]) => `
      <button type="button" class="mode ${d.mode === k ? 'on' : ''}" data-wiz="mode" data-k="${k}">
        <span class="ico">${ico}</span><strong>${l}</strong><span class="muted small">${sub}</span></button>`).join('')}
    </div>
    <div class="row" style="margin-top:.6rem"><span class="muted small">Annat:</span>${small.map(([k, l]) => `<button type="button" class="btn sm ${d.mode === k ? 'on' : ''}" data-wiz="mode" data-k="${k}">${l}</button>`).join('')}</div>
  </div>`;
}

function wizBags(d, edit) {
  const owners = [[SHARED, '👨‍👩‍👧‍👧 Gemensamt', null], ...d.travelers.map(member).filter(Boolean).map((m) => [m.id, m.name, m.color])];
  const total = bagCount(d.bags);
  const typeTotals = state.bagTypes.map((t) => [t, Object.values(d.bags).reduce((s, o) => s + (o[t.id] || 0), 0)]).filter(([, n]) => n);
  return `<div class="card">
    <h2>Vilka reser?</h2>
    <div class="checks">${state.members.map((m) => `<label><input type="checkbox" data-wiz="traveler" value="${m.id}" ${d.travelers.includes(m.id) ? 'checked' : ''}> ${esc(m.name)}</label>`).join('')}</div>
  </div>
  <div class="card">
    <div class="spread"><h2 style="margin:0">Väskor</h2><span class="badge">${total} st</span></div>
    <p class="muted small">Lägg väskorna på respektive person, eller som gemensamma. Packlistan fördelas sedan på just dessa.
    ${typeTotals.length ? `<br><strong>Totalt:</strong> ${typeTotals.map(([t, n]) => `${n} × ${esc(t.name.toLowerCase())}`).join(', ')}` : ''}</p>
    <div class="owners">${owners.map(([key, label, color]) => {
      const mine = d.bags[key] || {};
      const rows = state.bagTypes.filter((t) => mine[t.id]);
      const addable = state.bagTypes.filter((t) => !mine[t.id]);
      return `<div class="owner">
        <div class="owner-head">${color ? `<span class="dot" style="background:${color}"></span>` : ''}<strong>${esc(label)}</strong></div>
        ${rows.map((t) => `<div class="bagtype-row"><span class="lbl">${t.icon} ${esc(t.name)}${t.note ? ` <span class="muted small">${esc(t.note)}</span>` : ''}</span>
          <span class="stepper"><button type="button" data-wiz="bag" data-o="${key}" data-t="${t.id}" data-d="-1" aria-label="Färre">−</button><output>${mine[t.id]}</output><button type="button" data-wiz="bag" data-o="${key}" data-t="${t.id}" data-d="1" aria-label="Fler">+</button></span></div>`).join('')
          || '<div class="muted small" style="padding:.3rem 0">Inga väskor</div>'}
        ${addable.length ? `<select data-wiz="addbag" data-o="${key}" aria-label="Lägg till väska för ${esc(label)}"><option value="">＋ Lägg till väska…</option>${addable.map((t) => `<option value="${t.id}">${t.icon} ${esc(t.name)}</option>`).join('')}</select>` : ''}
      </div>`;
    }).join('')}</div>
    <p class="muted small" style="margin-bottom:0">Saknas en väsktyp? Lägg till den under <a href="#/settings">⚙️ Inställningar</a>.</p>
  </div>`;
}

function wizDetails(d, edit) {
  const autoName = d.destination?.name ? `${d.destination.name}${d.start ? ` ${fmtDate(d.start, { month: 'short', year: 'numeric' })}` : ''}` : 't.ex. Jul i Alperna';
  return `<form class="card" id="tripform" novalidate>
    <h2>Resmål & datum</h2>
    ${fieldHtml({ name: 'destination', label: d.mode === 'bil' ? 'Slutmål (hotellen längs vägen lägger du in sedan)' : 'Resmål', type: 'place', value: d.destination })}
    <div class="grid2">
      ${fieldHtml({ name: 'start', label: 'Avresa', type: 'date', value: d.start })}
      ${fieldHtml({ name: 'end', label: 'Hemkomst', type: 'date', value: d.end })}
    </div>
    <div class="muted small" id="lenhint" style="margin:-.4rem 0 .6rem"></div>
    ${fieldHtml({ name: 'name', label: 'Namn på resan', value: d.name, placeholder: autoName })}
    ${!edit ? `<label class="row"><input type="checkbox" name="suggest" ${d.suggest ? 'checked' : ''}> Fyll packlistan med förslag (anpassas efter reslängd, väder och färdsätt)</label>` : ''}
  </form>`;
}

// Läs in värden från steg 3 till utkastet (så de finns kvar om man går tillbaka).
function captureDetails() {
  const f = $('#tripform');
  if (!f) return;
  const v = collect(f, [{ name: 'destination', type: 'place' }, { name: 'start' }, { name: 'end' }, { name: 'name' }]);
  Object.assign(draft, v);
  if (f.elements.suggest) draft.suggest = f.elements.suggest.checked;
}

function bindTripForm(root) {
  const f = $('#tripform', root);
  if (!f) return;
  wirePlaces(f);
  const lenHint = () => {
    const s = f.elements.start.value, e = f.elements.end.value;
    $('#lenhint').textContent = s && e && e >= s ? `Reslängd: ${diffDays(s, e) + 1} dagar, ${diffDays(s, e)} nätter` : (s && e ? '⚠️ Hemkomst är före avresa' : '');
  };
  f.elements.start.addEventListener('change', () => { if (!f.elements.end.value || f.elements.end.value < f.elements.start.value) f.elements.end.value = f.elements.start.value; lenHint(); });
  f.elements.end.addEventListener('change', lenHint);
  f.addEventListener('submit', (e) => e.preventDefault());
  lenHint();
}

function wizAction(el) {
  const act = el.dataset.wiz;
  const trip = draft.tripId ? getTrip(draft.tripId) : null;
  captureDetails();
  switch (act) {
    case 'mode':
      if (!trip && draft.mode !== el.dataset.k) draft.bags = defaultBagSpec(el.dataset.k, draft.travelers);
      draft.mode = el.dataset.k;
      if (!trip) draft.step = 2;
      break;
    case 'next': draft.step = Math.min(3, draft.step + 1); break;
    case 'back': draft.step = Math.max(1, draft.step - 1); break;
    case 'bag': {
      const o = (draft.bags[el.dataset.o] = draft.bags[el.dataset.o] || {});
      o[el.dataset.t] = Math.max(0, Math.min(9, (o[el.dataset.t] || 0) + Number(el.dataset.d)));
      if (!o[el.dataset.t]) delete o[el.dataset.t];
      break;
    }
    case 'addbag':
      if (!el.value) return;
      (draft.bags[el.dataset.o] = draft.bags[el.dataset.o] || {})[el.value] = 1;
      break;
    case 'traveler':
      draft.travelers = state.members.map((m) => m.id).filter((id) => (id === el.value ? el.checked : draft.travelers.includes(id)));
      if (!el.checked) delete draft.bags[el.value];
      break;
    case 'delete':
      if (!confirm(`Ta bort "${trip.name}" med alla bokningar och packlistor?`)) return;
      state.trips = state.trips.filter((x) => x.id !== trip.id);
      save(); location.hash = '#/';
      return;
    case 'save': return saveDraft(trip);
  }
  render();
}

async function saveDraft(trip) {
  const d = draft;
  if (!d.mode) { toast('Välj färdsätt'); return; }
  if (!d.travelers.length) { toast('Välj minst en resenär'); return; }
  if (d.start && d.end && d.end < d.start) { toast('Hemkomst är före avresa'); return; }
  const name = d.name || (d.destination?.name ? `${d.destination.name}${d.start ? ` ${fmtDate(d.start, { month: 'short', year: 'numeric' })}` : ''}` : 'Ny resa');
  const t = trip || { id: uid(), bags: [], bookings: [], stops: [], packing: [], todos: [], notes: '', created: new Date().toISOString() };
  Object.assign(t, { name, destination: d.destination, start: d.start, end: d.end, mode: d.mode, travelers: d.travelers });
  setBags(t, d.bags);
  if (!trip) {
    t.todos = DEFAULT_TODOS(t).map((text) => ({ id: uid(), text, done: false }));
    state.trips.push(t);
  }
  save();
  draft = null;
  location.hash = `#/trip/${t.id}/${d.suggest && !trip ? 'packning' : 'oversikt'}`;
  if (d.suggest && !trip) await addSuggestions(t);
}

function viewTrip(t, tab) {
  const st = tripStatus(t), len = tripLength(t);
  const tabs = [
    ['oversikt', 'Översikt'],
    ['bokningar', `Bokningar${t.bookings.length ? ` (${t.bookings.length})` : ''}`],
    ['rutt', t.mode === 'bil' ? `Rutt & hotell${t.stops.length ? ` (${t.stops.length})` : ''}` : `Boende${t.stops.length ? ` (${t.stops.length})` : ''}`],
    ['packning', 'Packning'],
    ['attgora', 'Att göra'],
  ];
  const body = { oversikt: tabOverview, bokningar: tabBookings, rutt: tabRoute, packning: tabPacking, attgora: tabTodos }[tab] || tabOverview;
  return `
    <div class="spread"><h1 style="margin:0">${esc(t.name)}</h1><a class="btn sm" href="#/trip/${t.id}/edit">✏️ Ändra</a></div>
    <p class="muted" style="margin:.3rem 0 .8rem">${MODES[t.mode] || ''} · ${esc(t.destination?.name || 'Inget resmål')} · ${fmtRange(t.start, t.end)} <span class="badge">${esc(st.text)}</span></p>
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/trip/${t.id}/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    ${body(t, len)}`;
}

function tabOverview(t, len) {
  const packed = t.packing.filter((p) => p.packed).length;
  const todosDone = t.todos.filter((x) => x.done).length;
  const now = new Date();
  const nowStr = `${today()}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const next = [...t.bookings].filter((b) => b.start && b.start >= nowStr).sort((a, b) => a.start.localeCompare(b.start))[0];
  const travelers = t.travelers.map(member).filter(Boolean);

  // Passvarning: passet bör gälla minst 3 månader efter hemkomst (krav i många länder)
  const warnings = [];
  if (t.end) {
    const limit = addDays(t.end, 90);
    travelers.forEach((m) => {
      if (m.passportExpiry && m.passportExpiry < limit) warnings.push(`${m.name}s pass går ut ${fmtDate(m.passportExpiry, { day: 'numeric', month: 'short', year: 'numeric' })} – många länder kräver att passet gäller 3–6 månader efter hemkomst.`);
    });
  }
  const noBag = t.packing.filter((p) => !p.bagId && !p.packed).length;
  if (noBag && t.bags.length) warnings.push(`${noBag} saker i packlistan saknar väska.`);

  return `
    ${warnings.map((w) => `<div class="alert">⚠️ ${esc(w)}</div>`).join('')}
    <div class="card">
      <div class="stats">
        <div class="stat"><div class="v">${len ? `${len.days} dagar` : '–'}</div><div class="k">${len ? `${len.nights} nätter` : 'Ange datum'}</div></div>
        <div class="stat"><div class="v">${packed}/${t.packing.length}</div><div class="k">packat</div></div>
        <div class="stat"><div class="v">${todosDone}/${t.todos.length}</div><div class="k">att göra klart</div></div>
        <div class="stat"><div class="v">${t.bags.length}</div><div class="k">väskor</div></div>
      </div>
      <div class="row" style="margin-top:.8rem">${travelers.map((m) => `<span class="chip"><span class="dot" style="background:${m.color}"></span>${esc(m.name)}</span>`).join('')}</div>
    </div>
    ${t.destination ? `<div class="card"><h2>🌤️ Väder i ${esc(t.destination.name)}</h2>${t.destination.lat != null ? wxSlot(t.destination, t.start, t.end) : '<span class="muted small">Välj resmålet via sökningen för att få väder.</span>'}</div>` : ''}
    ${next ? `<div class="card"><h2>Nästa bokning</h2>${bookingHtml(t, next)}</div>` : ''}
    <div class="card">
      <h2>📝 Anteckningar</h2>
      <textarea data-notes placeholder="Nödnummer, valuta, adress till grannen, wifi-lösenord, vem som hämtar på flygplatsen…">${esc(t.notes)}</textarea>
    </div>`;
}

function bookingHtml(t, b) {
  const type = BOOKING_TYPES[b.type] || BOOKING_TYPES.ovrigt;
  const route = [b.from, b.to].filter(Boolean).join(' → ');
  const when = [b.start && `${fmtDate(b.start)} ${fmtTime(b.start)}`, b.end && `${b.end.slice(0, 10) !== b.start?.slice(0, 10) ? fmtDate(b.end) + ' ' : ''}${fmtTime(b.end)}`].filter(Boolean).join(' – ');
  return `<div class="booking" data-act="editBooking" data-id="${b.id}">
    <div class="ico">${type.icon}</div>
    <div class="body">
      <div class="spread"><strong>${esc(b.title || type.label)}</strong>${b.code ? `<button class="code" data-act="copy" data-text="${esc(b.code)}" title="Kopiera bokningskod">${esc(b.code)}</button>` : ''}</div>
      ${route ? `<div>${esc(route)}</div>` : ''}
      <div class="muted small">${esc(when)}${b.tz && b.tz !== HOME_TZ ? ` (${esc(tzCity(b.tz))}-tid)` : ''}${b.provider ? ` · ${esc(b.provider)}` : ''}${b.seats ? ` · Plats: ${esc(b.seats)}` : ''}${['flyg', 'farja', 'tag'].includes(b.type) && remindOf(b) ? ` · 🔔 ${fmtRemind(remindOf(b))} före` : ''}</div>
      ${b.notes ? `<div class="small" style="white-space:pre-wrap">${esc(b.notes)}</div>` : ''}
    </div></div>`;
}

function tabBookings(t) {
  const list = [...t.bookings].sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
  let lastDay = null;
  const items = list.map((b) => {
    const day = b.start ? b.start.slice(0, 10) : 'utan datum';
    const head = day !== lastDay ? `<div class="day-head">${day === 'utan datum' ? 'Utan datum' : esc(fmtDate(day, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>` : '';
    lastDay = day;
    return `${head}<div class="card" style="margin-bottom:.5rem">${bookingHtml(t, b)}</div>`;
  }).join('');
  return `
    <div class="row" style="margin-bottom:.8rem"><button class="btn primary" data-act="addBooking">＋ Lägg till bokning</button>
    ${list.length ? '<button class="btn" data-act="ics">📅 Till kalendern</button>' : ''}</div>
    ${items || '<div class="card empty">Lägg in flyg, tåg, färjor, hyrbil och aktiviteter med tider och bokningskoder. Tryck på koden för att kopiera den.</div>'}`;
}

// ---------- Tidszoner & påminnelser ----------
const HOME_TZ = 'Europe/Stockholm';
const TZ_SV = { 'Europe/Stockholm': 'Sverige', 'Europe/Lisbon': 'Lissabon', 'Europe/Helsinki': 'Helsingfors', 'Europe/Athens': 'Aten',
  'Europe/Copenhagen': 'Köpenhamn', 'Europe/Rome': 'Rom', 'Europe/Prague': 'Prag', 'Europe/Warsaw': 'Warszawa', 'Europe/Vienna': 'Wien',
  'Europe/Brussels': 'Bryssel', 'Atlantic/Canary': 'Kanarieöarna', 'Asia/Bangkok': 'Bangkok', 'America/New_York': 'New York' };
const tzCity = (tz) => TZ_SV[tz] || tz.split('/').pop().replace(/_/g, ' ');

// Tidszoner att välja mellan för en bokning: Sverige, resmålet, hotellen, några vanliga.
function tzOptions(t, current) {
  const opts = new Map([[HOME_TZ, 'Sverige']]);
  [t.destination, ...t.stops.map((s) => s.place)].forEach((p) => {
    if (p?.timezone && !opts.has(p.timezone)) opts.set(p.timezone, p.name === tzCity(p.timezone) ? p.name : `${p.name} (${tzCity(p.timezone)})`);
  });
  ['Europe/London', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Helsinki', 'Europe/Athens', 'Europe/Istanbul', 'Atlantic/Canary', 'America/New_York', 'Asia/Bangkok']
    .forEach((z) => { if (!opts.has(z)) opts.set(z, tzCity(z)); });
  if (current && !opts.has(current)) opts.set(current, tzCity(current));
  return [...opts].map(([value, label]) => ({ value, label }));
}

// Gissa var en ny bokning sker: på hemvägen (andra halvan av resan) gäller resmålets tid.
function guessTz(t, start) {
  const dest = t.destination?.timezone;
  if (!dest || !start || !t.start || !t.end) return HOME_TZ;
  const mid = addDays(t.start, Math.floor(diffDays(t.start, t.end) / 2));
  return start.slice(0, 10) > mid ? dest : HOME_TZ;
}

const REMIND_DEFAULT = { flyg: 180, farja: 180 };
const REMIND_OPTIONS = [0, 30, 60, 90, 120, 150, 180, 240].map((m) => ({
  value: String(m),
  label: m === 0 ? 'Ingen påminnelse' : m < 60 ? `${m} min före` : `${String(m / 60).replace('.', ',')} tim före`,
}));
const remindOf = (b) => (b.remindMinutes != null && b.remindMinutes !== '' ? Number(b.remindMinutes) : (REMIND_DEFAULT[b.type] || 0));
const fmtRemind = (m) => (m < 60 ? `${m} min` : `${String(m / 60).replace('.', ',')} h`);

function bookingForm(t, b) {
  const isNew = !b;
  b = b || { type: 'flyg', start: t.start ? `${t.start}T08:00` : '' };
  const tz = b.tz || (isNew ? guessTz(t, b.start) : HOME_TZ);
  openForm({
    title: isNew ? 'Ny bokning' : 'Ändra bokning',
    fields: [
      { type: 'row', fields: [
        { name: 'type', label: 'Typ', type: 'select', value: b.type, options: Object.entries(BOOKING_TYPES).map(([value, x]) => ({ value, label: `${x.icon} ${x.label}` })) },
        { name: 'code', label: 'Bokningskod', value: b.code, placeholder: 't.ex. X7K2PQ', attrs: 'autocapitalize="characters"' },
      ] },
      { name: 'title', label: 'Titel', value: b.title, placeholder: 't.ex. SK 1415 eller Hertz' },
      { type: 'row', fields: [
        { name: 'from', label: 'Från', value: b.from, placeholder: 'ARN' },
        { name: 'to', label: 'Till', value: b.to, placeholder: 'GVA' },
      ] },
      { type: 'row', fields: [
        { name: 'start', label: 'Start', type: 'datetime-local', value: b.start },
        { name: 'end', label: 'Slut', type: 'datetime-local', value: b.end },
      ] },
      { type: 'row', fields: [
        { name: 'tz', label: 'Tiderna gäller i', type: 'select', value: tz, options: tzOptions(t, tz) },
        { name: 'remindMinutes', label: '🔔 Påminnelse före avgång', type: 'select', value: String(remindOf(b)), options: REMIND_OPTIONS },
      ] },
      { type: 'row', fields: [
        { name: 'provider', label: 'Bolag', value: b.provider, placeholder: 'SAS, DB, Stena…' },
        { name: 'seats', label: 'Platser', value: b.seats, placeholder: '14A–D' },
      ] },
      { name: 'notes', label: 'Anteckningar', type: 'textarea', value: b.notes, placeholder: 'Terminal, gate, incheckat bagage, telefonnummer…' },
    ],
    onSubmit: (data) => {
      data.code = data.code.toUpperCase();
      data.remindMinutes = Number(data.remindMinutes) || 0;
      if (isNew) t.bookings.push({ id: uid(), ...data });
      else Object.assign(b, data);
      save(); render();
    },
    onDelete: isNew ? null : () => { t.bookings = t.bookings.filter((x) => x.id !== b.id); save(); render(); },
  });
  // Påminnelsen gäller bara flyg, färja och tåg – förval efter typ, gissa tidszon efter datum.
  const f = $('#dialog form');
  const syncRemind = (setDefault) => {
    const on = ['flyg', 'farja', 'tag'].includes(f.elements.type.value);
    f.elements.remindMinutes.closest('.field').hidden = !on;
    if (setDefault) f.elements.remindMinutes.value = String(REMIND_DEFAULT[f.elements.type.value] || 0);
  };
  f.elements.type.addEventListener('change', () => syncRemind(true));
  if (isNew) f.elements.start.addEventListener('change', () => { f.elements.tz.value = guessTz(t, f.elements.start.value); });
  syncRemind(false);
}

function tabRoute(t) {
  const stops = [...t.stops].sort((a, b) => (a.checkIn || '9').localeCompare(b.checkIn || '9'));
  let total = 0;
  const parts = stops.map((s, i) => {
    let leg = '';
    const prev = stops[i - 1];
    if (prev?.place?.lat != null && s.place?.lat != null) {
      const km = haversineKm(prev.place, s.place);
      total += km;
      leg = `<div class="leg">↓ ca ${Math.round(km * 1.25)} km på väg (${Math.round(km)} km fågelvägen)</div>`;
    }
    const nights = s.checkIn && s.checkOut ? diffDays(s.checkIn, s.checkOut) : null;
    return `${leg}<div class="stop"><div class="card">
      <div class="spread"><strong>🏨 ${esc(s.hotel || 'Boende')}</strong>${s.code ? `<button class="code" data-act="copy" data-text="${esc(s.code)}">${esc(s.code)}</button>` : ''}</div>
      <div>${esc(s.place?.name || '')}${s.place?.region ? ` <span class="muted small">${esc(s.place.region)}</span>` : ''}</div>
      <div class="muted small">${s.checkIn ? `In ${fmtDate(s.checkIn)}` : ''}${s.checkOut ? ` · Ut ${fmtDate(s.checkOut)} ${esc(s.checkOutTime || '11:00')}` : ''}${nights != null ? ` · ${nights} ${nights === 1 ? 'natt' : 'nätter'}` : ''}${s.checkInTime ? ` · incheckning från ${esc(s.checkInTime)}` : ''}</div>
      ${s.address ? `<div class="small"><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.address)}" target="_blank" rel="noopener">📍 ${esc(s.address)}</a></div>` : ''}
      ${s.parking ? `<div class="small">🅿️ ${esc(s.parking)}</div>` : ''}
      ${s.notes ? `<div class="small" style="white-space:pre-wrap">${esc(s.notes)}</div>` : ''}
      <div style="margin:.5rem 0">${s.place?.lat != null ? wxSlot(s.place, s.checkIn, s.checkOut || s.checkIn) : ''}</div>
      <div class="row"><button class="btn sm" data-act="editStop" data-id="${s.id}">✏️ Ändra</button></div>
    </div></div>`;
  }).join('');
  const geo = stops.filter((s) => s.place?.lat != null);
  const mapsUrl = geo.length >= 2
    ? `https://www.google.com/maps/dir/?api=1&origin=${geo[0].place.lat},${geo[0].place.lon}&destination=${geo.at(-1).place.lat},${geo.at(-1).place.lon}&travelmode=driving${geo.length > 2 ? `&waypoints=${geo.slice(1, -1).map((s) => `${s.place.lat},${s.place.lon}`).join('|')}` : ''}`
    : null;
  return `
    <div class="row" style="margin-bottom:.8rem">
      <button class="btn primary" data-act="addStop">＋ Lägg till ${t.mode === 'bil' ? 'hotell/stopp' : 'boende'}</button>
      ${mapsUrl ? `<a class="btn" href="${mapsUrl}" target="_blank" rel="noopener">🗺️ Hela rutten i Google Maps</a>` : ''}
    </div>
    ${total ? `<p class="muted small">Total sträcka mellan stoppen: ca ${Math.round(total * 1.25)} km (uppskattat).</p>` : ''}
    ${parts || `<div class="card empty">${t.mode === 'bil' ? 'Lägg in hotellen längs vägen genom Europa – med datum, bokningskod och adress. Du får väder för varje stopp och avstånd mellan dem.' : 'Lägg in hotell eller boende med datum, bokningskod och adress.'}</div>`}`;
}

function stopForm(t, s) {
  const isNew = !s;
  const last = [...t.stops].sort((a, b) => (a.checkIn || '').localeCompare(b.checkIn || '')).at(-1);
  s = s || { checkIn: last?.checkOut || t.start || '', checkOut: '' };
  openForm({
    title: isNew ? 'Nytt boende' : 'Ändra boende',
    fields: [
      { name: 'place', label: 'Ort', type: 'place', value: s.place },
      { type: 'row', fields: [
        { name: 'hotel', label: 'Hotell/boende', value: s.hotel, placeholder: 'Hotel Ibis Lyon' },
        { name: 'code', label: 'Bokningskod', value: s.code },
      ] },
      { type: 'row', fields: [
        { name: 'checkIn', label: 'Incheckning', type: 'date', value: s.checkIn },
        { name: 'checkOut', label: 'Utcheckning', type: 'date', value: s.checkOut },
      ] },
      { type: 'row', fields: [
        { name: 'checkInTime', label: 'Incheckning från (tid)', type: 'time', value: s.checkInTime },
        { name: 'checkOutTime', label: 'Utcheckning senast (tid)', type: 'time', value: s.checkOutTime || '11:00' },
      ] },
      { name: 'parking', label: 'Parkering', value: s.parking, placeholder: 'Garage 15 €/natt' },
      { name: 'address', label: 'Adress', value: s.address },
      { name: 'notes', label: 'Anteckningar', type: 'textarea', value: s.notes, placeholder: 'Frukost ingår, telefon, sen incheckning…' },
    ],
    onSubmit: (data) => {
      if (!data.place && !data.hotel) { toast('Ange ort eller hotell'); return false; }
      if (isNew) t.stops.push({ id: uid(), ...data });
      else Object.assign(s, data);
      save(); render();
    },
    onDelete: isNew ? null : () => { t.stops = t.stops.filter((x) => x.id !== s.id); save(); render(); },
  });
}

const packFilter = { by: 'person', who: 'alla' };

function tabPacking(t) {
  const travelers = t.travelers.map(member).filter(Boolean);
  const visible = t.packing.filter((p) => packFilter.who === 'alla' || (packFilter.who === 'gemensamt' ? !p.ownerId : p.ownerId === packFilter.who));
  const packed = visible.filter((p) => p.packed).length;

  const ownerOpts = (sel) => `<option value="" ${!sel ? 'selected' : ''}>👨‍👩‍👧‍👧 Gemensamt</option>` + travelers.map((m) => `<option value="${m.id}" ${sel === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const bagOpts = (sel) => `<option value="">– ingen väska –</option>` + t.bags.map((b) => `<option value="${b.id}" ${sel === b.id ? 'selected' : ''}>${esc(bagLabel(t, b))}</option>`).join('');

  const itemHtml = (p) => {
    return `<li class="item ${p.packed ? 'done' : ''}">
      <input type="checkbox" data-act="togglePack" data-id="${p.id}" ${p.packed ? 'checked' : ''} aria-label="Packad">
      <div class="txt"><span class="name">${esc(p.text)}</span>${p.qty > 1 ? ` <span class="muted">×${p.qty}</span>` : ''}
</div>
      ${packFilter.by === 'person' && t.bags.length ? `<select data-act="moveBag" data-id="${p.id}" aria-label="Väska">${bagOpts(p.bagId)}</select>` : ''}
      ${packFilter.by === 'bag' ? `<select data-act="moveOwner" data-id="${p.id}" aria-label="Vem">${ownerOpts(p.ownerId)}</select>` : ''}
      <button class="x" data-act="delPack" data-id="${p.id}" aria-label="Ta bort">×</button>
    </li>`;
  };

  let groups;
  if (packFilter.by === 'bag') {
    groups = [...t.bags.map((b) => ({ title: bagLabel(t, b), items: visible.filter((p) => p.bagId === b.id) })), { title: '❔ Ingen väska vald', items: visible.filter((p) => !p.bagId || !t.bags.some((b) => b.id === p.bagId)) }];
  } else {
    groups = [{ title: '👨‍👩‍👧‍👧 Gemensamt', items: visible.filter((p) => !p.ownerId) }, ...travelers.map((m) => ({ title: m.name, color: m.color, items: visible.filter((p) => p.ownerId === m.id) }))];
  }
  groups = groups.filter((g) => g.items.length);

  const bagsCard = t.bags.length ? `<div class="card"><div class="spread"><h2 style="margin:0">Väskor (${t.bags.length})</h2><a class="btn sm" href="#/trip/${t.id}/edit">Ändra antal</a></div>
    <div class="bags" style="margin-top:.6rem">${t.bags.map((b) => {
      const its = t.packing.filter((p) => p.bagId === b.id);
      const type = bagType(b.typeId);
      return `<div class="bag"><div class="n">${type?.icon || '👜'} ${esc(b.name)}</div>
        <div class="muted small">${its.filter((p) => p.packed).length}/${its.length} packat${type?.note ? ` · ${esc(type.note)}` : ''}</div>
        <select data-act="bagOwner" data-id="${b.id}" aria-label="Vems väska">${ownerOpts(b.ownerId)}</select></div>`;
    }).join('')}</div></div>` : `<div class="alert">Inga väskor valda för resan. <a href="#/trip/${t.id}/edit">Välj väskor</a> för att kunna fördela packningen.</div>`;

  return `
    ${bagsCard}
    <div class="card">
      <form class="addbar" data-form="addPack">
        <input name="text" placeholder="Lägg till sak…" required autocomplete="off">
        <input name="qty" type="number" min="1" value="1" aria-label="Antal" style="max-width:5rem">
        <select name="ownerId" aria-label="Vem">${ownerOpts(packFilter.who !== 'alla' && packFilter.who !== 'gemensamt' ? packFilter.who : '')}</select>
        ${t.bags.length ? `<select name="bagId" aria-label="Väska"><option value="auto">Väska: automatiskt</option>${t.bags.map((b) => `<option value="${b.id}">${esc(bagLabel(t, b))}</option>`).join('')}</select>` : ''}
        <button class="btn primary">Lägg till</button>
      </form>
      <div class="row" style="margin-top:.6rem">
        <button class="btn sm" data-act="suggest">✨ Föreslå saker</button>
        ${t.packing.some((p) => p.packed) ? '<button class="btn sm ghost" data-act="unpackAll">Avmarkera allt (till hemresan)</button>' : ''}
      </div>
    </div>
    <div class="filters">
      ${[['alla', 'Alla'], ['gemensamt', 'Gemensamt'], ...travelers.map((m) => [m.id, m.name])].map(([k, l]) => `<button class="btn sm ${packFilter.who === k ? 'on' : ''}" data-act="filterWho" data-k="${k}">${esc(l)}</button>`).join('')}
      <span class="spacer"></span>
      <button class="btn sm ${packFilter.by === 'person' ? 'on' : ''}" data-act="groupBy" data-k="person">Per person</button>
      <button class="btn sm ${packFilter.by === 'bag' ? 'on' : ''}" data-act="groupBy" data-k="bag">Per väska</button>
    </div>
    ${visible.length ? `<div class="row small muted" style="margin-bottom:.8rem"><div class="progress" style="flex:1"><span style="width:${(packed / visible.length) * 100}%"></span></div>${packed}/${visible.length} packat</div>` : ''}
    ${groups.map((g) => `<div class="card"><h3>${g.color ? `<span class="dot" style="background:${g.color}"></span> ` : ''}${esc(g.title)} <span class="muted small">${g.items.filter((p) => p.packed).length}/${g.items.length}</span></h3>
      <ul class="list">${g.items.sort((a, b) => a.packed - b.packed).map(itemHtml).join('')}</ul></div>`).join('')
      || '<div class="card empty">Packlistan är tom. Tryck på ✨ Föreslå saker för en startlista.</div>'}`;
}

function tabTodos(t) {
  return `
    <div class="card">
      <form class="addbar" data-form="addTodo"><input name="text" placeholder="Lägg till uppgift…" required autocomplete="off"><button class="btn primary">Lägg till</button></form>
      ${!t.todos.length ? '<div class="row" style="margin-top:.6rem"><button class="btn sm" data-act="defaultTodos">✨ Lägg till vanliga förberedelser</button></div>' : ''}
    </div>
    <div class="card"><ul class="list">${t.todos.map((x) => `
      <li class="item ${x.done ? 'done' : ''}">
        <input type="checkbox" data-act="toggleTodo" data-id="${x.id}" ${x.done ? 'checked' : ''}>
        <div class="txt"><span class="name">${esc(x.text)}</span></div>
        <button class="x" data-act="delTodo" data-id="${x.id}" aria-label="Ta bort">×</button>
      </li>`).join('') || '<li class="empty">Inget att göra än.</li>'}</ul></div>`;
}

function viewSettings() {
  return `
    <h1>Inställningar</h1>
    ${Sync.settingsHtml()}
    <div class="card">
      <h2>Familjen</h2>
      <p class="muted small" style="margin-top:0">Passets giltighet används för att varna inför resor.</p>
      <ul class="list">${state.members.map((m) => `
        <li class="spread"><span><span class="dot" style="background:${m.color}"></span> <strong>${esc(m.name)}</strong>
          <span class="muted small">${m.passportExpiry ? `Pass t.o.m. ${fmtDate(m.passportExpiry, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Passdatum saknas'}</span></span>
          <button class="btn sm" data-act="editMember" data-id="${m.id}">Ändra</button></li>`).join('')}</ul>
      <button class="btn sm" data-act="addMember" style="margin-top:.5rem">＋ Lägg till person</button>
    </div>
    <div class="card">
      <h2>Väsktyper</h2>
      <p class="muted small" style="margin-top:0">De väskor ni brukar resa med. När du skapar en resa väljer du hur många av varje som får följa med.</p>
      <ul class="list">${state.bagTypes.map((b) => `
        <li class="spread"><span>${b.icon} <strong>${esc(b.name)}</strong> <span class="muted small">${b.shared ? 'gemensam' : 'personlig'}${b.note ? ` · ${esc(b.note)}` : ''}</span></span>
          <button class="btn sm" data-act="editBagType" data-id="${b.id}">Ändra</button></li>`).join('')}</ul>
      <button class="btn sm" data-act="addBagType" style="margin-top:.5rem">＋ Ny väsktyp</button>
    </div>
    <div class="card">
      <h2>Säkerhetskopiera</h2>
      <p class="muted small" style="margin-top:0">Spara all data som en fil, eller läs in en tidigare kopia.</p>
      <div class="row">
        <button class="btn" data-act="export">⬇️ Exportera</button>
        <label class="btn">⬆️ Importera<input type="file" accept="application/json,.json" data-act="import" hidden></label>
      </div>
    </div>
    <p class="muted small">Väderdata från <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>.</p>`;
}

function memberForm(m) {
  const isNew = !m;
  openForm({
    title: isNew ? 'Ny person' : `Ändra ${m.name}`,
    fields: [
      { name: 'name', label: 'Namn', value: m?.name, required: true },
      { name: 'passportExpiry', label: 'Passet gäller till', type: 'date', value: m?.passportExpiry },
      { name: 'color', label: 'Färg', type: 'select', value: m?.color || COLORS[state.members.length % COLORS.length], options: COLORS.map((c, i) => ({ value: c, label: ['Blå', 'Rosa', 'Grön', 'Orange', 'Lila', 'Turkos'][i] })) },
    ],
    onSubmit: (d) => {
      if (isNew) state.members.push({ id: uid(), ...d });
      else Object.assign(m, d);
      save(); render();
    },
    onDelete: isNew || state.members.length <= 1 ? null : () => {
      state.members = state.members.filter((x) => x.id !== m.id);
      state.trips.forEach((t) => {
        t.travelers = t.travelers.filter((id) => id !== m.id);
        t.packing.forEach((p) => { if (p.ownerId === m.id) p.ownerId = null; });
        t.bags.forEach((b) => { if (b.ownerId === m.id) b.ownerId = null; });
      });
      save(); render();
    },
  });
}

function bagTypeForm(b) {
  const isNew = !b;
  openForm({
    title: isNew ? 'Ny väsktyp' : 'Ändra väsktyp',
    fields: [
      { name: 'name', label: 'Namn', value: b?.name, required: true, placeholder: 't.ex. Polisväska' },
      { type: 'row', fields: [
        { name: 'icon', label: 'Ikon', value: b?.icon || '👜', attrs: 'maxlength="4"' },
        { name: 'shared', label: 'Typ', type: 'select', value: b ? String(b.shared) : 'false', options: [{ value: 'true', label: 'Gemensam' }, { value: 'false', label: 'Personlig' }] },
      ] },
      { name: 'note', label: 'Notering', value: b?.note, placeholder: 'Handbagage, max 8 kg, 55×40×20…' },
    ],
    onSubmit: (d) => {
      d.shared = d.shared === 'true';
      if (isNew) state.bagTypes.push({ id: uid(), ...d });
      else Object.assign(b, d);
      save(); render();
    },
    onDelete: isNew ? null : () => {
      state.bagTypes = state.bagTypes.filter((x) => x.id !== b.id);
      state.trips.forEach((t) => {
        const gone = new Set(t.bags.filter((x) => x.typeId === b.id).map((x) => x.id));
        t.bags = t.bags.filter((x) => !gone.has(x.id));
        t.packing.forEach((p) => { if (gone.has(p.bagId)) p.bagId = null; });
      });
      save(); render();
    },
  });
}

// ---------- Kalenderexport ----------
function exportIcs(t) {
  const dt = (s) => s.replace(/[-:]/g, '').slice(0, 13) + '00';
  const icsEsc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const events = t.bookings.filter((b) => b.start).map((b) => {
    const type = BOOKING_TYPES[b.type] || BOOKING_TYPES.ovrigt;
    const end = b.end && b.end > b.start ? b.end : b.start;
    const desc = [b.code && `Bokningskod: ${b.code}`, b.provider, b.seats && `Platser: ${b.seats}`, b.notes].filter(Boolean).join('\n');
    return ['BEGIN:VEVENT', `UID:${b.id}@travelpartner`, `DTSTAMP:${stamp}`, `DTSTART:${dt(b.start)}`, `DTEND:${dt(end)}`,
      `SUMMARY:${icsEsc(`${type.icon} ${b.title || type.label}${b.from || b.to ? ` ${[b.from, b.to].filter(Boolean).join('–')}` : ''}`)}`,
      `DESCRIPTION:${icsEsc(desc)}`, 'END:VEVENT'].join('\r\n');
  });
  const stays = t.stops.filter((s) => s.checkIn).map((s) => ['BEGIN:VEVENT', `UID:${s.id}@travelpartner`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${s.checkIn.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${(s.checkOut || addDays(s.checkIn, 1)).replace(/-/g, '')}`,
    `SUMMARY:${icsEsc(`🏨 ${s.hotel || 'Boende'} ${s.place?.name || ''}`)}`, `DESCRIPTION:${icsEsc([s.code && `Bokningskod: ${s.code}`, s.address].filter(Boolean).join('\n'))}`,
    'END:VEVENT'].join('\r\n'));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Travelpartner//SV', ...events, ...stays, 'END:VCALENDAR'].join('\r\n');
  download(`${t.name}.ics`, ics, 'text/calendar');
}

function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name.replace(/[\\/:*?"<>|]/g, '_');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Händelser ----------
function currentTrip() {
  const [, view, id] = (location.hash || '').split('/');
  return view === 'trip' ? getTrip(id) : null;
}

function bind(root) {
  bindTripForm(root);

  const notes = $('[data-notes]', root);
  if (notes) notes.addEventListener('input', () => { currentTrip().notes = notes.value; clearTimeout(notes._t); notes._t = setTimeout(save, 400); });

  $$('form[data-form]', root).forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = currentTrip();
    const text = f.elements.text.value.trim();
    if (!text) return;
    if (f.dataset.form === 'addPack') {
      const ownerId = f.elements.ownerId.value || null;
      const bagSel = f.elements.bagId?.value;
      t.packing.push({ id: uid(), text, qty: Math.max(1, Number(f.elements.qty.value) || 1), ownerId, bagId: !bagSel || bagSel === 'auto' ? defaultBagFor(t, ownerId) : bagSel, packed: false });
    } else {
      t.todos.push({ id: uid(), text, done: false });
    }
    save(); render();
    $(`form[data-form="${f.dataset.form}"] input[name=text]`)?.focus();
  }));
}


document.addEventListener('click', (e) => {
  const w = e.target.closest('button[data-wiz]');
  if (w) return wizAction(w);
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'file') return;
  const act = el.dataset.act, id = el.dataset.id, t = currentTrip();
  switch (act) {
    case 'copy': e.stopPropagation(); copy(el.dataset.text); return;
    case 'addBooking': return bookingForm(t, null);
    case 'editBooking': return bookingForm(t, t.bookings.find((b) => b.id === id));
    case 'ics': return exportIcs(t);
    case 'addStop': return stopForm(t, null);
    case 'editStop': return stopForm(t, t.stops.find((s) => s.id === id));
    case 'suggest': return addSuggestions(t);
    case 'unpackAll': if (confirm('Avmarkera alla packade saker?')) { t.packing.forEach((p) => { p.packed = false; }); save(); render(); } return;
    case 'delPack': t.packing = t.packing.filter((p) => p.id !== id); save(); render(); return;
    case 'delTodo': t.todos = t.todos.filter((x) => x.id !== id); save(); render(); return;
    case 'defaultTodos': t.todos = DEFAULT_TODOS(t).map((text) => ({ id: uid(), text, done: false })); save(); render(); return;
    case 'filterWho': packFilter.who = el.dataset.k; render(); return;
    case 'groupBy': packFilter.by = el.dataset.k; render(); return;
    case 'addMember': return memberForm(null);
    case 'editMember': return memberForm(member(id));
    case 'addBagType': return bagTypeForm(null);
    case 'editBagType': return bagTypeForm(bagType(id));
    case 'export': return download(`travelpartner-${today()}.json`, JSON.stringify(state, null, 2), 'application/json');
  }
});

document.addEventListener('change', (e) => {
  const w = e.target.closest('select[data-wiz], input[data-wiz]');
  if (w) return wizAction(w);
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id, t = currentTrip();
  const item = t?.packing.find((p) => p.id === id);
  switch (act) {
    case 'togglePack': item.packed = el.checked; break;
    case 'moveBag': item.bagId = el.value || null; break;
    case 'moveOwner': item.ownerId = el.value || null; break;
    case 'bagOwner': t.bags.find((b) => b.id === id).ownerId = el.value || null; break;
    case 'toggleTodo': t.todos.find((x) => x.id === id).done = el.checked; break;
    case 'import': return importFile(el.files[0]);
    default: return;
  }
  save(); render();
});

async function importFile(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.trips) || !Array.isArray(data.members)) throw new Error('Fel format');
    const replace = confirm(`Filen innehåller ${data.trips.length} resor.\n\nOK = slå ihop med det som finns här (samma resa skrivs över med filens version)\nAvbryt = avbryt importen`);
    if (!replace) return;
    for (const m of data.members) if (!member(m.id)) state.members.push(m);
    for (const b of data.bagTypes || []) if (!bagType(b.id)) state.bagTypes.push(b);
    for (const t of data.trips) {
      const i = state.trips.findIndex((x) => x.id === t.id);
      if (i >= 0) state.trips[i] = t; else state.trips.push(t);
    }
    save(); render(); toast('Importerat!');
  } catch (err) { alert(`Kunde inte importera: ${err.message}`); }
}

window.addEventListener('hashchange', (e) => {
  // Ny guide varje gång man kommer till "Ny resa" från en annan sida.
  if (location.hash === '#/new' && !String(e.oldURL).endsWith('#/new')) draft = null;
  render(); window.scrollTo(0, 0);
});
render();
Sync.init();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Notis trycktes medan appen var öppen: hoppa till rätt flik.
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'open' && e.data.url) location.href = e.data.url;
  });
}
