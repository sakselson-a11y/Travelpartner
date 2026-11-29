/* Synk mellan familjens telefoner via Supabase.
 *
 * Appens data (state) är ett nästlat objekt. Här plattas det ut till små poster
 * ("member:sven", "trip:x1", "pack:y2" …) som var och en blir en rad i tabellen items.
 * Ändringar skickas per post, så två personer kan bocka av packlistan samtidigt.
 *
 * - Offline först: allt sparas lokalt som vanligt och skickas när nätet finns.
 * - "snap" håller ett fingeravtryck av varje post som den senast synkades. Skiljer sig
 *   den lokala posten från snap har den ändrats här och ska skickas upp.
 * - Krockar: den senaste ändringen av samma post vinner. Olika poster krockar aldrig.
 * - Raderingar skickas som deleted=true så att telefoner som var offline också får dem.
 */
'use strict';

const Sync = (() => {
  const META_KEY = 'travelpartner.sync';
  const CFG_KEY = 'travelpartner.cfg';
  const CODE_KEY = 'travelpartner.pendingJoin';
  const CHILD = { bag: 'bags', booking: 'bookings', stop: 'stops', pack: 'packing', todo: 'todos' };

  let client = null;
  let session = null;
  let family = null;
  let channel = null;
  let meta = loadMeta();
  let status = 'off';
  let message = '';
  let pushTimer = null;
  let pushing = false;
  let pushAgain = false;
  let queue = [];
  let queueFirst = false;

  // ---------- Hjälp ----------
  function loadMeta() {
    try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch { return {}; }
  }
  function saveMeta() {
    try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* full lagring */ }
  }
  function cfg() {
    let local = {};
    try { local = JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { /* */ }
    const c = window.TRAVELPARTNER_CONFIG || {};
    return { url: (local.url || c.supabaseUrl || '').trim(), key: (local.key || c.supabaseAnonKey || '').trim(), fromFile: !!c.supabaseUrl && !local.url };
  }

  // Stabil serialisering (jsonb i Postgres ändrar ordningen på nycklar).
  function canon(v) {
    if (v === undefined) return 'null';
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v);
  }
  // Kort fingeravtryck (cyrb53) så att snap inte tar för mycket plats.
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const sigOf = (tripId, data) => hash(canon([tripId ?? null, data]));

  // ---------- Platta ut / bygga ihop ----------
  function flatten(s) {
    const m = new Map();
    const put = (kind, data, tripId = null) => {
      const key = `${kind}:${data.id}`;
      m.set(key, { key, kind, trip_id: tripId, data, sig: sigOf(tripId, data) });
    };
    s.members.forEach((x) => put('member', x));
    s.bagTypes.forEach((x) => put('bagtype', x));
    for (const t of s.trips) {
      const { bags, bookings, stops, packing, todos, ...rest } = t;
      put('trip', rest);
      for (const [kind, prop] of Object.entries(CHILD)) (t[prop] || []).forEach((x) => put(kind, x, t.id));
    }
    return m;
  }

  function unflatten(m) {
    const s = { version: 1, members: [], bagTypes: [], trips: [] };
    const trips = new Map();
    for (const r of m.values()) {
      if (r.kind === 'trip') trips.set(r.data.id, { ...r.data, bags: [], bookings: [], stops: [], packing: [], todos: [] });
    }
    for (const r of m.values()) {
      if (r.kind === 'member') s.members.push(r.data);
      else if (r.kind === 'bagtype') s.bagTypes.push(r.data);
      else if (CHILD[r.kind]) trips.get(r.trip_id)?.[CHILD[r.kind]].push(r.data);
    }
    s.trips = [...trips.values()];
    return s;
  }

  // ---------- Ta emot ändringar ----------
  // Uppdatera inte skärmen mitt i ett formulär eller när någon skriver.
  function busy() {
    if ($('#dialog')?.open) return true;
    // guiden/redigering av resa, och inloggningsfälten under inställningar
    if (/^#\/(new|trip\/[^/]+\/edit)/.test(location.hash)) return true;
    return !!document.activeElement?.matches?.('#app input[id^="sb-"]');
  }

  function flushQueue() {
    if (!queue.length || busy()) return;
    const rows = queue, first = queueFirst;
    queue = []; queueFirst = false;
    applyRemote(rows, first);
  }

  function applyRemote(rows, first = false, force = false) {
    if (!rows.length) return;
    if (!force && busy()) { queue.push(...rows); queueFirst = queueFirst || first; return; }
    meta.snap = meta.snap || {};
    const flat = flatten(state);
    let changed = false;
    for (const r of rows) {
      const local = flat.get(r.id);
      const snap = meta.snap[r.id];
      const localChanged = !first && local && local.sig !== snap;
      const locallyDeleted = !first && !local && snap !== undefined;
      if (r.deleted) {
        if (local && !localChanged) { flat.delete(r.id); changed = true; }
        delete meta.snap[r.id];
      } else {
        const sig = sigOf(r.trip_id, r.data);
        if (!localChanged && !locallyDeleted && (!local || local.sig !== sig)) {
          flat.set(r.id, { key: r.id, kind: r.kind, trip_id: r.trip_id, data: r.data, sig });
          changed = true;
        }
        meta.snap[r.id] = sig;
      }
      if (r.updated_at && r.updated_at > (meta.lastPull || '')) meta.lastPull = r.updated_at;
    }
    saveMeta();
    if (changed) {
      state = unflatten(flat);
      persist();
      render();
    }
  }

  // ---------- Skicka ändringar ----------
  function changed() {
    if (!family) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 400);
  }

  async function push() {
    if (!client || !family || !meta.synced) return;
    if (pushing) { pushAgain = true; return; }
    pushing = true;
    try {
      meta.snap = meta.snap || {};
      const flat = flatten(state);
      const ups = [];
      for (const r of flat.values()) {
        if (meta.snap[r.key] !== r.sig) ups.push({ row: { family_id: family.id, id: r.key, kind: r.kind, trip_id: r.trip_id, data: r.data, deleted: false }, sig: r.sig });
      }
      for (const k of Object.keys(meta.snap)) {
        if (!flat.has(k)) ups.push({ row: { family_id: family.id, id: k, kind: k.split(':')[0], trip_id: null, data: {}, deleted: true }, sig: null });
      }
      if (ups.length) setStatus('busy');
      for (let i = 0; i < ups.length; i += 500) {
        const chunk = ups.slice(i, i + 500);
        const { error } = await client.from('items').upsert(chunk.map((u) => u.row), { onConflict: 'family_id,id' });
        if (error) throw error;
        chunk.forEach((u) => { if (u.row.deleted) delete meta.snap[u.row.id]; else meta.snap[u.row.id] = u.sig; });
        saveMeta();
      }
      setStatus('ok');
    } catch (e) {
      console.warn('Synk: kunde inte skicka', e);
      setStatus(navigator.onLine ? 'err' : 'offline', e.message);
    } finally {
      pushing = false;
      if (pushAgain) { pushAgain = false; changed(); }
    }
  }

  // ---------- Hämta ----------
  let pulling = false;
  let pullAgain = false;
  async function pull() {
    if (!client || !family) return;
    if (pulling) { pullAgain = true; return; }
    pulling = true;
    setStatus('busy');
    try {
      const first = !meta.synced;
      const since = !first && meta.lastPull ? new Date(new Date(meta.lastPull).getTime() - 60e3).toISOString() : null;
      const rows = [];
      for (let from = 0; ; from += 1000) {
        let q = client.from('items').select('id,kind,trip_id,data,deleted,updated_at').eq('family_id', family.id);
        q = since ? q.gte('updated_at', since).order('updated_at') : q.order('created_at');
        const { data, error } = await q.order('id').range(from, from + 999);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) break;
      }
      // Första synken: det som redan finns i molnet vinner, det som bara finns här laddas upp.
      applyRemote(first ? rows.filter((r) => !r.deleted) : rows, first, first);
      if (first) {
        rows.filter((r) => r.deleted).forEach((r) => { if (meta.snap) delete meta.snap[r.id]; });
        meta.synced = true;
        saveMeta();
      }
      await push();
      if (status === 'busy') setStatus('ok');
    } catch (e) {
      console.warn('Synk: kunde inte hämta', e);
      setStatus(navigator.onLine ? 'err' : 'offline', e.message);
    } finally {
      pulling = false;
      if (pullAgain) { pullAgain = false; pull(); }
    }
  }

  // ---------- Start / stopp ----------
  function start(f) {
    family = f;
    if (meta.familyId !== f.id) meta = { familyId: f.id, snap: {}, lastPull: null, synced: false };
    saveMeta();
    if (channel) client.removeChannel(channel);
    channel = client.channel(`items-${f.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items', filter: `family_id=eq.${f.id}` }, (p) => {
        if (p.new?.id && meta.synced) applyRemote([p.new]);
      })
      .subscribe((st) => { if (st === 'SUBSCRIBED') pull(); });
    pull();
  }

  function stop() {
    if (channel && client) client.removeChannel(channel);
    channel = null;
    family = null;
    setStatus('off');
  }

  async function init() {
    handleInviteLink();
    const c = cfg();
    if (!c.url || !c.key) { setStatus('off'); return; }
    if (!window.supabase?.createClient) { setStatus('err', 'Supabase-biblioteket kunde inte laddas'); return; }
    try {
      client = window.supabase.createClient(c.url, c.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'travelpartner.auth' } });
    } catch (e) { setStatus('err', `Fel i Supabase-inställningarna: ${e.message}`); return; }
    client.auth.onAuthStateChange((event, s) => {
      session = s;
      if (event === 'SIGNED_OUT') { stop(); refreshSettings(); }
    });
    const { data } = await client.auth.getSession();
    session = data.session;
    if (session) await afterLogin();
    else setStatus('off');
    refreshSettings();
  }

  async function afterLogin() {
    const code = localStorage.getItem(CODE_KEY);
    if (code) {
      const { error } = await client.rpc('join_family', { code });
      if (error) toast(`Kunde inte gå med: ${error.message}`);
      localStorage.removeItem(CODE_KEY);
    }
    const { data, error } = await client.from('family_members').select('joined_at, families(id,name,join_code)').eq('user_id', session.user.id).order('joined_at').limit(1);
    if (error) { setStatus('err', error.message); return; }
    if (data?.[0]?.families) start(data[0].families);
    else setStatus('off');
  }

  // Inbjudningslänk: #/join/<base64 av {u, k, c}>
  function handleInviteLink() {
    const m = location.hash.match(/^#\/join\/(.+)$/);
    if (!m) return;
    try {
      const inv = JSON.parse(atob(decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '/')));
      if (inv.u && inv.k) localStorage.setItem(CFG_KEY, JSON.stringify({ url: inv.u, key: inv.k }));
      if (inv.c) localStorage.setItem(CODE_KEY, inv.c);
      setTimeout(() => toast('Inbjudan sparad – logga in eller skapa konto'), 300);
    } catch { setTimeout(() => toast('Ogiltig inbjudningslänk'), 300); }
    history.replaceState(null, '', '#/settings');
  }

  function inviteLink() {
    const c = cfg();
    const b64 = btoa(JSON.stringify({ u: c.url, k: c.key, c: family.join_code })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${location.origin}${location.pathname}#/join/${b64}`;
  }

  // ---------- Status & UI ----------
  function setStatus(s, msg = '') {
    status = s;
    message = msg;
    const el = $('#syncstatus');
    if (!el) return;
    const labels = { ok: 'Synkad', busy: 'Synkar…', err: 'Synkfel', offline: 'Offline' };
    el.hidden = !labels[s];
    el.className = `sync-dot ${s === 'offline' ? 'err' : s}`;
    el.textContent = labels[s] || '';
    el.title = msg || labels[s] || '';
    const lbl = $('#sync-label');
    if (lbl) lbl.innerHTML = statusLabel();
  }

  function statusLabel() {
    return { ok: '✅ Synkad', busy: '🔄 Synkar…', err: `⚠️ Synkfel${message ? `: ${esc(message)}` : ''}`, offline: '📴 Offline – ändringar skickas när nätet är tillbaka' }[status] || '';
  }

  function refreshSettings() {
    if (location.hash.startsWith('#/settings') && !$('#dialog')?.open) render();
  }

  function settingsHtml() {
    const c = cfg();
    const pending = localStorage.getItem(CODE_KEY);
    let body;
    if (!c.url || !c.key) {
      body = `<p class="muted small" style="margin-top:0">Koppla appen till ett gratis Supabase-projekt så synkas resorna mellan allas telefoner. Se <strong>README</strong> för hur du skapar projektet. Har du fått en inbjudningslänk räcker det att öppna den.</p>
        <label class="field"><span>Project URL</span><input id="sb-url" placeholder="https://xxxx.supabase.co" autocomplete="off"></label>
        <label class="field"><span>Anon/publishable key</span><input id="sb-key" placeholder="eyJ… eller sb_publishable_…" autocomplete="off"></label>
        <button class="btn primary" data-sync="savecfg">Spara</button>`;
    } else if (!client) {
      body = `<div class="alert">${esc(message || 'Kunde inte starta synken.')}</div><button class="btn sm" data-sync="resetcfg">Ändra Supabase-inställningar</button>`;
    } else if (!session) {
      body = `${pending ? '<div class="alert">Du har en inbjudan. Logga in eller skapa ett konto så går du med i familjen.</div>' : ''}
        <p class="muted small" style="margin-top:0">Varje familjemedlem kan ha ett eget konto, eller så delar ni ett.</p>
        <label class="field"><span>E-post</span><input id="sb-email" type="email" autocomplete="username"></label>
        <label class="field"><span>Lösenord</span><input id="sb-pass" type="password" autocomplete="current-password" minlength="6"></label>
        <div class="row"><button class="btn primary" data-sync="login">Logga in</button><button class="btn" data-sync="signup">Skapa konto</button></div>
        ${c.fromFile ? '' : '<p style="margin-bottom:0"><button class="btn sm ghost" data-sync="resetcfg">Ändra Supabase-inställningar</button></p>'}`;
    } else if (!family) {
      body = `<p class="muted small" style="margin-top:0">Inloggad som ${esc(session.user.email)}.</p>
        <h3>Ny familj</h3>
        <p class="muted small">Resorna som finns på den här telefonen laddas upp.</p>
        <div class="row"><input id="sb-fname" placeholder="Familjens namn" value="Familjen" style="flex:1"><button class="btn primary" data-sync="create">Skapa familj</button></div>
        <h3 style="margin-top:1rem">…eller gå med i en befintlig</h3>
        <div class="row"><input id="sb-code" placeholder="Kod, t.ex. 3F9A1C2B" autocapitalize="characters" style="flex:1"><button class="btn" data-sync="join">Gå med</button></div>
        <p style="margin-bottom:0"><button class="btn sm ghost" data-sync="logout">Logga ut</button></p>`;
    } else {
      body = `<p style="margin-top:0"><strong>${esc(family.name)}</strong> · <span id="sync-label">${statusLabel()}</span></p>
        <p class="muted small">Inloggad som ${esc(session.user.email)}. Ändringar syns direkt på de andra telefonerna.</p>
        <p class="small">Familjekod: <button class="code" data-sync="copycode">${esc(family.join_code)}</button></p>
        <div class="row">
          <button class="btn primary" data-sync="invite">📨 Kopiera inbjudningslänk</button>
          <button class="btn" data-sync="sync">🔄 Synka nu</button>
          <button class="btn ghost" data-sync="logout">Logga ut</button>
        </div>
        <p class="muted small" style="margin-bottom:0">Skicka länken till Emma, Ester och Lykke. När de öppnar den och loggar in hamnar de i familjen. Lägg sedan appen på hemskärmen.</p>`;
    }
    return `<div class="card"><h2>🔄 Synk mellan telefoner</h2>${body}</div>`;
  }

  async function onAction(act, btn) {
    const val = (id) => ($(`#${id}`)?.value || '').trim();
    btn.disabled = true;
    try {
      switch (act) {
        case 'savecfg': {
          const url = val('sb-url').replace(/\/+$/, ''), key = val('sb-key');
          if (!/^https:\/\/.+/.test(url) || !key) { toast('Fyll i både URL och nyckel'); break; }
          localStorage.setItem(CFG_KEY, JSON.stringify({ url, key }));
          await init();
          break;
        }
        case 'resetcfg':
          if (!confirm('Glömma Supabase-inställningarna på den här telefonen? Resorna finns kvar lokalt.')) break;
          if (client) await client.auth.signOut().catch(() => {});
          localStorage.removeItem(CFG_KEY);
          stop(); client = null; session = null;
          break;
        case 'login':
        case 'signup': {
          const email = val('sb-email'), password = $('#sb-pass')?.value || '';
          if (!email || password.length < 6) { toast('E-post och lösenord (minst 6 tecken)'); break; }
          const res = act === 'login'
            ? await client.auth.signInWithPassword({ email, password })
            : await client.auth.signUp({ email, password });
          if (res.error) { toast(res.error.message); break; }
          session = res.data.session;
          if (!session) { alert('Kontot är skapat. Bekräfta via mejlet du fått och logga sedan in här.'); break; }
          await afterLogin();
          break;
        }
        case 'create': {
          const { data, error } = await client.rpc('create_family', { family_name: val('sb-fname') || 'Familjen' });
          if (error) { toast(error.message); break; }
          start(data);
          toast('Familjen skapad – resorna laddas upp');
          break;
        }
        case 'join': {
          const { data, error } = await client.rpc('join_family', { code: val('sb-code') });
          if (error) { toast(error.message); break; }
          start(data);
          toast(`Välkommen till ${data.name}!`);
          break;
        }
        case 'invite': await copy(inviteLink()); break;
        case 'copycode': await copy(family.join_code); break;
        case 'sync': await pull(); break;
        case 'logout':
          await client.auth.signOut();
          session = null; stop();
          toast('Utloggad – resorna finns kvar på telefonen');
          break;
      }
    } finally {
      btn.disabled = false;
      refreshSettings();
    }
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sync]');
    if (b) { e.preventDefault(); onAction(b.dataset.sync, b); }
  });
  document.addEventListener('focusout', () => setTimeout(flushQueue, 50));
  window.addEventListener('hashchange', () => setTimeout(flushQueue, 50));
  window.addEventListener('online', () => pull());
  window.addEventListener('offline', () => setStatus('offline'));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && family) pull(); });
  // dialogen stängs → ta emot det som väntat
  new MutationObserver(() => setTimeout(flushQueue, 50)).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });

  return { init, changed, settingsHtml, flatten, unflatten, applyRemote, get status() { return status; } };
})();
