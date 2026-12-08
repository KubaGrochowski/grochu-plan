/* Grochu Plan — To do + Kalendarz iPhone'a (iCloud). Czysty JS, bez bibliotek. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'plancker.state.v1', CALKEY = 'plancker.cal.v1';
  const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Warsaw'; } catch (_) { return 'Europe/Warsaw'; } })();
  const DAY = 864e5;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /* ================= daty ================= */
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  const todayS = () => ymd(new Date());
  const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
  const MGEN = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
  const WD = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const hm = ms => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const longDay = s => { const d = parseYmd(s); return `${WD[d.getDay()]}, ${d.getDate()} ${MGEN[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}`; };
  function relDay(s) {
    const t = todayS();
    if (s === t) return 'Dziś';
    if (s === addDays(t, 1)) return 'Jutro';
    if (s === addDays(t, -1)) return 'Wczoraj';
    const d = parseYmd(s), diff = Math.round((d - parseYmd(t)) / DAY);
    if (diff > 1 && diff < 7) return cap(WD[d.getDay()]);
    return `${d.getDate()} ${MGEN[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : ''}`;
  }
  const fmtDur = ms => { const m = Math.round(ms / 60000); if (m < 60) return m + ' min'; const h = Math.floor(m / 60), r = m % 60; return h + ' h' + (r ? ' ' + r + ' min' : ''); };
  const atTime = (s, t) => { const d = parseYmd(s); const [h, m] = t.split(':').map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };
  const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const mkToDate = mk => { const [y, m] = mk.split('-').map(Number); return new Date(y, m - 1, 1); };
  const shiftMonth = (mk, n) => { const d = mkToDate(mk); d.setMonth(d.getMonth() + n); return monthKey(d); };
  const gridStart = mk => { const d = mkToDate(mk); d.setDate(1 - ((d.getDay() + 6) % 7)); return d; };

  /* ================= zadania powtarzalne ================= */
  // rep = { f: 'daily' | 'workdays' | 'weekly' | 'monthly', days: [0..6] (weekly, 0 = niedziela), md: dzień miesiąca (monthly) }
  const WD_ACC = ['niedzielę', 'poniedziałek', 'wtorek', 'środę', 'czwartek', 'piątek', 'sobotę'];
  const WD_SH = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb'];
  const REP_F = [['daily', 'Codziennie'], ['workdays', 'Dni robocze'], ['weekly', 'Co tydzień'], ['monthly', 'Co miesiąc']];
  const monOrder = d => (d + 6) % 7;
  function repLabel(r) {
    if (!r) return '';
    if (r.f === 'daily') return 'codziennie';
    if (r.f === 'workdays') return 'dni robocze';
    if (r.f === 'monthly') return r.md ? `co miesiąc, ${r.md}.` : 'co miesiąc';
    const d = [...(r.days || [])].sort((a, b) => monOrder(a) - monOrder(b));
    if (d.length === 7) return 'codziennie';
    if (d.length === 2 && d.includes(6) && d.includes(0)) return 'weekendy';
    if (d.length === 5 && !d.includes(6) && !d.includes(0)) return 'dni robocze';
    if (d.length === 1) return 'co ' + WD_ACC[d[0]];
    return d.map(x => WD_SH[x]).join(', ');
  }
  function repHit(r, s) {
    const d = parseYmd(s), wd = d.getDay();
    if (r.f === 'daily') return true;
    if (r.f === 'workdays') return wd > 0 && wd < 6;
    if (r.f === 'weekly') return (r.days || []).includes(wd);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return d.getDate() === Math.min(r.md || 1, last);
  }
  // najbliższy termin zgodny z regułą: od `from` włącznie (incl) albo po nim
  function nextDue(r, from, incl) {
    if (r.f === 'monthly') {
      const d = parseYmd(from);
      for (let k = 0; k < 3; k++) {
        const last = new Date(d.getFullYear(), d.getMonth() + k + 1, 0).getDate();
        const c = ymd(new Date(d.getFullYear(), d.getMonth() + k, Math.min(r.md || d.getDate(), last)));
        if (incl ? c >= from : c > from) return c;
      }
    }
    let s = incl ? from : addDays(from, 1);
    for (let i = 0; i < 8; i++) { if (repHit(r, s)) return s; s = addDays(s, 1); }
    return s;
  }
  // uzupełnia regułę (dzień tygodnia / miesiąca) i dopasowuje termin
  function fitRep(r, due) {
    if (!r) return { rep: null, due };
    const base = due || todayS();
    const x = { f: r.f };
    if (r.f === 'weekly') x.days = r.days?.length ? [...r.days] : [parseYmd(base).getDay()];
    if (r.f === 'monthly') x.md = r.md || parseYmd(base).getDate();
    return { rep: x, due: repHit(x, base) ? base : nextDue(x, base, true) };
  }
  // wybór reguły (arkusz zadania i pole „Nowe zadanie”)
  const repPickerHtml = r => `<div class="rep-f">${[['', 'Nie'], ...REP_F].map(([k, l]) => `<button type="button" data-rf="${k}" aria-pressed="${(r?.f || '') === k}">${l}</button>`).join('')}</div>
    <div class="collapse rep-dw ${r?.f === 'weekly' ? '' : 'shut'}"><div><div class="rep-d">${[1, 2, 3, 4, 5, 6, 0].map(i => `<button type="button" data-rd="${i}" aria-pressed="${!!r?.days?.includes(i)}">${cap(WD_SH[i])}</button>`).join('')}</div></div></div>`;
  function repPicker(root, r, defDay, onChange) {
    let cur = r ? { f: r.f, days: [...(r.days || [])] } : null;
    const paint = () => {
      $$('[data-rf]', root).forEach(b => b.setAttribute('aria-pressed', (cur?.f || '') === b.dataset.rf));
      $$('[data-rd]', root).forEach(b => b.setAttribute('aria-pressed', !!cur?.days.includes(+b.dataset.rd)));
      $('.rep-dw', root).classList.toggle('shut', cur?.f !== 'weekly');
    };
    root.addEventListener('click', e => {
      const a = e.target.closest('[data-rf]'), b = e.target.closest('[data-rd]');
      if (!a && !b) return;
      vib();
      if (a) { const f = a.dataset.rf; cur = f ? { f, days: cur?.days?.length ? cur.days : [defDay()] } : null; }
      else if (cur) {
        const d = +b.dataset.rd, i = cur.days.indexOf(d);
        if (i < 0) cur.days.push(d); else if (cur.days.length > 1) cur.days.splice(i, 1);
        else b.animate([{ transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'none' }], { duration: 260 });
      }
      paint(); onChange?.();
    });
    return { get: () => cur && (cur.f === 'weekly' ? { f: 'weekly', days: [...cur.days] } : { f: cur.f }) };
  }

  /* ================= ikony ================= */
  const I = {
    cal: '<svg width="13" height="13" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="4" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M3.5 10h17M8 2.8v4M16 2.8v4" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    clock: '<svg width="13" height="13" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    note: '<svg width="13" height="13" viewBox="0 0 24 24"><path d="M5 6h14M5 12h14M5 18h9" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    pin: '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M12 21s-6.5-6.2-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 14.8 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="9.8" r="2.3" fill="currentColor"/></svg>',
    bell: '<svg width="16" height="16" viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M10 21h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    repeat: '<svg width="16" height="16" viewBox="0 0 24 24"><path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3M20 13v2a3 3 0 0 1-3 3H5l3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    flag: '<svg width="12" height="12" viewBox="0 0 24 24"><path d="M5 21V4h11l-2 4 2 4H5" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    x: '<svg width="16" height="16" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    left: '<svg width="16" height="16" viewBox="0 0 24 24"><path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    right: '<svg width="16" height="16" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    down: '<svg width="14" height="14" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg width="18" height="18" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    send: '<svg width="20" height="20" viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    apple: '<svg width="22" height="22" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="4.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M3.5 10h17M8 2.8v4M16 2.8v4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="m9 15 2 2 4-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    sun: '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    chk: '<svg viewBox="0 0 28 28"><path d="M8.5 14.5l3.8 3.8 7.4-8"/></svg>',
  };
  const ILL = `<svg viewBox="0 0 140 140" fill="none"><defs><linearGradient id="ig" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8BDDFF"/><stop offset=".5" stop-color="#3DB2FF"/><stop offset="1" stop-color="#2A6FFF"/></linearGradient></defs>
    <circle cx="70" cy="72" r="54" fill="url(#ig)" opacity=".12"/><rect x="38" y="30" width="64" height="80" rx="16" fill="#0E1726" stroke="url(#ig)" stroke-width="3"/>
    <rect x="56" y="24" width="28" height="12" rx="6" fill="#fff"/><path d="M52 62l7 7 13-14" stroke="url(#ig)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M52 86h36" stroke="#DDF3FF" stroke-opacity=".35" stroke-width="5" stroke-linecap="round"/><path d="M110 34l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#fff"/><circle cx="28" cy="96" r="4" fill="#79D3FF"/><circle cx="116" cy="92" r="2.5" fill="#fff" opacity=".7"/></svg>`;
  const HAP = '<label class="hap" aria-hidden="true"><input type="checkbox" switch tabindex="-1"></label>';
  let hapT = 0;
  const vib = (ms = 8) => { const t = performance.now(); if (t - hapT < 30) return; hapT = t; try { navigator.vibrate?.(ms); } catch (_) { } };

  /* ================= stan ================= */
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
  let state = read(KEY, null) || { todos: [], cfg: {} };
  state.todos ||= []; state.cfg ||= {};
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) { } };
  const save = () => { persist(); Cloud.changed(); };
  const ui = { tab: 'todo', filter: ['today', 'planned', 'done'].includes(state.cfg.filter) ? state.cfg.filter : 'today', doneOpen: true, month: monthKey(new Date()), sel: todayS() };

  /* ================= drobiazgi UI ================= */
  function toast(msg, { err = false, action = null, ms = 3200 } = {}) {
    const el = document.createElement('div');
    el.className = 'toast' + (err ? ' err' : '');
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
    $('#toasts').appendChild(el);
    const kill = () => { if (!el.isConnected) return; el.classList.add('out'); setTimeout(() => el.remove(), 350); };
    if (action) el.querySelector('button').onclick = () => { action.fn(); kill(); };
    setTimeout(kill, ms);
    while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  }
  // dwa dotknięcia do usunięcia
  function arm(btn, fn, label = 'Na pewno?') {
    const orig = btn.innerHTML;
    let t = null;
    btn.addEventListener('click', e => {
      if (e.target.tagName === 'INPUT') return;
      if (btn.classList.contains('arm')) { clearTimeout(t); btn.classList.remove('arm'); btn.innerHTML = orig; fn(); return; }
      btn.classList.add('arm'); btn.innerHTML = label; vib(10);
      t = setTimeout(() => { btn.classList.remove('arm'); btn.innerHTML = orig; }, 3000);
    });
  }
  // fala po dotknięciu przycisków
  document.addEventListener('pointerdown', e => {
    const b = e.target.closest('.btn, .fab, .quick .go, .today-b');
    if (!b || b.disabled) return;
    const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height) * 2.2;
    const rp = document.createElement('span');
    rp.className = 'ripple';
    rp.style.cssText = `width:${s}px;height:${s}px;left:${e.clientX - r.left - s / 2}px;top:${e.clientY - r.top - s / 2}px`;
    b.appendChild(rp);
    setTimeout(() => rp.remove(), 650);
  }, { passive: true });

  // iskry przy odhaczaniu
  function burst(el, n = 18, spread = 1) {
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const colors = ['#FFFFFF', '#8BDDFF', '#3DB2FF', '#2A6FFF', '#DDF3FF', '#79D3FF'];
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i');
      s.className = 'spark' + (i % 3 === 0 ? ' s' : '');
      s.style.background = colors[i % colors.length];
      s.style.left = cx - 3 + 'px'; s.style.top = cy - 3 + 'px';
      document.body.appendChild(s);
      const a = Math.PI * 2 * i / n + Math.random() * .5, d = (24 + Math.random() * 38) * spread;
      const an = s.animate([
        { transform: `translate(0,0) rotate(${a}rad) scale(1.1)`, opacity: 1 },
        { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d + 14 * spread}px) rotate(${a + 3}rad) scale(.15)`, opacity: 0 },
      ], { duration: 650 + Math.random() * 400, easing: 'cubic-bezier(.22,1,.36,1)' });
      an.onfinish = () => s.remove();
    }
  }

  /* ================= własny pasek przewijania (także na iPhonie) ================= */
  function scrollbar(sc, host, { top = 8, bottom = 8 } = {}) {
    sc.classList.add('cs');
    const bar = document.createElement('div');
    bar.className = 'cbar'; bar.innerHTML = '<i></i>';
    host.appendChild(bar);
    const th = bar.firstChild;
    let hideT = 0, drag = false, sy = 0, st = 0;
    const update = () => {
      const sh = sc.scrollHeight, ch = sc.clientHeight;
      if (sc.hidden || sh <= ch + 4) { bar.classList.remove('on'); return false; }
      const hr = host.getBoundingClientRect(), r = sc.getBoundingClientRect();
      const t = r.top - hr.top + top, h = Math.max(40, ch - top - bottom);
      bar.style.top = t + 'px'; bar.style.height = h + 'px';
      const thH = Math.max(34, h * ch / sh), y = (h - thH) * Math.min(1, Math.max(0, sc.scrollTop / (sh - ch)));
      th.style.height = thH + 'px'; th.style.transform = `translateY(${y}px)`;
      return true;
    };
    const show = () => {
      if (!update()) return;
      bar.classList.add('on');
      clearTimeout(hideT);
      hideT = setTimeout(() => { if (!drag) bar.classList.remove('on'); }, 1200);
    };
    sc.addEventListener('scroll', show, { passive: true });
    bar.addEventListener('pointerdown', e => {
      drag = true; bar.classList.add('drag', 'on'); sy = e.clientY; st = sc.scrollTop;
      const tr = th.getBoundingClientRect();
      if (e.clientY < tr.top || e.clientY > tr.bottom) { // klik w tor: skok
        const br = bar.getBoundingClientRect();
        sc.scrollTop = (e.clientY - br.top - tr.height / 2) / Math.max(1, br.height - tr.height) * (sc.scrollHeight - sc.clientHeight);
        st = sc.scrollTop;
      }
      bar.setPointerCapture(e.pointerId); e.preventDefault();
    });
    bar.addEventListener('pointermove', e => {
      if (!drag) return;
      const ratio = (sc.scrollHeight - sc.clientHeight) / Math.max(1, bar.clientHeight - th.offsetHeight);
      sc.scrollTop = st + (e.clientY - sy) * ratio;
    });
    const end = () => { drag = false; bar.classList.remove('drag'); show(); };
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
    return { update, show, bar };
  }

  /* ================= arkusze (bottom sheet) ================= */
  let sheetCur = null;
  function openSheet({ title, html, mount, cls = '' }) {
    if (sheetCur) sheetCur.close(true);
    const el = document.createElement('div');
    el.className = 'sheet ' + cls;
    el.setAttribute('role', 'dialog');
    el.innerHTML = `<div class="grab"></div><div class="sheet-h"><h2>${esc(title)}</h2><button class="x" aria-label="Zamknij">${I.x}</button></div><div class="sheet-wrap"><div class="sheet-b">${html}</div></div>`;
    $('#sheets').appendChild(el);
    $('#scrim').classList.add('on');
    $('#fab').classList.add('open');
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('on')));
    const body = el.querySelector('.sheet-b');
    const sb = scrollbar(body, el.querySelector('.sheet-wrap'), { top: 6, bottom: 14 });
    let closed = false;
    const api = {
      el, body,
      close(swap) {
        if (closed) return; closed = true;
        el.classList.remove('on'); el.classList.remove('drag'); el.style.transform = '';
        if (!swap) { $('#scrim').classList.remove('on'); $('#fab').classList.remove('open'); }
        if (sheetCur === api) sheetCur = null;
        document.activeElement?.blur?.();
        setTimeout(() => el.remove(), 560);
      },
    };
    el.querySelector('.x').onclick = () => api.close();
    // przeciąganie w dół zamyka
    let y0 = null, dy = 0, t0 = 0;
    const startDrag = e => { if (e.target.closest('button,input,select,textarea')) return; y0 = e.clientY; dy = 0; t0 = performance.now(); el.classList.add('drag'); e.currentTarget.setPointerCapture?.(e.pointerId); };
    const moveDrag = e => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); el.style.transform = `translateY(${dy < 0 ? 0 : dy}px)`; };
    const endDrag = () => {
      if (y0 == null) return; y0 = null; el.classList.remove('drag');
      const v = dy / Math.max(1, performance.now() - t0);
      if (dy > 120 || v > .7) api.close(); else el.style.transform = '';
    };
    for (const h of [el.querySelector('.grab'), el.querySelector('.sheet-h')]) {
      h.addEventListener('pointerdown', startDrag);
      h.addEventListener('pointermove', moveDrag);
      h.addEventListener('pointerup', endDrag);
      h.addEventListener('pointercancel', endDrag);
    }
    sheetCur = api;
    mount?.(body, api);
    setTimeout(() => sb.update(), 600);
    return api;
  }
  $('#scrim').addEventListener('click', () => sheetCur?.close());
  document.addEventListener('keydown', e => { if (e.key === 'Escape') sheetCur?.close(); });

  /* ================= nawigacja ================= */
  function setTitle(text) {
    const h = $('#title');
    const old = h.querySelector('span:not(.out)');
    if (old && old.textContent === text) return;
    if (old) { old.className = 'out'; setTimeout(() => old.remove(), 420); }
    const s = document.createElement('span');
    s.className = 'in'; s.textContent = text;
    h.appendChild(s);
  }
  function setTab(t) {
    if (t === ui.tab) { $('#v-' + t).scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const order = ['todo', 'cal'], d = order.indexOf(t) > order.indexOf(ui.tab) ? 'r' : 'l';
    const from = $('#v-' + ui.tab), to = $('#v-' + t);
    ui.tab = t;
    from.classList.remove('enter-r', 'enter-l'); from.classList.add('leave-' + d);
    setTimeout(() => { from.hidden = true; from.classList.remove('leave-' + d); }, 380);
    to.hidden = false; to.classList.remove('leave-r', 'leave-l'); to.classList.add('enter-' + d);
    setTimeout(() => to.classList.remove('enter-' + d), 560);
    $('#tabs').style.setProperty('--i', order.indexOf(t));
    $$('#tabs .tab').forEach(b => { if (b.dataset.tab === t) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    setTitle(t === 'todo' ? 'To do' : 'Kalendarz');
    if (t === 'cal') { renderCal(); loadMonth(ui.month); }
    else renderTodo();
  }
  $('#tabs').addEventListener('click', e => {
    if (e.target.tagName === 'INPUT') return;
    const b = e.target.closest('.tab'); if (!b) return;
    vib(); setTab(b.dataset.tab);
  });
  $('#fab').addEventListener('click', () => {
    vib(10);
    if (sheetCur) { sheetCur.close(); return; }
    if (ui.tab === 'todo') taskSheet(null, { due: ui.filter === 'today' ? todayS() : null });
    else if (cal.conn === false) connectSheet();
    else eventForm(null, ui.sel);
  });
  $('#settings-btn').addEventListener('click', () => { vib(); settingsSheet(); });
  $('#sync-btn').addEventListener('click', () => {
    vib();
    Cloud.syncNow();
    if (cal.conn) loadMonth(ui.month, true).then(ok => ok && toast('Kalendarz odświeżony'));
  });
  function syncBadge() {
    const b = $('#sync-btn');
    const s = Cloud.status === 'syncing' || cal.loading.size ? 'syncing' : Cloud.status;
    b.className = 'iconbtn sync ' + s;
  }

  /* ================= TO DO ================= */
  const FILTERS = [['today', 'Dziś'], ['planned', 'Plan'], ['done', 'Zrobione']];
  const sortTasks = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.time || '99').localeCompare(b.time || '99') || (b.prio || 0) - (a.prio || 0) || a.created - b.created;
  const doneDay = t => t.doneAt ? ymd(new Date(t.doneAt)) : null;
  const linkedHrefs = () => new Set(state.todos.filter(t => t.ev?.href).map(t => t.ev.href));

  function todayStats() {
    const t = todayS();
    const list = state.todos.filter(x => x.due && (x.done ? x.due <= t && doneDay(x) === t || x.due === t : x.due <= t));
    return { total: list.length, done: list.filter(x => x.done).length, open: list.filter(x => !x.done).sort(sortTasks) };
  }

  let todoBuilt = false;
  function renderTodo() {
    const v = $('#v-todo');
    if (!todoBuilt) {
      todoBuilt = true;
      v.innerHTML = `
        <div class="card hero" id="hero"></div>
        <div class="seg filters" id="filters" style="--n:3;--i:0">${FILTERS.map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="false">${l}</button>`).join('')}</div>
        <div id="tlist"></div>
        <form class="quick" id="quick" autocomplete="off">
          <span class="qtag" id="qtag" hidden></span>
          <div class="quick-w">${I.plus}<input class="inp" id="quick-in" placeholder="Nowe zadanie, np. „siłownia co czwartek”" enterkeyhint="done" maxlength="200"><button type="button" class="qrep" id="qrep" aria-label="Powtarzaj">${I.repeat}</button></div>
          <button class="go" type="submit" aria-label="Dodaj">${I.send}</button>
        </form>`;
      const qi = $('#quick-in'), qf = $('#quick');
      qi.addEventListener('input', () => { qf.classList.toggle('has', !!qi.value.trim()); quickTag(); });
      $('#qrep').addEventListener('click', () => { vib(); quickRepSheet(); });
      $('#qtag').addEventListener('click', e => { if (e.target.closest('.x') && ui.qRep) { vib(); ui.qRep = null; quickTag(); } });
      qf.addEventListener('submit', e => {
        e.preventDefault();
        const p = parseQuick(qi.value);
        if (!p.title) return;
        const fit = fitRep(ui.qRep || p.rep, p.due || (ui.filter === 'today' || ui.qRep || p.rep ? todayS() : null));
        const t = { id: uid(), title: p.title, notes: '', due: fit.due, time: p.time, prio: 0, rep: fit.rep, done: false, doneAt: null, created: Date.now(), ev: null };
        state.todos.push(t); save();
        qi.value = ''; qf.classList.remove('has'); ui.qRep = null; quickTag();
        vib(8);
        if (ui.filter === 'done' || (ui.filter === 'today' && t.due && t.due > todayS())) setFilter('planned');
        renderHero(); renderList({ fresh: t.id });
      });
      $('#filters').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { vib(); setFilter(b.dataset.f); } });
      $('#tlist').addEventListener('click', onListClick);
      $('#hero').addEventListener('click', () => { if (ui.filter !== 'today') setFilter('today'); });
    }
    const fi = FILTERS.findIndex(f => f[0] === ui.filter);
    $('#filters').style.setProperty('--i', fi);
    $$('#filters button').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === ui.filter));
    renderHero(); renderList({ first: true });
  }
  function setFilter(f) {
    if (ui.filter === f) return;
    ui.filter = f; state.cfg.filter = f; persist();
    $('#filters').style.setProperty('--i', FILTERS.findIndex(x => x[0] === f));
    $$('#filters button').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === f));
    renderList({ first: true });
  }

  function parseQuick(txt) {
    let s = ' ' + txt.trim() + ' ', due = null, time = null;
    const tm = s.match(/\s(?:o|na|godz\.?)?\s*(\d{1,2})[:.](\d{2})(?=\s)/i) || s.match(/\s(?:o|na)\s+(\d{1,2})(?=\s)/i);
    if (tm) { const h = +tm[1], m = +(tm[2] || 0); if (h < 24 && m < 60) { time = `${pad(h)}:${pad(m)}`; s = s.replace(tm[0], ' '); } }
    const t = todayS();
    let rep = null;
    const DAYF = ['niedziel[aęe]', 'poniedziałek|poniedziałki', 'wtorek|wtorki', 'środ[aęy]', 'czwartek|czwartki', 'piątek|piątki', 'sobot[aęy]'];
    const PLUR = 'niedziele|poniedziałki|wtorki|środy|czwartki|piątki|soboty';
    const ALL = DAYF.join('|');
    const dayIdx = w => DAYF.findIndex(f => new RegExp(`^(?:${f})$`, 'i').test(w));
    const list = `(?:${ALL})(?:\\s*(?:,|i|oraz)\\s*(?:${ALL}))*`;
    const rm = s.match(new RegExp(`\\s(?:co|w\\s+każd[yą]|we\\s+każd[yą]|każd[yą])\\s+(${list})(?=\\s)`, 'i')) || s.match(new RegExp(`\\s(?:w|we)\\s+((?:${PLUR})(?:\\s*(?:,|i|oraz)\\s*(?:${ALL}))*)(?=\\s)`, 'i'));
    if (rm) {
      const days = [...new Set(rm[1].split(/\s*(?:,|\si\s|\soraz\s)\s*/i).map(w => dayIdx(w.trim())).filter(i => i >= 0))];
      if (days.length) { rep = { f: 'weekly', days }; s = s.replace(rm[0], ' '); }
    }
    const simple = [[/\s(?:codziennie|co\s+dzień|każdego\s+dnia)(?=\s)/i, { f: 'daily' }], [/\s(?:w\s+)?dni\s+robocze(?=\s)/i, { f: 'workdays' }],
      [/\s(?:w\s+weekendy|(?:co|w\s+każdy|każdy)\s+weekend)(?=\s)/i, { f: 'weekly', days: [6, 0] }], [/\sco\s+tydzień(?=\s)/i, { f: 'weekly' }], [/\sco\s+miesiąc(?=\s)/i, { f: 'monthly' }]];
    if (!rep) for (const [re, r] of simple) if (re.test(s)) { rep = { ...r }; s = s.replace(re, ' '); break; }
    const rules = [[/\s(dziś|dzisiaj)(?=\s)/i, t], [/\spojutrze(?=\s)/i, addDays(t, 2)], [/\sjutro(?=\s)/i, addDays(t, 1)]];
    for (const [re, d] of rules) if (re.test(s)) { due = d; s = s.replace(re, ' '); break; }
    if (!due) {
      const wd = ['niedziela|niedzielę', 'poniedziałek', 'wtorek', 'środa|środę', 'czwartek', 'piątek', 'sobota|sobotę'];
      for (let i = 0; i < 7; i++) {
        const re = new RegExp(`\\s(?:w\\s+|we\\s+)?(${wd[i]})(?=\\s)`, 'i');
        if (re.test(s)) { let n = (i - new Date().getDay() + 7) % 7 || 7; due = addDays(t, n); s = s.replace(re, ' '); break; }
      }
    }
    if (time && !due) due = t;
    return { title: s.trim().replace(/\s+/g, ' '), due, time, rep };
  }

  // znacznik reguły powtarzania nad polem „Nowe zadanie” (wybranej przyciskiem albo rozpoznanej w tekście)
  function quickTag() {
    const tag = $('#qtag'); if (!tag) return;
    const typed = $('#quick-in').value.trim() ? parseQuick($('#quick-in').value).rep : null;
    const r = ui.qRep || typed;
    $('#qrep').classList.toggle('on', !!ui.qRep);
    $('#quick').classList.toggle('rep', !!r);
    if (!r) { if (!tag.hidden) { tag.classList.add('out'); clearTimeout(quickTag.t); quickTag.t = setTimeout(() => { tag.hidden = true; tag.classList.remove('out'); }, 260); } return; }
    clearTimeout(quickTag.t); tag.classList.remove('out');
    const lbl = repLabel(fitRep(r, null).rep);
    tag.innerHTML = `${I.repeat.replace(/16/g, '13')}<span>${esc(cap(lbl))}</span>${ui.qRep ? `<button type="button" class="x" aria-label="Bez powtarzania">${I.x.replace(/16/g, '12')}</button>` : ''}`;
    if (tag.hidden) { tag.hidden = false; tag.style.animation = 'none'; void tag.offsetWidth; tag.style.animation = ''; }
  }
  function quickRepSheet() {
    let pk;
    openSheet({
      title: 'Powtarzaj',
      html: `<p class="note rep-note">Po odhaczeniu zadanie od razu pojawi się na kolejny termin.</p>
        <div class="opt col rep" id="qr-box">${repPickerHtml(ui.qRep)}</div>
        <div class="actions"><button class="btn primary" id="qr-ok">Gotowe</button></div>`,
      mount(b, sh) {
        pk = repPicker($('#qr-box', b), ui.qRep, () => new Date().getDay());
        $('#qr-ok', b).addEventListener('click', () => { vib(8); ui.qRep = pk.get(); sh.close(); quickTag(); setTimeout(() => $('#quick-in').focus(), 300); });
      },
    });
  }

  function renderHero() {
    const h = $('#hero'); if (!h) return;
    const st = todayStats();
    const pct = st.total ? st.done / st.total : 0;
    const C = 2 * Math.PI * 31;
    // bez zadań na dziś karta postępu znika (użytkownik nie chce komunikatu „Czysty dzień”)
    if (!st.total) { h.hidden = true; h.innerHTML = ''; renderHero.lastPct = null; return; }
    if (h.hidden) { h.hidden = false; h.style.animation = 'none'; void h.offsetWidth; h.style.animation = 'rise .55s var(--ease) both'; }
    let head, sub;
    if (st.done === st.total) { head = 'Wszystko zrobione!'; sub = `Zamknięte <em>${st.total}</em> ${st.total === 1 ? 'zadanie' : st.total < 5 ? 'zadania' : 'zadań'} na dziś.`; }
    else { head = `Zostało ${st.total - st.done} z ${st.total}`; sub = ''; }
    const prev = h.querySelector('.fg');
    const prevOff = prev ? prev.style.strokeDashoffset : C;
    h.innerHTML = `<div class="ring ${pct === 1 && st.total ? 'full' : ''}"><svg viewBox="0 0 74 74"><defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".35" stop-color="#79D3FF"/><stop offset="1" stop-color="#2A6FFF"/></linearGradient></defs><circle class="bg" cx="37" cy="37" r="31" fill="none" stroke-width="7"/><circle class="fg" cx="37" cy="37" r="31" fill="none" stroke-width="7" stroke-dasharray="${C}" style="stroke-dashoffset:${prevOff}"/></svg><b>${Math.round(pct * 100)}<small>%</small></b></div><div class="hero-t"><h2>${head}</h2>${sub ? `<p>${sub}</p>` : ''}</div>`;
    const fg = h.querySelector('.fg');
    requestAnimationFrame(() => requestAnimationFrame(() => { fg.style.strokeDashoffset = C * (1 - pct); }));
    const ring = h.querySelector('.ring');
    if (st.total && st.done === st.total && renderHero.lastPct !== 1 && renderHero.lastPct != null) setTimeout(() => burst(ring, 30, 1.8), 350);
    renderHero.lastPct = st.total ? pct : null;
  }

  function taskHtml(t, { showDate = true } = {}) {
    const today = todayS();
    const late = !t.done && t.due && t.due < today;
    const chips = [];
    if (t.due && (showDate || late)) chips.push(`<span class="chip ${late ? 'late' : t.due === today ? 'blue' : ''}">${I.cal}${esc(relDay(t.due))}</span>`);
    if (t.time) chips.push(`<span class="chip ${t.due === today && !t.done ? 'blue' : ''}">${I.clock}${t.time}</span>`);
    if (t.prio === 2) chips.push(`<span class="chip white">${I.flag}Pilne</span>`);
    else if (t.prio === 1) chips.push(`<span class="chip blue">${I.flag}Ważne</span>`);
    if (t.rep) chips.push(`<span class="chip blue">${I.repeat.replace(/16/g, '13')}${esc(repLabel(t.rep))}</span>`);
    if (t.ev) chips.push(`<span class="chip">${I.cal}iPhone</span>`);
    if (t.notes) chips.push(`<span class="chip">${I.note}notatka</span>`);
    return `<div class="task ${t.prio ? 'p' + t.prio : ''} ${t.done ? 'done' : ''}" data-id="${t.id}">
      <button class="chk ${t.done ? 'on' : ''}" aria-label="${t.done ? 'Odznacz' : 'Odhacz'}">${HAP}<span class="box"></span><span class="ring-b"></span>${I.chk}</button>
      <div class="task-b"><span class="task-t">${esc(t.title)}</span>${chips.length ? `<div class="task-m">${chips.join('')}</div>` : ''}</div>
      <span class="sweep"></span></div>`;
  }
  const group = (title, list, opts = {}) => list.length ? `<div class="sec-h ${opts.warn ? 'warn' : ''}"><span>${title}</span>${opts.btn || `<b>${list.length}</b>`}</div><div class="list">${list.map(t => taskHtml(t, opts)).join('')}</div>` : '';

  function listHtml() {
    const t = todayS(), td = state.todos;
    const open = td.filter(x => !x.done).sort(sortTasks);
    const done = td.filter(x => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    const doneGroup = list => list.length ? `<div class="sec-h"><span>Zrobione</span><button type="button" data-act="toggle-done" class="${ui.doneOpen ? '' : 'closed'}">${list.length} ${I.down}</button></div><div class="collapse ${ui.doneOpen ? '' : 'shut'}"><div><div class="list">${list.map(x => taskHtml(x)).join('')}</div></div></div>` : '';
    let html = '';
    if (ui.filter === 'today') {
      html = group('Zaległe', open.filter(x => x.due && x.due < t), { warn: true })
        + group('Na dziś', open.filter(x => x.due === t), { showDate: false })
        + doneGroup(done.filter(x => doneDay(x) === t && (!x.due || x.due <= t)));
      if (!open.some(x => x.due && x.due <= t) && !done.some(x => doneDay(x) === t)) html = empty('Nic na dziś', 'Wpisz zadanie na dole — trafi na dzisiejszą listę.');
    } else if (ui.filter === 'planned') {
      const dated = open.filter(x => x.due && x.due >= t);
      const days = [...new Set(dated.map(x => x.due))];
      html = group('Zaległe', open.filter(x => x.due && x.due < t), { warn: true }) + days.map(d => group(relDay(d), dated.filter(x => x.due === d), { showDate: false })).join('') + group('Bez terminu', open.filter(x => !x.due));
      if (!html) html = empty('Brak zaplanowanych', 'Zadania z terminem pojawią się tutaj, ułożone dzień po dniu.');
    } else {
      const days = [...new Set(done.map(doneDay))];
      html = days.map((d, i) => group(relDay(d), done.filter(x => doneDay(x) === d), i === 0 ? { btn: `<button type="button" class="clear-done">Wyczyść wszystkie</button>` } : {})).join('');
      if (!html) html = empty('Jeszcze nic', 'Odhaczone zadania zbierają się tutaj.');
    }
    return html;
  }
  const empty = (h, p) => `<div class="empty"><div class="ill">${ILL}</div><h3>${h}</h3><p>${p}</p></div>`;

  // przerysowanie listy z płynnym przesuwaniem elementów (FLIP)
  function renderList({ first = false, fresh = null } = {}) {
    const box = $('#tlist'); if (!box) return;
    const before = new Map();
    if (!first) $$('.task', box).forEach(el => before.set(el.dataset.id, el.getBoundingClientRect().top));
    box.innerHTML = listHtml();
    if (first) {
      [...box.children].forEach((c, i) => { c.style.animation = `rise .6s var(--ease) both ${Math.min(i, 12) * 40}ms`; });
    } else {
      $$('.task', box).forEach(el => {
        const id = el.dataset.id;
        if (!before.has(id)) { if (box.offsetParent) el.classList.add('new'); return; }
        const dy = before.get(id) - el.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 560, easing: 'cubic-bezier(.22,1,.36,1)' });
      });
    }
    const cl = $('.clear-done', box);
    if (cl) arm(cl, () => {
      const n = state.todos.filter(x => x.done).length;
      state.todos = state.todos.filter(x => !x.done); save();
      renderList(); renderHero(); toast(`Usunięto ${n} zrobionych`);
    }, 'Na pewno?');
    if (fresh) { const el = box.querySelector(`[data-id="${fresh}"]`); el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    views.todo?.update();
  }

  let relayT = 0;
  function onListClick(e) {
    if (e.target.tagName === 'INPUT') return;
    const tg = e.target.closest('[data-act="toggle-done"]');
    if (tg) {
      ui.doneOpen = !ui.doneOpen; vib();
      tg.classList.toggle('closed', !ui.doneOpen);
      tg.parentElement.nextElementSibling.classList.toggle('shut', !ui.doneOpen);
      setTimeout(() => views.todo?.update(), 460);
      return;
    }
    const row = e.target.closest('.task'); if (!row) return;
    const t = state.todos.find(x => x.id === row.dataset.id); if (!t) return;
    if (e.target.closest('.chk')) toggleTask(t, row);
    else taskSheet(t);
  }

  function toggleTask(t, row, after) {
    const done = !t.done;
    t.done = done; t.doneAt = done ? Date.now() : null;
    // zadanie powtarzalne: odhaczone zostaje w „Zrobione”, a reguła przechodzi na nową kopię z kolejnym terminem
    let next = null;
    const rep = done && t.rep ? t.rep : null;
    if (rep) {
      const today = todayS(), y = addDays(today, -1);
      const from = !t.due || t.due < y ? y : t.due;
      next = { ...t, id: uid(), due: nextDue(rep, from, false), done: false, doneAt: null, created: Date.now(), ev: null };
      t.rep = null;
      state.todos.push(next);
      if (t.ev) syncTaskEvent(next, true);
    }
    save();
    const chk = row.querySelector('.chk');
    chk.classList.toggle('on', done);
    row.classList.toggle('done', done);
    chk.setAttribute('aria-label', done ? 'Odznacz' : 'Odhacz');
    if (done) {
      chk.classList.remove('pop'); void chk.offsetWidth; chk.classList.add('pop');
      row.classList.remove('checking'); void row.offsetWidth; row.classList.add('checking');
      burst(chk); vib(14);
      const short = t.title.length > 28 ? t.title.slice(0, 27) + '…' : t.title;
      toast(next ? `Zrobione · następne: ${relDay(next.due).toLowerCase()}` : `Zrobione: ${short}`, {
        action: {
          label: 'Cofnij', fn: () => {
            t.done = false; t.doneAt = null;
            if (next) {
              t.rep = rep; state.todos = state.todos.filter(x => x.id !== next.id);
              if (next.ev) deleteEventRaw(next.ev.href, null, 'all').catch(() => { });
            }
            save(); refreshAll();
          },
        },
      });
    } else vib(6);
    renderHero();
    clearTimeout(relayT);
    relayT = setTimeout(() => { if (after) after(); else renderList(); }, done ? 950 : 380);
  }

  /* ---------- arkusz zadania ---------- */
  function taskSheet(t, preset = {}) {
    const isNew = !t;
    const d = t ? { ...t } : { title: '', notes: '', due: preset.due ?? null, time: null, prio: 0, rep: null, ev: null };
    const canCal = cal.conn === true && writableCals().length > 0;
    let wantCal = !!d.ev || (isNew && !!state.cfg.taskToCal && canCal);
    const qd = [['Dziś', todayS()], ['Jutro', addDays(todayS(), 1)], ['Za tydzień', addDays(todayS(), 7)], ['Bez terminu', null]];
    openSheet({
      title: isNew ? 'Nowe zadanie' : 'Zadanie',
      html: `
        <input class="big-inp" id="ts-title" placeholder="Co jest do zrobienia?" value="${esc(d.title)}" maxlength="200" enterkeyhint="done">
        <div class="quickdates" id="ts-qd">${qd.map(([l, v]) => `<button type="button" data-v="${v ?? ''}">${l}</button>`).join('')}</div>
        <div class="opt">${I.cal.replace(/13/g, '20')}<span class="lbl">Termin</span><input type="date" id="ts-due" value="${d.due || ''}"><button type="button" class="clr" data-clr="due" aria-label="Usuń termin">${I.x}</button></div>
        <div class="collapse ${d.due ? '' : 'shut'}" id="ts-timew"><div>
          <div class="opt">${I.clock.replace(/13/g, '20')}<span class="lbl">Godzina</span><input type="time" id="ts-time" value="${d.time || ''}"><button type="button" class="clr" data-clr="time" aria-label="Usuń godzinę">${I.x}</button></div>
          <div class="opt ${canCal || d.ev ? '' : 'dim'}" id="ts-calrow">${I.apple.replace(/22/g, '20')}<span class="lbl">Dodaj do kalendarza iPhone'a<small id="ts-calhint"></small></span><span class="sw ${wantCal ? 'on' : ''}" id="ts-cal">${HAP}</span></div>
        </div></div>
        <div class="opt col rep" id="ts-rep"><div class="rep-h">${I.repeat.replace(/16/g, '20')}<span class="lbl">Powtarzaj<small id="ts-rephint"></small></span></div>${repPickerHtml(d.rep)}</div>
        <div class="opt">${I.flag.replace(/12/g, '18')}<span class="lbl">Priorytet</span><div class="prio" id="ts-prio">${['Brak', 'Ważne', 'Pilne'].map((l, i) => `<button type="button" data-p="${i}" aria-pressed="${(d.prio || 0) === i}">${l}</button>`).join('')}</div></div>
        <label class="field"><span>Notatka</span><textarea id="ts-notes" rows="3" placeholder="Szczegóły, link, lista…">${esc(d.notes)}</textarea></label>
        <p class="form-err" id="ts-err" hidden></p>
        <div class="actions">${isNew ? '' : '<button class="btn danger" id="ts-del">Usuń</button>'}<button class="btn primary" id="ts-save">${isNew ? 'Dodaj zadanie' : 'Zapisz'}</button></div>`,
      mount(b, sh) {
        const title = $('#ts-title', b), due = $('#ts-due', b), time = $('#ts-time', b), sw = $('#ts-cal', b);
        if (isNew) setTimeout(() => title.focus(), 380);
        const sync = () => {
          $('#ts-timew', b).classList.toggle('shut', !due.value);
          $$('#ts-qd button', b).forEach(x => x.classList.toggle('on', x.dataset.v === due.value));
          sw.classList.toggle('on', wantCal);
          $('#ts-calhint', b).textContent = cal.conn !== true ? 'Najpierw połącz kalendarz w ustawieniach'
            : wantCal ? (time.value ? 'Wydarzenie 30 min z przypomnieniem' : 'Wydarzenie całodniowe') : 'Zadanie pojawi się też na iPhonie';
          const r = pk?.get(), f = r && fitRep(r, due.value || null);
          $('#ts-rephint', b).textContent = f ? `${cap(repLabel(f.rep))} · ${f.due === due.value ? 'od' : 'najbliżej'} ${relDay(f.due).toLowerCase()}` : 'Jednorazowe zadanie';
        };
        const pk = repPicker($('#ts-rep', b), d.rep, () => parseYmd(due.value || todayS()).getDay(), sync);
        sync();
        $('#ts-qd', b).addEventListener('click', e => { const x = e.target.closest('button'); if (!x) return; vib(); due.value = x.dataset.v; sync(); });
        due.addEventListener('input', sync); time.addEventListener('input', sync);
        b.addEventListener('click', e => { const c = e.target.closest('[data-clr]'); if (!c) return; vib(); (c.dataset.clr === 'due' ? due : time).value = ''; sync(); });
        $('#ts-calrow', b).addEventListener('click', e => {
          if (e.target.tagName === 'INPUT') return;
          if (cal.conn !== true) { connectSheet(); return; }
          wantCal = !wantCal; vib(); sync();
        });
        let prio = d.prio || 0;
        $('#ts-prio', b).addEventListener('click', e => { const x = e.target.closest('button'); if (!x) return; vib(); prio = +x.dataset.p; $$('#ts-prio button', b).forEach(y => y.setAttribute('aria-pressed', y === x)); });
        title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#ts-save', b).click(); } });
        $('#ts-save', b).addEventListener('click', async () => {
          const v = title.value.trim();
          if (!v) { title.focus(); title.animate([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'none' }], { duration: 300 }); return; }
          const x = t || { id: uid(), done: false, doneAt: null, created: Date.now(), ev: null };
          const fit = fitRep(pk.get(), due.value || null);
          Object.assign(x, { title: v, notes: $('#ts-notes', b).value.trim(), due: fit.due, time: fit.due && time.value ? time.value : null, prio, rep: fit.rep });
          if (isNew) state.todos.push(x);
          if (isNew && cal.conn === true && x.due) { state.cfg.taskToCal = wantCal; }
          save(); sh.close(); vib(10);
          if (isNew && ui.tab === 'todo') {
            if (ui.filter === 'done' || (ui.filter === 'today' && (!x.due || x.due > todayS()))) setFilter('planned');
          }
          refreshAll(isNew ? x.id : null);
          await syncTaskEvent(x, wantCal && !!x.due);
        });
        if (!isNew) arm($('#ts-del', b), async () => {
          state.todos = state.todos.filter(y => y.id !== t.id); save(); sh.close();
          const row = $(`#tlist [data-id="${t.id}"]`);
          if (row) { row.classList.add('gone'); setTimeout(() => refreshAll(), 420); } else refreshAll();
          toast('Usunięto zadanie', { action: { label: 'Cofnij', fn: () => { state.todos.push(t); save(); refreshAll(t.id); if (t.ev) syncTaskEvent(t, true, true); } } });
          if (t.ev) await deleteEventRaw(t.ev.href, null, 'all').catch(() => { });
        });
      },
    });
  }

  // zadanie z terminem ↔ wydarzenie w kalendarzu iPhone'a
  function taskFields(t) {
    if (t.time) { const s = atTime(t.due, t.time); return { title: t.title, notes: t.notes, allDay: false, start: s, end: s + 30 * 60000, alarm: 0, location: '' }; }
    return { title: t.title, notes: t.notes, allDay: true, start: t.due, end: addDays(t.due, 1), alarm: null, location: '' };
  }
  async function syncTaskEvent(t, want, recreate = false) {
    try {
      if (want && (!t.ev || recreate)) {
        const c = defaultCal(); if (!c) return;
        const r = await Cloud.fn('ical', { action: 'create', cal: c.id, fields: taskFields(t), tz: TZ });
        t.ev = { href: r.href, cal: c.id }; save();
        toast('Dodano do kalendarza iPhone\'a');
      } else if (want && t.ev) {
        await Cloud.fn('ical', { action: 'update', href: t.ev.href, rid: null, fields: taskFields(t), tz: TZ });
      } else if (!want && t.ev) {
        const h = t.ev.href; t.ev = null; save();
        await deleteEventRaw(h, null, 'all');
      } else return;
      refreshAll();
      if (cal.conn) loadMonth(ui.month, true);
    } catch (e) {
      if (e.code === 'gone' && t.ev) { t.ev = null; save(); return syncTaskEvent(t, want); }
      toast('Kalendarz: ' + calErrMsg(e), { err: true, ms: 5000 });
    }
  }

  /* ================= KALENDARZ ================= */
  const cal = Object.assign({ conn: null, appleId: null, calendars: [], months: {}, error: null }, read(CALKEY, {}), { loading: new Set() });
  const persistCal = () => { try { const { loading, error, ...rest } = cal; localStorage.setItem(CALKEY, JSON.stringify(rest)); } catch (_) { } };
  const calById = id => cal.calendars.find(c => c.id === id);
  const hidden = () => new Set(state.cfg.hidden || []);
  const writableCals = () => cal.calendars.filter(c => c.writable);
  function defaultCal() {
    const w = writableCals();
    return w.find(c => c.id === state.cfg.defCal) || w.find(c => /^(kalendarz|calendar|dom|home)$/i.test(c.name)) || w[0] || null;
  }
  function calErrMsg(e) {
    if (e.code === 'no_function') return 'funkcja „ical” nie jest jeszcze wdrożona w Supabase.';
    if (e.code === 'no_sql') return 'baza nie jest skonfigurowana (setup.sql).';
    if (e.code === 'icloud_auth') return 'iCloud odrzucił Apple ID lub hasło do aplikacji.';
    if (e.code === 'not_connected') return 'kalendarz nie jest połączony.';
    if (e instanceof TypeError || navigator.onLine === false) return 'brak internetu.';
    return e.message || 'nieznany błąd.';
  }

  // indeks: dzień → wydarzenia (z wszystkich wczytanych miesięcy, bez duplikatów)
  let dayIdx = new Map();
  function evDays(e) {
    const out = [];
    if (e.allDay) { let d = e.start; while (d < e.end && out.length < 62) { out.push(d); d = addDays(d, 1); } if (!out.length) out.push(e.start); return out; }
    let d = ymd(new Date(e.start));
    const last = ymd(new Date(Math.max(e.start, e.end - 1)));
    while (d <= last && out.length < 62) { out.push(d); d = addDays(d, 1); }
    return out;
  }
  function reindex() {
    const seen = new Map();
    Object.values(cal.months).sort((a, b) => a.at - b.at).forEach(m => m.events.forEach(e => seen.set(e.id, e)));
    const hid = hidden(), linked = linkedHrefs();
    dayIdx = new Map();
    for (const e of seen.values()) {
      if (hid.has(e.cal) || linked.has(e.href)) continue;
      for (const d of evDays(e)) { if (!dayIdx.has(d)) dayIdx.set(d, []); dayIdx.get(d).push(e); }
    }
    for (const list of dayIdx.values()) list.sort((a, b) => (b.allDay - a.allDay) || (a.allDay ? a.title.localeCompare(b.title) : a.start - b.start));
  }

  async function loadMonth(mk, force = false) {
    if (cal.conn === false && !force) return false;
    const m = cal.months[mk];
    if (m && !force && Date.now() - m.at < 45000) return true;
    if (cal.loading.has(mk)) return false;
    const gs = gridStart(mk), from = gs.getTime(), toD = new Date(gs); toD.setDate(toD.getDate() + 42);
    cal.loading.add(mk); syncBadge();
    if (!m && ui.tab === 'cal' && mk === ui.month) renderAgenda();
    try {
      const r = await Cloud.fn('ical', { action: 'events', from, to: toD.getTime(), tz: TZ });
      const wasConn = cal.conn;
      cal.conn = true; cal.error = null; cal.calendars = r.calendars || [];
      const prevSig = m ? JSON.stringify(m.events.map(e => e.id + e.etag + e.start + e.end + e.title)) : '';
      cal.months[mk] = { events: r.events || [], at: Date.now() };
      // trzymamy tylko kilka miesięcy wokół bieżącego
      const keep = new Set([-2, -1, 0, 1, 2].map(n => shiftMonth(ui.month, n)));
      Object.keys(cal.months).forEach(k => { if (!keep.has(k)) delete cal.months[k]; });
      persistCal(); reindex();
      const sig = JSON.stringify(cal.months[mk].events.map(e => e.id + e.etag + e.start + e.end + e.title));
      if (ui.tab === 'cal' && (sig !== prevSig || wasConn !== true)) { if (wasConn !== true) renderCal(); else { renderGrid(); renderAgenda(); } }
      if (wasConn !== true && ui.tab === 'todo') renderList();
      return true;
    } catch (e) {
      if (e.code === 'not_connected') { cal.conn = false; cal.error = null; cal.months = {}; persistCal(); reindex(); }
      else cal.error = e;
      if (ui.tab === 'cal') renderCal();
      return false;
    } finally { cal.loading.delete(mk); syncBadge(); if (ui.tab === 'cal' && mk === ui.month) renderAgenda(); }
  }
  // iPhone → aplikacja: odświeżanie co minutę i po powrocie do aplikacji
  setInterval(() => { if (!document.hidden && Cloud.user && cal.conn) loadMonth(ui.month, true); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Cloud.user && cal.conn !== false) loadMonth(ui.month, true); });

  let calBuilt = false;
  function renderCal() {
    const v = $('#v-cal');
    if (!calBuilt) {
      calBuilt = true;
      v.innerHTML = `
        <div id="cal-banner"></div>
        <div class="card month">
          <div class="m-head"><div class="m-title" id="m-title"></div><button class="today-b" id="m-today">Dziś</button><button class="m-nav" data-m="-1" aria-label="Poprzedni miesiąc">${I.left}</button><button class="m-nav" data-m="1" aria-label="Następny miesiąc">${I.right}</button></div>
          <div class="wk">${['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So', 'Nd'].map(x => `<span>${x}</span>`).join('')}</div>
          <div class="grid-w" id="grid-w"><div class="grid" id="grid"></div></div>
        </div>
        <div class="agenda-h"><h3 id="ag-title"></h3><span id="ag-count"></span></div>
        <div class="agenda" id="agenda"></div>`;
      $$('.m-nav', v).forEach(b => b.addEventListener('click', () => { vib(); goMonth(+b.dataset.m); }));
      $('#m-today', v).addEventListener('click', () => { vib(); selectDay(todayS()); });
      $('#grid', v).addEventListener('click', e => { const d = e.target.closest('.day'); if (d) { vib(); selectDay(d.dataset.d); } });
      $('#agenda', v).addEventListener('click', onAgendaClick);
      $('#cal-banner', v).addEventListener('click', e => { if (e.target.closest('[data-act=connect]')) connectSheet(); if (e.target.closest('[data-act=retry]')) loadMonth(ui.month, true); });
      // przesunięcie palcem zmienia miesiąc
      let x0 = null, y0 = 0;
      const gw = $('#grid-w', v);
      gw.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; });
      gw.addEventListener('pointerup', e => {
        if (x0 == null) return;
        const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) { vib(); goMonth(dx < 0 ? 1 : -1); }
      });
      gw.addEventListener('pointercancel', () => { x0 = null; });
    }
    renderBanner(); renderGrid(); renderAgenda(true);
  }
  function renderBanner() {
    const b = $('#cal-banner'); if (!b) return;
    if (cal.conn === false) b.innerHTML = `<div class="card connect" data-act="connect"><div class="ic">${I.apple}</div><div><b>Połącz z kalendarzem iPhone'a</b><span>Wydarzenia z apki trafią do iPhone'a, a te z iPhone'a — tutaj.</span></div><span class="arr">${I.right}</span></div>`;
    else if (cal.error) b.innerHTML = `<div class="cal-err">Nie udało się pobrać kalendarza: ${esc(calErrMsg(cal.error))}${cal.error.code === 'icloud_auth' ? '<button data-act="connect">Połącz ponownie</button>' : '<button data-act="retry">Spróbuj ponownie</button>'}</div>`;
    else b.innerHTML = '';
  }
  function goMonth(n, sel) {
    ui.month = shiftMonth(ui.month, n);
    if (!sel) {
      const t = todayS();
      sel = t.startsWith(ui.month) ? t : ui.month + '-01';
    }
    ui.sel = sel;
    renderGrid(n > 0 ? 'r' : 'l'); renderAgenda(true);
    loadMonth(ui.month);
    loadMonth(shiftMonth(ui.month, n > 0 ? 1 : -1));
  }
  function selectDay(d) {
    const mk = d.slice(0, 7);
    if (mk !== ui.month) { const n = mk > ui.month ? 1 : -1; ui.month = shiftMonth(mk, -n); goMonth(n, d); return; }
    ui.sel = d;
    $$('#grid .day').forEach(x => x.classList.toggle('sel', x.dataset.d === d));
    $('#m-today').classList.toggle('hide', d === todayS());
    renderAgenda(true);
  }
  function renderGrid(dir) {
    const g = $('#grid'); if (!g) return;
    const md = mkToDate(ui.month);
    const tt = $('#m-title');
    const html = `<span class="${dir ? 'in-' + dir : ''}">${MONTHS[md.getMonth()]}<small>${md.getFullYear()}</small></span>`;
    if (tt.innerHTML !== html) tt.innerHTML = html;
    const gs = gridStart(ui.month), t = todayS();
    const taskDays = new Map();
    state.todos.forEach(x => { if (x.due && !x.done) taskDays.set(x.due, (taskDays.get(x.due) || 0) + 1); });
    let h = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(gs); d.setDate(gs.getDate() + i);
      const s = ymd(d), evs = dayIdx.get(s) || [];
      const cols = [...new Set(evs.map(e => calById(e.cal)?.color || '#3DB2FF'))].slice(0, taskDays.has(s) ? 2 : 3);
      h += `<button class="day ${s.slice(0, 7) !== ui.month ? 'out' : ''} ${s === t ? 'today' : ''} ${s === ui.sel ? 'sel' : ''}" data-d="${s}"><span class="n">${d.getDate()}</span><span class="dots">${cols.map(c => `<i style="--c:${c}"></i>`).join('')}${taskDays.has(s) ? '<i class="t"></i>' : ''}</span></button>`;
    }
    g.innerHTML = h;
    if (dir) { g.classList.remove('in-r', 'in-l'); void g.offsetWidth; g.classList.add('in-' + dir); }
    $('#m-today').classList.toggle('hide', ui.sel === t);
  }
  function evHtml(e, day) {
    const c = calById(e.cal)?.color || '#3DB2FF', now = Date.now();
    if (e.allDay) return `<button class="ad" data-ev="${esc(e.id)}" style="--c:${c}"><i></i><em>${esc(e.title || 'Bez tytułu')}</em></button>`;
    const sd = ymd(new Date(e.start)), ed = ymd(new Date(Math.max(e.start, e.end - 1)));
    let tm;
    if (sd === day && ed === day) tm = `${hm(e.start)}${e.end > e.start ? `<small>${hm(e.end)}</small>` : ''}`;
    else if (sd === day) tm = `${hm(e.start)}<small>→</small>`;
    else if (ed === day) tm = `<small>do</small>${hm(e.end)}`;
    else tm = '<small>cały</small><small>dzień</small>';
    const cls = (e.start <= now && now < e.end ? 'now' : '') + (e.end <= now && day === todayS() ? ' past' : '') + (e.pending ? ' pending' : '');
    return `<div class="ev ${cls}" data-ev="${esc(e.id)}" style="--c:${c}"><div class="ev-time">${tm}</div><div class="ev-b"><b>${esc(e.title || 'Bez tytułu')}</b>${e.location ? `<span>${I.pin}${esc(e.location.split('\n')[0])}</span>` : ''}${e.recurring ? `<span>${I.repeat.replace(/16/g, '13')}powtarza się</span>` : ''}</div></div>`;
  }
  function renderAgenda(animate) {
    const a = $('#agenda'); if (!a) return;
    const day = ui.sel;
    $('#ag-title').textContent = relDay(day) === 'Dziś' ? 'Dziś, ' + longDay(day).split(', ')[1] : longDay(day);
    const evs = dayIdx.get(day) || [];
    const tasks = state.todos.filter(x => x.due === day).sort(sortTasks);
    const loading = cal.loading.has(ui.month) && !cal.months[ui.month];
    const n = evs.length + tasks.filter(x => !x.done).length;
    $('#ag-count').textContent = loading ? 'wczytywanie…' : n ? `${n} ${n === 1 ? 'pozycja' : n < 5 ? 'pozycje' : 'pozycji'}` : '';
    const allDay = evs.filter(e => e.allDay), timed = evs.filter(e => !e.allDay);
    const items = [...timed.map(e => ({ k: e.start, h: evHtml(e, day) })), ...tasks.filter(x => x.time).map(x => ({ k: atTime(x.due, x.time), h: taskHtml(x, { showDate: false }) }))].sort((p, q) => p.k - q.k);
    let h = '';
    if (allDay.length) h += `<div class="allday">${allDay.map(e => evHtml(e, day)).join('')}</div>`;
    h += items.map(x => x.h).join('');
    const untimed = tasks.filter(x => !x.time);
    if (untimed.length) h += `<div class="sec-h"><span>Zadania</span><b>${untimed.length}</b></div>` + untimed.map(x => taskHtml(x, { showDate: false })).join('');
    if (!h) h = loading ? '<div class="skel"></div><div class="skel" style="opacity:.6"></div>' : `<div class="free">${I.sun}<span>${cal.conn === false ? 'Brak zadań na ten dzień.' : 'Wolny dzień — nic w kalendarzu.'}</span></div>`;
    a.innerHTML = h;
    if (animate) [...a.children].forEach((c, i) => { c.style.animation = `rise .5s var(--ease) both ${Math.min(i, 10) * 45}ms`; });
    views.cal?.update();
  }
  function findEv(id) {
    for (const m of Object.values(cal.months)) { const e = m.events.find(x => x.id === id); if (e) return e; }
    return null;
  }
  function onAgendaClick(e) {
    if (e.target.tagName === 'INPUT') return;
    const row = e.target.closest('.task');
    if (row) {
      const t = state.todos.find(x => x.id === row.dataset.id); if (!t) return;
      if (e.target.closest('.chk')) toggleTask(t, row, () => { renderAgenda(); renderGrid(); });
      else taskSheet(t);
      return;
    }
    const ev = e.target.closest('[data-ev]');
    if (ev) { const x = findEv(ev.dataset.ev); if (x) { vib(); eventSheet(x); } }
  }

  /* ---------- szczegóły wydarzenia ---------- */
  const ALARMS = [[null, 'Brak'], [0, 'W chwili rozpoczęcia'], [5, '5 min wcześniej'], [10, '10 min wcześniej'], [15, '15 min wcześniej'], [30, '30 min wcześniej'], [60, '1 godz. wcześniej'], [120, '2 godz. wcześniej'], [1440, '1 dzień wcześniej'], [2880, '2 dni wcześniej']];
  const ALARMS_AD = [[null, 'Brak'], [-540, 'W dniu wydarzenia (9:00)'], [900, 'Dzień wcześniej (9:00)'], [2340, '2 dni wcześniej (9:00)'], [9540, 'Tydzień wcześniej (9:00)']];
  const alarmLabel = (a, allDay) => { if (a == null) return null; const f = (allDay ? ALARMS_AD : ALARMS).find(x => x[0] === a); return f ? f[1] : a > 0 ? `${a} min wcześniej` : `${-a} min po rozpoczęciu`; };
  const linkify = s => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  function whenText(e) {
    if (e.allDay) {
      const last = addDays(e.end, -1);
      return e.start === last ? `${cap(longDay(e.start))}<small>Cały dzień</small>` : `${cap(longDay(e.start))} – ${longDay(last)}<small>Całe dni</small>`;
    }
    const sd = ymd(new Date(e.start)), ed = ymd(new Date(Math.max(e.start, e.end - 1)));
    if (sd === ed) return `${cap(longDay(sd))}<small>${hm(e.start)} – ${hm(e.end)} · ${fmtDur(e.end - e.start)}</small>`;
    return `${cap(longDay(sd))}, ${hm(e.start)}<small>do: ${longDay(ed)}, ${hm(e.end)}</small>`;
  }
  function eventSheet(e) {
    const c = calById(e.cal), ro = c && !c.writable;
    const rows = [];
    rows.push(`<div class="det-row" style="--c:${c?.color || '#3DB2FF'}"><i class="cdot"></i><span>${esc(c?.name || 'Kalendarz')}${ro ? ' · tylko do odczytu' : ''}</span></div>`);
    if (e.location) rows.push(`<div class="det-row">${I.pin}<a href="https://maps.apple.com/?q=${encodeURIComponent(e.location)}" target="_blank" rel="noopener">${esc(e.location)}</a></div>`);
    if (e.alarm != null) rows.push(`<div class="det-row">${I.bell}<span>${esc(alarmLabel(e.alarm, e.allDay))}</span></div>`);
    if (e.recurring) rows.push(`<div class="det-row">${I.repeat}<span>Wydarzenie cykliczne${e.override ? ' (to wystąpienie zmieniono osobno)' : ''}</span></div>`);
    if (e.notes) rows.push(`<div class="det-row">${I.note.replace(/13/g, '16')}<span>${linkify(e.notes)}</span></div>`);
    const acts = ro ? '' : e.recurring
      ? `<div class="actions"><button class="btn white" id="es-edit">Edytuj serię</button></div><div class="actions" style="margin-top:10px"><button class="btn danger" id="es-del1">Usuń to wystąpienie</button><button class="btn danger" id="es-delall">Usuń serię</button></div>`
      : `<div class="actions"><button class="btn danger" id="es-del">Usuń</button><button class="btn white" id="es-edit">Edytuj</button></div>`;
    openSheet({
      title: 'Wydarzenie',
      html: `<div class="det"><h3>${esc(e.title || 'Bez tytułu')}</h3><div class="when">${whenText(e)}</div></div><div class="det-rows">${rows.join('')}</div>${acts}`,
      mount(b, sh) {
        $('#es-edit', b)?.addEventListener('click', () => { vib(); eventForm(e); });
        const del = (scope) => async () => { sh.close(); await removeEvent(e, scope); };
        if ($('#es-del', b)) arm($('#es-del', b), del('all'));
        if ($('#es-del1', b)) arm($('#es-del1', b), del('one'));
        if ($('#es-delall', b)) arm($('#es-delall', b), del('all'), 'Cała seria?');
      },
    });
  }

  /* ---------- formularz wydarzenia ---------- */
  function eventForm(e, day) {
    const isNew = !e;
    if (isNew && !writableCals().length && cal.conn !== false) { toast('Kalendarz jeszcze się wczytuje…'); loadMonth(ui.month, true); return; }
    let allDay, s, en;
    if (e) { allDay = e.allDay; s = e.start; en = e.end; }
    else {
      allDay = false;
      const base = parseYmd(day || todayS()), now = new Date();
      if (ymd(base) === todayS()) base.setHours(now.getHours() + 1, 0, 0, 0); else base.setHours(9, 0, 0, 0);
      s = base.getTime(); en = s + 3600e3;
    }
    const sDate = allDay ? s : ymd(new Date(s)), eDate = allDay ? addDays(en, -1) : ymd(new Date(Math.max(s, en - 1)));
    const sTime = allDay ? '09:00' : hm(s), eTime = allDay ? '10:00' : hm(en);
    let calId = e ? e.cal : defaultCal()?.id;
    const alarmOpts = ad => (ad ? ALARMS_AD : ALARMS).concat(e && e.alarm != null && !(ad ? ALARMS_AD : ALARMS).some(x => x[0] === e.alarm) && ad === e.allDay ? [[e.alarm, alarmLabel(e.alarm, ad)]] : []);
    const optHtml = (ad, val) => alarmOpts(ad).map(([v, l]) => `<option value="${v ?? ''}" ${v === val ? 'selected' : ''}>${l}</option>`).join('');
    openSheet({
      title: isNew ? 'Nowe wydarzenie' : 'Edycja wydarzenia',
      html: `
        <input class="big-inp" id="ef-title" placeholder="Tytuł" value="${esc(e?.title || '')}" maxlength="300" enterkeyhint="done">
        ${e?.recurring ? `<p class="note">${I.repeat.replace(/16/g, '13')} To wydarzenie się powtarza — zmiany obejmą całą serię${e.override ? '' : ' (przesunięcie godziny przesuwa wszystkie wystąpienia)'}.</p>` : ''}
        <div class="opt" id="ef-adrow"><svg width="20" height="20" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 3.5v17" stroke="currentColor" stroke-width="2"/></svg><span class="lbl">Cały dzień</span><span class="sw ${allDay ? 'on' : ''}" id="ef-ad">${HAP}</span></div>
        <div class="opt dt">${I.cal.replace(/13/g, '20')}<span class="lbl">Początek</span><input type="date" id="ef-sd" value="${sDate}"><input type="time" id="ef-st" value="${sTime}" ${allDay ? 'hidden' : ''}></div>
        <div class="opt dt">${I.clock.replace(/13/g, '20')}<span class="lbl">Koniec</span><input type="date" id="ef-ed" value="${eDate}"><input type="time" id="ef-et" value="${eTime}" ${allDay ? 'hidden' : ''}></div>
        ${isNew && writableCals().length > 1 ? `<div class="opt col"><span class="lbl">Kalendarz</span><div class="calpick" id="ef-cal">${writableCals().map(c => `<button type="button" data-c="${esc(c.id)}" style="--c:${c.color}" aria-pressed="${c.id === calId}"><i></i>${esc(c.name)}</button>`).join('')}</div></div>` : ''}
        <div class="opt">${I.bell.replace(/16/g, '20')}<span class="lbl">Przypomnienie</span><select id="ef-alarm">${optHtml(allDay, e ? e.alarm : (allDay ? null : 15))}</select></div>
        <label class="field"><span>Miejsce</span><input id="ef-loc" placeholder="Adres lub nazwa miejsca" value="${esc(e?.location || '')}"></label>
        <label class="field"><span>Notatki</span><textarea id="ef-notes" rows="3" placeholder="Opis, link…">${esc(e?.notes || '')}</textarea></label>
        <div class="actions"><button class="btn ghost" id="ef-cancel">Anuluj</button><button class="btn primary" id="ef-save">${isNew ? 'Dodaj' : 'Zapisz'}</button></div>`,
      mount(b, sh) {
        const g = id => $('#' + id, b);
        let ad = allDay;
        if (isNew) setTimeout(() => g('ef-title').focus(), 380);
        if (e?.recurring) g('ef-adrow').hidden = true;
        g('ef-adrow').addEventListener('click', ev => {
          if (ev.target.tagName === 'INPUT') return;
          ad = !ad; vib();
          g('ef-ad').classList.toggle('on', ad);
          g('ef-st').hidden = ad; g('ef-et').hidden = ad;
          const cur = g('ef-alarm').value;
          g('ef-alarm').innerHTML = optHtml(ad, cur === '' ? null : ad ? null : 15);
        });
        // przesunięcie początku przesuwa koniec (zachowuje długość)
        let lastStart = null;
        const startMs = () => ad ? parseYmd(g('ef-sd').value).getTime() : atTime(g('ef-sd').value, g('ef-st').value || '00:00');
        const endMs = () => ad ? parseYmd(g('ef-ed').value).getTime() : atTime(g('ef-ed').value, g('ef-et').value || '00:00');
        const remember = () => { if (g('ef-sd').value) lastStart = startMs(); };
        remember();
        const onStart = () => {
          if (!g('ef-sd').value || lastStart == null) return remember();
          const delta = startMs() - lastStart;
          if (g('ef-ed').value) {
            const ne = new Date(endMs() + delta);
            g('ef-ed').value = ymd(ne);
            if (!ad) g('ef-et').value = pad(ne.getHours()) + ':' + pad(ne.getMinutes());
          }
          remember();
        };
        g('ef-sd').addEventListener('change', onStart); g('ef-st').addEventListener('change', onStart);
        g('ef-cal')?.addEventListener('click', ev => { const x = ev.target.closest('button'); if (!x) return; vib(); calId = x.dataset.c; $$('button', g('ef-cal')).forEach(y => y.setAttribute('aria-pressed', y === x)); });
        g('ef-cancel').addEventListener('click', () => sh.close());
        g('ef-title').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); g('ef-title').blur(); } });
        g('ef-save').addEventListener('click', async () => {
          const title = g('ef-title').value.trim();
          if (!title) { g('ef-title').focus(); g('ef-title').animate([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'none' }], { duration: 300 }); return; }
          if (!g('ef-sd').value || !g('ef-ed').value) { toast('Uzupełnij daty', { err: true }); return; }
          let start, end;
          if (ad) { start = g('ef-sd').value; end = addDays(g('ef-ed').value < start ? start : g('ef-ed').value, 1); }
          else { start = startMs(); end = Math.max(start, endMs()); }
          const av = g('ef-alarm').value;
          const fields = { title, allDay: ad, start, end, location: g('ef-loc').value.trim(), notes: g('ef-notes').value.trim(), alarm: av === '' ? null : Number(av) };
          sh.close(); vib(10);
          if (isNew) await createEvent(calId, fields); else await updateEvent(e, fields);
        });
      },
    });
  }

  // zapis z natychmiastowym podglądem (optymistycznie), potem potwierdzenie z iCloud
  function monthsFor(fields) {
    const s = fields.allDay ? fields.start : ymd(new Date(fields.start));
    return [s.slice(0, 7)];
  }
  function putTemp(ev) {
    const mk = monthsFor(ev)[0];
    (cal.months[mk] ||= { events: [], at: 0 }).events.push(ev);
    reindex(); if (ui.tab === 'cal') { renderGrid(); renderAgenda(); }
  }
  async function createEvent(calId, fields) {
    const tmp = { id: 'tmp-' + uid(), href: '', etag: '', cal: calId, uid: '', ...fields, recurring: false, rid: null, override: false, pending: true };
    putTemp(tmp);
    const day = fields.allDay ? fields.start : ymd(new Date(fields.start));
    if (ui.tab === 'cal' && day !== ui.sel) selectDay(day);
    try {
      await Cloud.fn('ical', { action: 'create', cal: calId, fields, tz: TZ });
      toast('Zapisano w kalendarzu iPhone\'a');
    } catch (e) { toast('Nie zapisano: ' + calErrMsg(e), { err: true, ms: 5000 }); }
    await loadMonth(monthsFor(fields)[0], true);
    if (monthsFor(fields)[0] !== ui.month) loadMonth(ui.month, true);
  }
  async function updateEvent(e, fields) {
    Object.values(cal.months).forEach(m => m.events.forEach(x => { if (x.id === e.id) Object.assign(x, fields, { pending: true }); }));
    reindex(); if (ui.tab === 'cal') { renderGrid(); renderAgenda(); }
    try {
      await Cloud.fn('ical', { action: 'update', href: e.href, rid: e.rid, fields, tz: TZ });
      toast('Zmiany zapisane');
    } catch (err) { toast('Nie zapisano: ' + calErrMsg(err), { err: true, ms: 5000 }); }
    await loadMonth(ui.month, true);
  }
  async function deleteEventRaw(href, rid, scope) {
    return Cloud.fn('ical', { action: 'delete', href, rid, scope, tz: TZ });
  }
  async function removeEvent(e, scope) {
    Object.values(cal.months).forEach(m => { m.events = m.events.filter(x => scope === 'all' ? x.href !== e.href : x.id !== e.id); });
    reindex(); if (ui.tab === 'cal') { renderGrid(); renderAgenda(); }
    try {
      await deleteEventRaw(e.href, e.rid, scope);
      toast(scope === 'one' ? 'Usunięto to wystąpienie' : 'Usunięto z kalendarza');
    } catch (err) { toast('Nie usunięto: ' + calErrMsg(err), { err: true, ms: 5000 }); }
    await loadMonth(ui.month, true);
  }

  /* ---------- połączenie z iCloud ---------- */
  function connectSheet() {
    openSheet({
      title: 'Kalendarz iPhone\'a',
      html: `
        <p class="note">Aplikacja łączy się z <b>Kalendarzem iCloud</b> — tym samym, który masz na iPhonie. Apple wymaga do tego specjalnego <b>hasła do aplikacji</b> (nie podawaj zwykłego hasła Apple ID).</p>
        <ol class="steps">
          <li>Otwórz <a href="https://account.apple.com/account/manage" target="_blank" rel="noopener">account.apple.com</a> i zaloguj się.</li>
          <li>Wejdź w <b>Logowanie i bezpieczeństwo → Hasła do aplikacji</b>, kliknij <b>+</b> i nazwij je „Grochu Plan”.</li>
          <li>Skopiuj hasło (wygląda jak <b>abcd-efgh-ijkl-mnop</b>) i wklej poniżej razem ze swoim Apple ID.</li>
          <li>Na iPhonie: <b>Ustawienia → [Twoje imię] → iCloud → Kalendarze</b> muszą być włączone.</li>
        </ol>
        <form id="cn-form" autocomplete="off">
          <label class="field"><span>Apple ID (e-mail)</span><input id="cn-id" type="email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="ty@icloud.com" required value="${esc(cal.appleId || '')}"></label>
          <label class="field"><span>Hasło do aplikacji</span><input id="cn-pw" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="xxxx-xxxx-xxxx-xxxx" required style="font-family:var(--f-mono);letter-spacing:.04em"></label>
          <p class="form-err" id="cn-err" hidden></p>
          <button class="btn primary wide" type="submit" id="cn-go">Połącz</button>
          <p class="note" style="margin-top:12px">Hasło jest szyfrowane i zapisane tylko na serwerze Twojego projektu Supabase. W każdej chwili możesz je unieważnić na account.apple.com albo rozłączyć w ustawieniach.</p>
        </form>`,
      mount(b, sh) {
        $('#cn-form', b).addEventListener('submit', async ev => {
          ev.preventDefault();
          const id = $('#cn-id', b).value.trim(), pw = $('#cn-pw', b).value.trim();
          const err = $('#cn-err', b), go = $('#cn-go', b);
          err.hidden = true;
          if (!id || !pw) { err.textContent = 'Podaj Apple ID i hasło do aplikacji.'; err.hidden = false; return; }
          go.disabled = true; go.innerHTML = '<span class="spin"></span>Łączenie z iCloud…';
          try {
            const r = await Cloud.fn('ical', { action: 'connect', appleId: id, password: pw, tz: TZ });
            cal.conn = true; cal.appleId = r.appleId; cal.calendars = r.calendars || []; cal.error = null; cal.months = {};
            persistCal();
            sh.close(); vib(20);
            burst($('#fab'), 30, 2);
            toast(`Połączono — ${cal.calendars.length} ${cal.calendars.length === 1 ? 'kalendarz' : 'kalendarze'}`);
            if (ui.tab !== 'cal') setTab('cal'); else renderCal();
            loadMonth(ui.month, true);
          } catch (e) {
            err.textContent = e.code === 'icloud_auth' ? 'iCloud odrzucił dane. Sprawdź Apple ID i wygeneruj nowe hasło do aplikacji.' : 'Nie udało się: ' + calErrMsg(e);
            err.hidden = false;
          } finally { go.disabled = false; go.textContent = 'Połącz'; }
        });
      },
    });
  }

  /* ---------- ustawienia ---------- */
  function settingsSheet() {
    const u = Cloud.user;
    const st = { ok: 'Zsynchronizowano', syncing: 'Synchronizacja…', offline: 'Brak internetu — zmiany wyślą się później', error: 'Błąd synchronizacji', idle: '—' }[Cloud.status] || '';
    const calHtml = cal.conn === true
      ? `<div class="acc" style="margin-top:4px"><div class="av">${I.apple}</div><div><b>${esc(cal.appleId || 'iCloud')}</b><span>Kalendarz iCloud połączony</span></div></div>
         <div class="set-list">${cal.calendars.map(c => `<div class="cal-row" style="--c:${c.color}" data-c="${esc(c.id)}"><i></i><b>${esc(c.name)}<small>${c.writable ? (defaultCal()?.id === c.id ? 'domyślny dla nowych' : 'można zapisywać') : 'tylko do odczytu'}</small></b>${c.writable ? `<button class="def ${defaultCal()?.id === c.id ? 'on' : ''}" data-def>Domyślny</button>` : ''}<span class="sw ${hidden().has(c.id) ? '' : 'on'}" data-vis>${HAP}</span></div>`).join('')}</div>
         <div class="actions"><button class="btn danger" id="st-disc">Rozłącz</button><button class="btn" id="st-ref">Odśwież</button></div>`
      : `<p class="note">Kalendarz iPhone'a nie jest połączony.</p><button class="btn white wide" id="st-conn">Połącz z kalendarzem iPhone'a</button>`;
    openSheet({
      title: 'Ustawienia',
      html: `
        <div class="acc"><div class="av">${esc((u?.email || '?')[0].toUpperCase())}</div><div><b>${esc(u?.email || '')}</b><span>${st}</span></div></div>
        <div class="sec-h" style="margin-top:8px"><span>Kalendarz</span></div>
        ${calHtml}
        <div class="sec-h"><span>Konto</span></div>
        <button class="btn danger wide" id="st-out">Wyloguj się</button>
        <p class="note" style="text-align:center;margin-top:18px">Grochu Plan · wersja 8</p>`,
      mount(b, sh) {
        $('#st-conn', b)?.addEventListener('click', () => connectSheet());
        $('#st-ref', b)?.addEventListener('click', async () => { vib(); sh.close(); if (await loadMonth(ui.month, true)) toast('Kalendarz odświeżony'); });
        if ($('#st-disc', b)) arm($('#st-disc', b), async () => {
          try { await Cloud.fn('ical', { action: 'disconnect' }); } catch (e) { toast('Nie rozłączono: ' + calErrMsg(e), { err: true }); return; }
          cal.conn = false; cal.calendars = []; cal.months = {}; cal.appleId = null; persistCal(); reindex();
          state.todos.forEach(t => { t.ev = null; }); save();
          sh.close(); toast('Kalendarz rozłączony'); refreshAll();
        });
        b.addEventListener('click', ev => {
          if (ev.target.tagName === 'INPUT') return;
          const row = ev.target.closest('.cal-row'); if (!row) return;
          const id = row.dataset.c;
          if (ev.target.closest('[data-vis]')) {
            const h = hidden(); h.has(id) ? h.delete(id) : h.add(id);
            state.cfg.hidden = [...h]; save(); vib();
            row.querySelector('[data-vis]').classList.toggle('on', !h.has(id));
            reindex(); if (ui.tab === 'cal') { renderGrid(); renderAgenda(); }
          } else if (ev.target.closest('[data-def]')) {
            state.cfg.defCal = id; save(); vib();
            $$('.cal-row', b).forEach(r => { const on = r.dataset.c === id; r.querySelector('.def')?.classList.toggle('on', on); const sm = r.querySelector('small'); if (sm && r.querySelector('.def')) sm.textContent = on ? 'domyślny dla nowych' : 'można zapisywać'; });
          }
        });
        arm($('#st-out', b), async () => {
          try { await Cloud.signOut(); } catch (e) { toast(e.message, { err: true }); return; }
          sh.close();
          localStorage.removeItem(KEY); localStorage.removeItem(CALKEY);
          location.reload();
        }, 'Wylogować?');
      },
    });
  }

  /* ================= całość ================= */
  function refreshAll(fresh) {
    reindex();
    renderHero();
    if (ui.tab === 'todo') renderList({ fresh });
    else { renderGrid(); renderAgenda(); }
  }
  function eyebrow() { const d = new Date(); $('#eyebrow').textContent = `${WD[d.getDay()]}, ${d.getDate()} ${MGEN[d.getMonth()]}`; }

  const views = {};
  function startApp() {
    $('#auth').hidden = true;
    $('#app').hidden = false;
    eyebrow();
    setInterval(eyebrow, 60000);
    views.todo = scrollbar($('#v-todo'), $('#stage'), { top: 8, bottom: 112 });
    views.cal = scrollbar($('#v-cal'), $('#stage'), { top: 8, bottom: 112 });
    reindex();
    renderTodo();
    Cloud.attach({
      getState: () => state,
      applyState: s => { state = { todos: s.todos || [], cfg: s.cfg || {} }; persist(); refreshAll(); },
    });
    Cloud.onChange(syncBadge);
    syncBadge();
    loadMonth(ui.month, true);
    // o północy przeliczamy „dziś”
    let lastDay = todayS();
    setInterval(() => { if (todayS() !== lastDay) { lastDay = todayS(); eyebrow(); refreshAll(); } }, 30000);
  }

  /* ---------- logowanie ---------- */
  function authScreen() {
    $('#auth').hidden = false;
    $('#app').hidden = true;
    let mode = 'in';
    const seg = $('#auth-seg'), err = $('#auth-err'), btn = $('#a-submit');
    seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      mode = b.dataset.auth;
      seg.style.setProperty('--i', mode === 'in' ? 0 : 1);
      $$('button', seg).forEach(x => x.setAttribute('aria-pressed', x === b));
      $('#a-pass2-row').hidden = mode === 'in';
      $('#a-pass').autocomplete = mode === 'in' ? 'current-password' : 'new-password';
      btn.textContent = mode === 'in' ? 'Zaloguj się' : 'Załóż konto';
      err.hidden = true;
    });
    $('#auth-form').addEventListener('submit', async e => {
      e.preventDefault();
      const email = $('#a-email').value.trim(), pass = $('#a-pass').value;
      err.hidden = true;
      if (!email || pass.length < 6) { err.textContent = 'Podaj e-mail i hasło (min. 6 znaków).'; err.hidden = false; return; }
      if (mode === 'up' && pass !== $('#a-pass2').value) { err.textContent = 'Hasła się różnią.'; err.hidden = false; return; }
      btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
      try {
        if (mode === 'in') await Cloud.signIn(email, pass); else await Cloud.signUp(email, pass);
        startApp();
      } catch (x) {
        err.textContent = /invalid login|invalid_credentials/i.test(x.message + x.code) ? 'Zły e-mail lub hasło.' : /already registered|user_already_exists/i.test(x.message + x.code) ? 'To konto już istnieje — zaloguj się.' : x.message;
        err.hidden = false;
      } finally { btn.disabled = false; btn.textContent = mode === 'in' ? 'Zaloguj się' : 'Załóż konto'; }
    });
  }

  if (Cloud.user) startApp(); else authScreen();
  if ('serviceWorker' in navigator && !Cloud.LOCAL) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
