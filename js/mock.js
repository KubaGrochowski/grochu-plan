/* Grochu Plan — atrapa kalendarza iCloud tylko do podglądu lokalnego (localhost?local). Na produkcji nic nie robi. */
(() => {
  if (!window.Cloud?.LOCAL) return;
  const DAY = 864e5;
  const cals = [
    { id: 'https://p1-caldav.icloud.com/1/calendars/home/', name: 'Dom', color: '#34AADC', writable: true, order: 1 },
    { id: 'https://p1-caldav.icloud.com/1/calendars/work/', name: 'Praca', color: '#FF9500', writable: true, order: 2 },
    { id: 'https://p1-caldav.icloud.com/1/calendars/holidays/', name: 'Święta w Polsce', color: '#FF2D55', writable: false, order: 3 },
  ];
  let connected = !/nocal/.test(location.search);
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const at = (d, h, m = 0) => { const x = new Date(t0); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.getTime(); };
  const ds = d => { const x = new Date(t0); x.setDate(x.getDate() + d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  let n = 0;
  const mk = (cal, f) => { const href = cals[cal].id + 'ev' + (++n) + '.ics'; return { id: href + '|', href, etag: '"1"', cal: cals[cal].id, uid: 'u' + n, location: '', notes: '', alarm: null, recurring: false, rid: null, override: false, ...f }; };
  let events = [
    mk(1, { title: 'Daily z zespołem', allDay: false, start: at(0, 9, 30), end: at(0, 9, 45), location: 'Google Meet', alarm: 5 }),
    mk(0, { title: 'Obiad z rodzicami', allDay: false, start: at(0, 14), end: at(0, 15, 30), location: 'ul. Długa 12, Kraków' }),
    mk(0, { title: 'Siłownia — nogi', allDay: false, start: at(0, 18), end: at(0, 19, 15), notes: 'Przysiad 5×5, wykroki' }),
    mk(1, { title: 'Prezentacja dla klienta', allDay: false, start: at(1, 11), end: at(1, 12), alarm: 30 }),
    mk(0, { title: 'Urodziny Ani', allDay: true, start: ds(2), end: ds(3), alarm: 900 }),
    mk(0, { title: 'Wyjazd w góry', allDay: true, start: ds(5), end: ds(8), location: 'Zakopane' }),
    mk(1, { title: 'Przegląd kwartalny', allDay: false, start: at(3, 10), end: at(3, 12) }),
    mk(2, { title: 'Wigilia', allDay: true, start: '2026-12-24', end: '2026-12-25' }),
    mk(2, { title: 'Boże Narodzenie', allDay: true, start: '2026-12-25', end: '2026-12-26' }),
    mk(0, { title: 'Dentysta', allDay: false, start: at(-2, 16), end: at(-2, 16, 45) }),
  ];
  // cotygodniowa seria (pon/śr 7:00)
  const series = { title: 'Bieganie', cal: 0, h: 7, dur: 45, days: [1, 3], href: cals[0].id + 'run.ics', ex: new Set() };
  const expand = (from, to) => {
    const out = [];
    for (let t = from; t < to; t += DAY) {
      const d = new Date(t); if (!series.days.includes(d.getDay())) continue;
      d.setHours(series.h, 0, 0, 0); const s = d.getTime(); if (series.ex.has(s)) continue;
      out.push({ id: series.href + '|' + s, href: series.href, etag: '"1"', cal: cals[series.cal].id, uid: 'run', title: series.title, location: 'Park', notes: '', allDay: false, start: s, end: s + series.dur * 60000, alarm: 10, recurring: true, rid: s, override: false });
    }
    return out;
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const fail = (code, msg, status = 409) => { const e = new Error(msg); e.code = code; e.status = status; throw e; };
  window.MockCal = async body => {
    await wait(350 + Math.random() * 350);
    switch (body.action) {
      case 'status': return { connected, appleId: connected ? 'jan@icloud.com' : null };
      case 'connect': if (!/-/.test(body.password)) fail('icloud_auth', 'iCloud odrzucił Apple ID lub hasło do aplikacji', 401); connected = true; return { connected: true, appleId: body.appleId, calendars: cals };
      case 'disconnect': connected = false; return { connected: false };
      case 'events': {
        if (!connected) fail('not_connected', 'Kalendarz iCloud nie jest połączony');
        const inRange = e => { const s = e.allDay ? new Date(e.start + 'T00:00').getTime() : e.start, en = e.allDay ? new Date(e.end + 'T00:00').getTime() : e.end; return s < body.to && en > body.from; };
        return { calendars: cals, events: [...events.filter(inRange), ...expand(body.from, body.to)].map(e => ({ ...e })) };
      }
      case 'create': { const e = mk(cals.findIndex(c => c.id === body.cal), body.fields); e.cal = body.cal; events.push(e); return { ok: true, href: e.href, uid: e.uid }; }
      case 'update': {
        if (body.href === series.href) { series.title = body.fields.title; return { ok: true }; }
        const e = events.find(x => x.href === body.href); if (!e) fail('gone', 'Wydarzenie zniknęło', 404);
        Object.assign(e, body.fields); return { ok: true };
      }
      case 'delete': {
        if (body.href === series.href) { if (body.scope === 'one') series.ex.add(body.rid); else series.days = []; return { ok: true }; }
        events = events.filter(x => x.href !== body.href); return { ok: true };
      }
    }
    fail('bad_request', 'Nieznana akcja', 400);
  };
  // przykładowe zadania przy pierwszym uruchomieniu podglądu
  if (!localStorage.getItem('plancker.state.v1')) {
    const id = () => Math.random().toString(36).slice(2, 10);
    const now = Date.now();
    localStorage.setItem('plancker.state.v1', JSON.stringify({ cfg: {}, todos: [
      { id: id(), title: 'Odpisać na maile od klienta', notes: '', due: ds(0), time: '10:30', prio: 2, done: false, created: now - 5e5 },
      { id: id(), title: 'Kupić prezent dla Ani', notes: 'Książka albo słuchawki', due: ds(0), time: null, prio: 1, done: false, created: now - 4e5 },
      { id: id(), title: 'Zapłacić rachunek za prąd', notes: '', due: ds(-1), time: null, prio: 0, done: false, created: now - 3e5 },
      { id: id(), title: 'Rozciąganie 10 minut', notes: '', due: ds(0), time: null, prio: 0, done: true, doneAt: now - 2e5, created: now - 6e5 },
      { id: id(), title: 'Zarezerwować nocleg w Zakopanem', notes: '', due: ds(1), time: null, prio: 1, done: false, created: now - 2e5 },
      { id: id(), title: 'Przeczytać rozdział książki', notes: '', due: null, time: null, prio: 0, done: false, created: now - 1e5 },
      { id: id(), title: 'Przygotować slajdy na prezentację', notes: '', due: ds(1), time: '09:00', prio: 2, done: false, created: now },
    ] }));
  }
})();
