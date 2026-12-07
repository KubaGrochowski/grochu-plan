/* Grochu Plan — konto i synchronizacja zadań z Supabase (logowanie e-mailem i hasłem, Realtime) + wywołania funkcji ical.
   Bez zewnętrznych bibliotek: Supabase Auth (GoTrue), REST (PostgREST) i Edge Functions przez fetch.

   Zadania: stan jest spłaszczany do elementów (zadanie, ustawienia). Każdy element ma znacznik czasu ostatniej zmiany;
   przy łączeniu wygrywa nowszy (także usunięcia). W chmurze: tabela life_data, wiersz (user_id, section = 'todo').
   Kalendarz nie jest tu przechowywany — czyta go i zapisuje funkcja ical prosto w iCloud. */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://xumjkmfctdutouvfgzsh.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_EPRQnKETbD-CYt_TXALc8Q_v_PoC0yK'; // klucz publiczny (przeglądarkowy)
  const SECTION = 'todo';
  const AUTH_KEY = 'plancker.auth';
  const META_KEY = 'plancker.sync';
  const LOCAL = /[?&]local\b/.test(location.search) && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } };
  const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } };

  /* ---------- spłaszczanie stanu ---------- */
  function flatten(s) {
    const items = {};
    (s.todos || []).forEach(t => { items['t:' + t.id] = t; });
    Object.entries(s.cfg || {}).forEach(([k, v]) => { if (v != null) items['c:' + k] = v; });
    return items;
  }
  function unflatten(items) {
    const todos = [], cfg = {};
    Object.keys(items).forEach(k => {
      if (k.startsWith('t:')) todos.push(items[k]);
      else if (k.startsWith('c:')) cfg[k.slice(2)] = items[k];
    });
    return { todos, cfg };
  }
  const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
  const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  function merge(local, remote) {
    const items = {}, ts = {};
    const keys = new Set([...Object.keys(local.ts), ...Object.keys(remote.ts), ...Object.keys(local.items), ...Object.keys(remote.items)]);
    keys.forEach(k => {
      const lt = local.ts[k] || 0, rt = remote.ts[k] || 0;
      const src = lt > rt ? local : remote;
      ts[k] = Math.max(lt, rt);
      if (k in src.items) items[k] = src.items[k];
    });
    return { items, ts };
  }

  /* ---------- sieć ---------- */
  async function api(path, { method = 'GET', body, token, headers = {} } = {}) {
    const res = await fetch(SUPABASE_URL + path, {
      method,
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
      body: body == null ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) { }
    if (!res.ok) {
      const err = new Error(json?.msg || json?.message || json?.error_description || json?.error || `HTTP ${res.status}`);
      err.status = res.status; err.code = json?.error_code || json?.code; throw err;
    }
    return json;
  }

  /* ---------- sesja ---------- */
  let session = LOCAL ? { user_id: 'local', email: 'podglad@lokalny', access_token: 'x', expires_at: 9e12 } : read(AUTH_KEY);
  const saveSession = s => {
    session = s && { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), user_id: s.user?.id || session?.user_id, email: s.user?.email || session?.email };
    write(AUTH_KEY, session);
  };
  const SESSION_DEAD = /refresh_token_not_found|refresh_token_already_used|session_not_found|session_expired|user_not_found|invalid refresh token/i;
  let refreshing = null;
  async function token() {
    if (!session) throw Object.assign(new Error('Niezalogowany'), { status: 401 });
    if (session.expires_at - 60 > Date.now() / 1000) return session.access_token;
    if (!refreshing) {
      const rt = session.refresh_token;
      refreshing = (async () => {
        try {
          saveSession(await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: rt } }));
          wsSend({ topic: TOPIC, event: 'access_token', payload: { access_token: session.access_token } });
        } catch (e) {
          if ((e.status === 400 || e.status === 401) && SESSION_DEAD.test(`${e.code} ${e.message}`) && session?.refresh_token === rt) { saveSession(null); emit(); }
          throw e;
        } finally { refreshing = null; }
      })();
    }
    await refreshing;
    return session.access_token;
  }

  /* ---------- połączenie z aplikacją ---------- */
  let app = null;
  let status = 'idle', lastSync = null, lastError = '';
  const listeners = new Set();
  const emit = () => listeners.forEach(f => f());

  function meta() { return read(META_KEY) || { flat: null, ts: {}, dirty: false }; }
  function trackLocal() {
    const m = meta(), flat = flatten(app.getState()), now = Date.now();
    if (!m.flat) Object.keys(flat).forEach(k => { m.ts[k] = 1; });
    else new Set([...Object.keys(m.flat), ...Object.keys(flat)]).forEach(k => { if (!same(m.flat[k], flat[k])) { m.ts[k] = now; m.dirty = true; } });
    m.flat = flat;
    write(META_KEY, m);
  }

  let timer = null, running = null, localVersion = 0;
  function schedule(ms = 300) { clearTimeout(timer); if (session && !LOCAL) timer = setTimeout(sync, ms); }

  /* ---------- na żywo: Supabase Realtime ---------- */
  const TOPIC = 'realtime:plancker';
  let ws = null, hb = null, wsRef = 0, wsRetry = 0, wsTimer = null;
  const wsSend = m => { if (ws?.readyState === 1) ws.send(JSON.stringify({ ...m, ref: String(++wsRef) })); };
  function rtConnect() {
    if (!session || LOCAL || ws || !('WebSocket' in window)) return;
    clearTimeout(wsTimer);
    let sock;
    try { sock = new WebSocket(`${SUPABASE_URL.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${encodeURIComponent(SUPABASE_KEY)}&vsn=1.0.0`); }
    catch (_) { return rtRetry(); }
    ws = sock;
    sock.onopen = async () => {
      let tok; try { tok = await token(); } catch (_) { sock.close(); return; }
      sock.send(JSON.stringify({
        topic: TOPIC, event: 'phx_join', ref: String(++wsRef), join_ref: '1',
        payload: { access_token: tok, config: { broadcast: { self: false }, presence: { key: '' }, private: false,
          postgres_changes: [{ event: '*', schema: 'public', table: 'life_data', filter: `user_id=eq.${session.user_id}` }] } },
      }));
      clearInterval(hb);
      hb = setInterval(() => wsSend({ topic: 'phoenix', event: 'heartbeat', payload: {} }), 25000);
    };
    sock.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.topic !== TOPIC) return;
      if (m.event === 'postgres_changes') {
        const sec = m.payload?.data?.record?.section || m.payload?.data?.old_record?.section;
        if (!sec || sec === SECTION) schedule(0);
      } else if (m.event === 'phx_reply' && m.payload?.status === 'ok') { wsRetry = 0; schedule(0); }
      else if (m.event === 'phx_error' || m.event === 'phx_close') sock.close();
    };
    sock.onclose = () => { clearInterval(hb); if (ws === sock) { ws = null; rtRetry(); } };
    sock.onerror = () => { try { sock.close(); } catch (_) { } };
  }
  function rtRetry() { if (!session) return; clearTimeout(wsTimer); wsTimer = setTimeout(rtConnect, Math.min(30000, 1000 * 2 ** wsRetry++)); }
  function rtClose() { clearTimeout(wsTimer); clearInterval(hb); if (ws) { const s = ws; ws = null; s.onclose = null; try { s.close(); } catch (_) { } } }

  async function sync() {
    if (!session || !app || LOCAL) return;
    if (running) return running.then(() => sync());
    running = (async () => {
      status = 'syncing'; emit();
      try {
        const tok = await token();
        const rows = await api(`/rest/v1/life_data?select=data&user_id=eq.${session.user_id}&section=eq.${SECTION}`, { token: tok });
        const remote = rows?.[0]?.data?.items ? rows[0].data : { items: {}, ts: {} };
        trackLocal();
        const m = meta();
        const local = { items: m.flat, ts: m.ts };
        const merged = merge(local, remote);
        if (!same(merged.items, local.items)) app.applyState(unflatten(merged.items));
        const needPush = !same(merged, remote);
        write(META_KEY, { flat: merged.items, ts: merged.ts, dirty: needPush });
        const v = localVersion;
        if (needPush) {
          await api('/rest/v1/life_data?on_conflict=user_id,section', {
            method: 'POST', token: tok,
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { user_id: session.user_id, section: SECTION, data: merged, updated_at: new Date().toISOString() },
          });
        }
        if (localVersion === v) write(META_KEY, { ...meta(), dirty: false }); else schedule(0);
        status = 'ok'; lastSync = new Date(); lastError = '';
      } catch (e) {
        status = navigator.onLine === false || e instanceof TypeError ? 'offline' : 'error';
        lastError = e.message || String(e);
      } finally { running = null; emit(); }
    })();
    return running;
  }

  window.Cloud = {
    LOCAL,
    get user() { return session ? { email: session.email, id: session.user_id } : null; },
    get status() { return LOCAL ? 'ok' : status; },
    get lastSync() { return lastSync; },
    get lastError() { return lastError; },
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },

    attach(a) {
      app = a;
      if (!read(META_KEY)) trackLocal();
      navigator.storage?.persist?.().catch(() => { });
      if (session) { sync(); rtConnect(); }
      window.addEventListener('online', () => { schedule(0); rtConnect(); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) { schedule(0); rtConnect(); } });
      setInterval(() => { if (!document.hidden) schedule(0); }, 20000);
    },
    changed() { if (!app) return; localVersion++; trackLocal(); schedule(); },

    async signIn(email, password) {
      saveSession(await api('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } })); emit();
      write(META_KEY, null); if (app) trackLocal();
      await sync(); rtConnect();
    },
    async signUp(email, password) {
      const s = await api('/auth/v1/signup', { method: 'POST', body: { email, password } });
      if (!s?.access_token) throw Object.assign(new Error('Konto utworzone, ale wymaga potwierdzenia e-mailem'), { code: 'needs_confirm' });
      saveSession(s); emit();
      await sync(); rtConnect();
    },
    async signOut() {
      if (!session) return;
      await sync();
      if (status !== 'ok' && !LOCAL) throw new Error('Brak połączenia — najpierw trzeba wysłać zmiany do chmury.');
      try { await api('/auth/v1/logout', { method: 'POST', token: session.access_token }); } catch (_) { }
      rtClose();
      saveSession(null); write(META_KEY, null);
      status = 'idle'; lastSync = null; emit();
    },
    syncNow: () => sync(),

    // Funkcja serwerowa (ical). Błąd ma .status i .code (np. not_connected, icloud_auth).
    async fn(name, body) {
      if (LOCAL && window.MockCal) return window.MockCal(body);
      const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', Authorization: 'Bearer ' + await token() },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) { }
      if (!res.ok) {
        const err = new Error(json?.error || json?.message || json?.msg || `HTTP ${res.status}`);
        err.status = res.status; err.code = json?.code || (res.status === 404 ? 'no_function' : '');
        throw err;
      }
      return json;
    },
  };
})();
