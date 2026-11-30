/* Synk mellan familjens telefoner via Supabase.
 *
 * Appens data (state) är ett nästlat objekt. Här plattas det ut till små poster
 * ("member:sven", "trip:x1", "pack:y2" …) som var och en blir en rad i tabellen items.
 * Ändringar skickas per post, så två personer kan bocka av packlistan samtidigt.
 *
 * Samma Supabase-projekt och konton som Hundappen. Familjen = hushållet i Hundappen
 * (fasta medlemmar; hundvakter med slutdatum ser inte resorna).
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
        if (meta.snap[r.key] !== r.sig) ups.push({ row: { household_id: family.id, id: r.key, kind: r.kind, trip_id: r.trip_id, data: r.data, deleted: false }, sig: r.sig });
      }
      for (const k of Object.keys(meta.snap)) {
        if (!flat.has(k)) ups.push({ row: { household_id: family.id, id: k, kind: k.split(':')[0], trip_id: null, data: {}, deleted: true }, sig: null });
      }
      if (ups.length) setStatus('busy');
      for (let i = 0; i < ups.length; i += 500) {
        const chunk = ups.slice(i, i + 500);
        const { error } = await client.from('travel_items').upsert(chunk.map((u) => u.row), { onConflict: 'household_id,id' });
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
        let q = client.from('travel_items').select('id,kind,trip_id,data,deleted,updated_at').eq('household_id', family.id);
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
    channel = client.channel(`travel-${f.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'travel_items', filter: `household_id=eq.${f.id}` }, (p) => {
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

  // Familjen = de hushåll i Hundappen där man är fast medlem.
  let households = [];
  let otpEmail = '';

  async function afterLogin() {
    const { data, error } = await client.from('household_members')
      .select('household_id, joined_at, households(id,name)')
      .eq('user_id', session.user.id).is('expires_at', null).order('joined_at');
    if (error) { setStatus('err', error.message); return; }
    households = (data || []).map((r) => r.households).filter(Boolean);
    const chosen = households.find((h) => h.id === meta.familyId) || households[0];
    if (chosen) start(chosen);
    else setStatus('off');
    await checkPush();
  }

  // ---------- Påminnelser (pushnotiser) ----------
  // 'on' | 'off' | 'denied' | 'unsupported' | 'needs-install'
  let pushState = 'off';

  function pushSupport() {
    if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'ok';
    // iPhone/iPad: notiser fungerar bara när appen är tillagd på hemskärmen.
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    return ios && !standalone ? 'needs-install' : 'unsupported';
  }

  async function checkPush() {
    const sup = pushSupport();
    if (sup !== 'ok') { pushState = sup; return; }
    if (Notification.permission === 'denied') { pushState = 'denied'; return; }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      pushState = sub && localStorage.getItem('travelpartner.push') === 'on' ? 'on' : 'off';
    } catch { pushState = 'off'; }
  }

  function b64ToBytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function enablePush() {
    const sup = pushSupport();
    if (sup === 'needs-install') { alert('På iPhone fungerar påminnelser bara när appen ligger på hemskärmen.\n\nTryck på dela-knappen i Safari → "Lägg till på hemskärmen", öppna appen därifrån och slå på påminnelser igen.'); return; }
    if (sup !== 'ok') { toast('Den här webbläsaren stöder inte notiser'); return; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { pushState = perm === 'denied' ? 'denied' : 'off'; toast('Notiser är inte tillåtna'); return; }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      // Samma publika nyckel som Hundappen.
      const { data, error } = await client.functions.invoke('vapid-public-key', { method: 'GET' });
      if (error || !data?.publicKey) throw new Error('Kunde inte hämta notisnyckeln');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(data.publicKey) });
    }
    const j = sub.toJSON();
    const { error } = await client.from('travel_push_subscriptions').upsert({
      user_id: session.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
      user_agent: navigator.userAgent.slice(0, 200), failure_count: 0,
    }, { onConflict: 'endpoint' });
    if (error) throw error;
    localStorage.setItem('travelpartner.push', 'on');
    pushState = 'on';
    toast('🔔 Påminnelser påslagna på den här telefonen');
  }

  async function disablePush(quiet) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) {
        if (client && session) await client.from('travel_push_subscriptions').delete().eq('endpoint', sub.endpoint);
        await sub.unsubscribe();
      }
    } catch (e) { console.warn('Kunde inte stänga av notiser', e); }
    localStorage.removeItem('travelpartner.push');
    pushState = pushSupport() === 'ok' ? 'off' : pushSupport();
    if (!quiet) toast('Påminnelser avstängda');
  }

  function pushHtml() {
    const list = `<ul class="small muted" style="margin:.3rem 0 .8rem;padding-left:1.1rem">
      <li>✈️ Dags att checka in – 24 h före flyget</li>
      <li>🚗 Dags att åka mot flygplatsen – 3 h före (ändras per bokning)</li>
      <li>⛴️ Färjan går om 3 timmar (och tåg om du vill)</li>
      <li>🏨 Utcheckning kl 11 – 2 h innan</li>
      <li>🧳 Dags att packa – kl 18 två dagar före, med hur mycket var och en packat</li></ul>`;
    const state = {
      on: '<p style="margin:0 0 .5rem"><strong>✅ På</strong> för den här telefonen.</p><div class="row"><button class="btn ghost" data-sync="pushoff">Stäng av</button></div>',
      off: '<button class="btn primary" data-sync="pushon">🔔 Slå på påminnelser</button>',
      denied: '<div class="alert">Notiser är blockerade för appen. Tillåt dem i telefonens inställningar för webbläsaren/appen och försök igen.</div><button class="btn" data-sync="pushon">Försök igen</button>',
      'needs-install': '<div class="alert">På iPhone måste appen ligga på hemskärmen för att kunna visa notiser: Safari → dela-knappen → "Lägg till på hemskärmen". Öppna sedan appen därifrån.</div>',
      unsupported: '<div class="alert">Den här webbläsaren stöder inte notiser.</div>',
    }[pushState];
    return `<div class="card"><h2>🔔 Påminnelser</h2>
      <p class="muted small" style="margin-top:0">Alla i hushållet som slagit på påminnelser får dem, för familjens alla resor.</p>
      ${list}${state}</div>`;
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
    let body;
    if (!c.url || !c.key) {
      body = `<p class="muted small" style="margin-top:0">Fyll i Supabase-projektet (samma som Hundappen).</p>
        <label class="field"><span>Project URL</span><input id="sb-url" placeholder="https://xxxx.supabase.co" autocomplete="off"></label>
        <label class="field"><span>Publishable key</span><input id="sb-key" placeholder="sb_publishable_…" autocomplete="off"></label>
        <button class="btn primary" data-sync="savecfg">Spara</button>`;
    } else if (!client) {
      body = `<div class="alert">${esc(message || 'Kunde inte starta synken.')}</div>${c.fromFile ? '' : '<button class="btn sm" data-sync="resetcfg">Ändra Supabase-inställningar</button>'}`;
    } else if (!session && !otpEmail) {
      body = `<p class="muted small" style="margin-top:0">Logga in med samma e-post som i Hundappen. Du får en kod via mejl, inget lösenord behövs.</p>
        <label class="field"><span>E-post</span><input id="sb-email" type="email" autocomplete="email" inputmode="email"></label>
        <button class="btn primary" data-sync="sendcode">Skicka kod</button>`;
    } else if (!session) {
      body = `<p class="muted small" style="margin-top:0">Vi har mejlat en kod till <strong>${esc(otpEmail)}</strong>. Mejlet kommer från Hundappen.</p>
        <label class="field"><span>Kod</span><input id="sb-code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" class="code-input"></label>
        <div class="row"><button class="btn primary" data-sync="verify">Logga in</button><button class="btn ghost" data-sync="otpback">Annan e-post</button></div>`;
    } else if (!family) {
      body = `<p class="muted small" style="margin-top:0">Inloggad som ${esc(session.user.email)}.</p>
        <div class="alert">Du är inte fast medlem i något hushåll i Hundappen. Resorna delas med hushållet, så be den som äger hushållet att bjuda in dig där. Hundvakter med slutdatum har inte åtkomst.</div>
        <div class="row"><button class="btn" data-sync="sync">🔄 Försök igen</button><button class="btn ghost" data-sync="logout">Logga ut</button></div>`;
    } else {
      body = `<p style="margin-top:0"><strong>🏠 ${esc(family.name)}</strong> · <span id="sync-label">${statusLabel()}</span></p>
        <p class="muted small">Inloggad som ${esc(session.user.email)}. Alla fasta medlemmar i hushållet i Hundappen ser och ändrar resorna, och ändringar syns direkt på de andra telefonerna.</p>
        ${households.length > 1 ? `<label class="field"><span>Hushåll</span><select data-sync-household>${households.map((h) => `<option value="${h.id}" ${h.id === family.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></label>` : ''}
        <div class="row">
          <button class="btn" data-sync="sync">🔄 Synka nu</button>
          <button class="btn ghost" data-sync="logout">Logga ut</button>
        </div>`;
    }
    return `<div class="card"><h2>🔄 Synk mellan telefoner</h2>${body}</div>${family && session ? pushHtml() : ''}`;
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
        case 'sendcode': {
          const email = val('sb-email');
          if (!/.+@.+\..+/.test(email)) { toast('Skriv in din e-post'); break; }
          const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
          if (error) { toast(error.status === 429 ? 'För många försök – vänta en stund' : error.message); break; }
          otpEmail = email;
          break;
        }
        case 'verify': {
          const token = val('sb-code').replace(/\s/g, '');
          if (!token) { toast('Skriv in koden från mejlet'); break; }
          const { data, error } = await client.auth.verifyOtp({ email: otpEmail, token, type: 'email' });
          if (error) { toast('Fel eller för gammal kod'); break; }
          session = data.session;
          otpEmail = '';
          await afterLogin();
          if (family) toast(`Inloggad – synkar med ${family.name}`);
          break;
        }
        case 'otpback': otpEmail = ''; break;
        case 'sync': if (family) await pull(); else if (session) await afterLogin(); break;
        case 'pushon': await enablePush().catch((e) => { console.error(e); toast(`Kunde inte slå på: ${e.message}`); }); break;
        case 'pushoff': await disablePush(false); break;
        case 'logout':
          await disablePush(true);
          await client.auth.signOut();
          session = null; households = []; stop();
          toast('Utloggad – resorna finns kvar på telefonen');
          break;
      }
    } finally {
      btn.disabled = false;
      refreshSettings();
    }
  }

  document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-sync-household]');
    if (!sel) return;
    const h = households.find((x) => x.id === sel.value);
    if (h && h.id !== family?.id && confirm(`Byta till ${h.name}? Resorna på telefonen ersätts med det hushållets resor.`)) {
      // Rensa först så att resor från det förra hushållet inte laddas upp i det nya.
      state = defaultState();
      persist();
      start(h);
      refreshSettings();
    }
    else sel.value = family.id;
  });

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sync]');
    if (b) { e.preventDefault(); onAction(b.dataset.sync, b); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const map = { 'sb-email': 'sendcode', 'sb-code': 'verify' };
    const act = map[e.target.id];
    const btn = act && $(`[data-sync="${act}"]`);
    if (btn) { e.preventDefault(); btn.click(); }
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
