/*
  Plancker — ical: dwukierunkowy most między aplikacją a Kalendarzem iCloud (tym wbudowanym w iPhone'a) przez CalDAV.

  Jak to działa
  - Użytkownik podaje w aplikacji swoje Apple ID i HASŁO DO APLIKACJI (account.apple.com → Logowanie i bezpieczeństwo
    → Hasła do aplikacji). Funkcja sprawdza je w iCloud, szyfruje hasło (AES-GCM) i zapisuje w tabeli cal_accounts
    (bez polityk RLS — czytają ją tylko funkcje SQL z setup.sql, zawsze dla zalogowanego użytkownika).
  - Wydarzenia nie są kopiowane do Supabase: przy każdym odświeżeniu funkcja czyta je prosto z iCloud, a zmiany z aplikacji
    zapisuje prosto w iCloud. Dzięki temu iPhone i aplikacja zawsze widzą to samo.

  Akcje (POST JSON, nagłówek Authorization: Bearer <token użytkownika>):
    status | connect {appleId, password} | disconnect
    events {from, to, tz}            → { calendars, events } (wydarzenia cykliczne rozwinięte w podanym zakresie)
    create {cal, fields, tz} | update {href, rid?, fields, tz} | delete {href, rid?, scope: 'one'|'all', tz}
    fields = { title, allDay, start, end, location, notes, alarm }
      start/end: ms (UTC) dla wydarzeń z godziną, 'YYYY-MM-DD' dla całodniowych (end bez wliczenia, jak w iCalendar)
      alarm: minuty przed początkiem (0 = w chwili rozpoczęcia, ujemne = po początku, null = bez przypomnienia)

  Sekrety: nie są wymagane. Opcjonalnie CAL_KEY — własny klucz do szyfrowania haseł (domyślnie pochodzi z kluczy projektu).
*/

// deno-lint-ignore no-explicit-any
const DENO = (globalThis as any).Deno;
const env = (k: string): string => DENO?.env.get(k) ?? "";
const SUPABASE_URL = env("SUPABASE_URL");
const ICLOUD = "https://caldav.icloud.com/";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class HttpErr extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/* ================= czas i strefy ================= */
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    dtfCache.set(tz, f);
  }
  return f;
}
function validTz(tz: string) {
  try { dtf(tz); return true; } catch (_) { return false; }
}
type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number };
function wall(ms: number, tz: string): Wall {
  const p: Record<string, string> = {};
  for (const x of dtf(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
function offset(ms: number, tz: string) {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}
// czas „na zegarku” w danej strefie → ms UTC
function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string) {
  if (tz === "UTC") return Date.UTC(y, mo - 1, d, h, mi, s);
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const o = offset(guess, tz);
  let t = guess - o;
  const o2 = offset(t, tz);
  if (o2 !== o) t = guess - o2;
  return t;
}
const pad = (n: number, l = 2) => String(n).padStart(l, "0");
const icsUtc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const ymdStr = (ms: number) => new Date(ms).toISOString().slice(0, 10); // ms = Date.UTC(dnia)
const dateKey = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));

// Nazwy stref z Outlooka/Windows, które czasem trafiają do iCloud
const WINTZ: Record<string, string> = {
  "Central European Standard Time": "Europe/Warsaw", "Central Europe Standard Time": "Europe/Budapest",
  "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris",
  "GMT Standard Time": "Europe/London", "E. Europe Standard Time": "Europe/Bucharest",
  "FLE Standard Time": "Europe/Kiev", "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago", "Pacific Standard Time": "America/Los_Angeles",
  "UTC": "UTC", "Coordinated Universal Time": "UTC",
};
function mapTz(raw: string, deftz: string) {
  const t = raw.replace(/^"|"$/g, "").replace(/^\/[^/]+\/[^/]+\//, "");
  if (validTz(t)) return t;
  return WINTZ[t] || deftz;
}

/* ================= iCalendar: parsowanie i zapis ================= */
type Prop = { name: string; params: Record<string, string>; raw: string; value: string };
type Comp = { type: string; props: Prop[]; comps: Comp[] };

function parseLine(line: string): Prop {
  let i = 0, q = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') q = !q;
    else if (ch === ":" && !q) break;
  }
  const head = line.slice(0, i), value = line.slice(i + 1);
  const semi = head.indexOf(";");
  const name = (semi < 0 ? head : head.slice(0, semi)).toUpperCase();
  const raw = semi < 0 ? "" : head.slice(semi);
  const params: Record<string, string> = {};
  for (const m of raw.matchAll(/;([^=;]+)=("[^"]*"|[^;]*)/g)) params[m[1].toUpperCase()] = m[2].replace(/^"|"$/g, "");
  return { name, params, raw, value };
}
function parseICS(text: string): Comp {
  const root: Comp = { type: "ROOT", props: [], comps: [] };
  const stack: Comp[] = [root];
  const lines = text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    const p = parseLine(line);
    if (p.name === "BEGIN") {
      const c: Comp = { type: p.value.trim().toUpperCase(), props: [], comps: [] };
      stack[stack.length - 1].comps.push(c);
      stack.push(c);
    } else if (p.name === "END") {
      if (stack.length > 1) stack.pop();
    } else stack[stack.length - 1].props.push(p);
  }
  return root;
}
const enc = new TextEncoder();
function fold(line: string) {
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "", len = 0;
  for (const ch of line) {
    const l = enc.encode(ch).length;
    if (len + l > 75) { out.push(cur); cur = " "; len = 1; }
    cur += ch; len += l;
  }
  out.push(cur);
  return out.join("\r\n");
}
function serialize(c: Comp): string {
  const lines: string[] = [];
  const walk = (x: Comp) => {
    lines.push("BEGIN:" + x.type);
    for (const p of x.props) lines.push(fold(p.name + p.raw + ":" + p.value));
    x.comps.forEach(walk);
    lines.push("END:" + x.type);
  };
  if (c.type === "ROOT") c.comps.forEach(walk); else walk(c);
  return lines.join("\r\n") + "\r\n";
}
const unesc = (s: string) => s.replace(/\\([nN\\;,])/g, (_m, c) => (c === "n" || c === "N" ? "\n" : c));
const esc = (s: string) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const prop = (c: Comp, n: string) => c.props.find((p) => p.name === n);
const propText = (c: Comp, n: string) => { const p = prop(c, n); return p ? unesc(p.value) : ""; };
function setProp(c: Comp, name: string, value: string | null, raw = "") {
  const i = c.props.findIndex((p) => p.name === name);
  c.props = c.props.filter((p) => p.name !== name);
  if (value == null) return;
  const np: Prop = { name, params: {}, raw, value };
  if (i < 0) c.props.push(np); else c.props.splice(i, 0, np);
}

type DT =
  | { date: true; y: number; mo: number; d: number }
  | { date: false; y: number; mo: number; d: number; h: number; mi: number; s: number; tz: string; tzid: string | null };

function parseDT(p: Prop | undefined, deftz: string, value?: string): DT | null {
  if (!p) return null;
  const v = (value ?? p.value).trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return null;
  if (!m[4] || p.params.VALUE === "DATE") return { date: true, y: +m[1], mo: +m[2], d: +m[3] };
  const tzid = !m[7] && p.params.TZID ? p.params.TZID : null;
  const tz = m[7] ? "UTC" : tzid ? mapTz(tzid, deftz) : deftz;
  return { date: false, y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +(m[6] || 0), tz, tzid };
}
// klucz chwili: dla dat — północ UTC tego dnia, dla czasów — prawdziwe ms UTC
const dtKey = (t: DT) => (t.date ? Date.UTC(t.y, t.mo - 1, t.d) : zoned(t.y, t.mo, t.d, t.h, t.mi, t.s, t.tz));

function parseDur(v: string) {
  const m = v.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const ms = ((+(m[2] || 0) * 7 + +(m[3] || 0)) * 86400 + +(m[4] || 0) * 3600 + +(m[5] || 0) * 60 + +(m[6] || 0)) * 1000;
  return m[1] === "-" ? -ms : ms;
}
function multiKeys(c: Comp, name: string, deftz: string) {
  const keys: number[] = [];
  for (const p of c.props.filter((x) => x.name === name)) {
    for (const v of p.value.split(",")) { const t = parseDT(p, deftz, v); if (t) keys.push(dtKey(t)); }
  }
  return keys;
}

/* ================= reguły powtarzania (RRULE) ================= */
const WD = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const dayN = (y: number, mo: number, d: number) => Math.floor(Date.UTC(y, mo - 1, d) / 864e5);
const fromN = (n: number) => { const t = new Date(n * 864e5); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
const wdOf = (n: number) => new Date(n * 864e5).getUTCDay();
const dim = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

// Zwraca klucze (jak dtKey) kolejnych wystąpień od początku serii do toMs włącznie.
function expandRule(start: DT, rule: string, toMs: number): number[] {
  const r: Record<string, string> = {};
  for (const part of rule.split(";")) { const [k, v] = part.split("="); if (k && v != null) r[k.trim().toUpperCase()] = v.trim(); }
  const freq = r.FREQ;
  const interval = Math.max(1, +r.INTERVAL || 1);
  const count = r.COUNT ? +r.COUNT : Infinity;
  const time = start.date ? { h: 0, mi: 0, s: 0 } : { h: start.h, mi: start.mi, s: start.s };
  const keyOf = (n: number) => {
    const c = fromN(n);
    return start.date ? Date.UTC(c.y, c.mo - 1, c.d) : zoned(c.y, c.mo, c.d, time.h, time.mi, time.s, start.tz);
  };
  const approx = (n: number) => n * 864e5 + (time.h * 3600 + time.mi * 60 + time.s) * 1000;
  let until = Infinity;
  if (r.UNTIL) {
    const m = r.UNTIL.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
    if (m) {
      if (start.date) until = Date.UTC(+m[1], +m[2] - 1, +m[3]);
      else if (!m[4]) until = zoned(+m[1], +m[2], +m[3], 23, 59, 59, start.tz);
      else until = m[7] ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : zoned(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], start.tz);
    }
  }
  const byday = r.BYDAY
    ? r.BYDAY.split(",").map((s) => { const m = s.trim().match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/i); return m ? { n: m[1] ? +m[1] : 0, wd: WD.indexOf(m[2].toUpperCase()) } : null; }).filter((x): x is { n: number; wd: number } => !!x)
    : null;
  const bymd = r.BYMONTHDAY ? r.BYMONTHDAY.split(",").map(Number).filter(Boolean) : null;
  const bymonth = r.BYMONTH ? r.BYMONTH.split(",").map(Number).filter(Boolean) : null;
  const setpos = r.BYSETPOS ? r.BYSETPOS.split(",").map(Number).filter(Boolean) : null;
  const wkst = Math.max(0, WD.indexOf((r.WKST || "MO").toUpperCase()));
  const s0 = dayN(start.y, start.mo, start.d);

  const monthDays = (y: number, mo: number) => {
    const n1 = dayN(y, mo, 1), len = dim(y, mo);
    let set: number[] = [];
    if (byday) {
      for (const b of byday) {
        const all: number[] = [];
        for (let i = 0; i < len; i++) if (wdOf(n1 + i) === b.wd) all.push(n1 + i);
        if (!b.n) set.push(...all);
        else { const x = b.n > 0 ? all[b.n - 1] : all[all.length + b.n]; if (x != null) set.push(x); }
      }
      if (bymd) set = set.filter((n) => bymd.some((md) => (md > 0 ? md : len + md + 1) === n - n1 + 1));
    } else if (bymd) {
      set = bymd.map((md) => (md > 0 ? md : len + md + 1)).filter((md) => md >= 1 && md <= len).map((md) => n1 + md - 1);
    } else if (start.d <= len) set = [n1 + start.d - 1];
    return set;
  };

  const out: number[] = [];
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return [keyOf(s0)];
  let emitted = 0;
  for (let k = 0; k < 60000; k++) {
    let set: number[] = [];
    let periodStart: number;
    if (freq === "DAILY") {
      periodStart = s0 + k * interval;
      set = [periodStart];
      if (byday) set = set.filter((n) => byday.some((b) => b.wd === wdOf(n)));
    } else if (freq === "WEEKLY") {
      periodStart = s0 - ((wdOf(s0) - wkst + 7) % 7) + k * 7 * interval;
      const days = byday ? byday.map((b) => b.wd) : [wdOf(s0)];
      set = days.map((wd) => periodStart + ((wd - wkst + 7) % 7));
    } else if (freq === "MONTHLY") {
      const mi = start.mo - 1 + k * interval;
      const y = start.y + Math.floor(mi / 12), mo = (mi % 12) + 1;
      periodStart = dayN(y, mo, 1);
      set = monthDays(y, mo);
    } else {
      const y = start.y + k * interval;
      periodStart = dayN(y, 1, 1);
      for (const mo of bymonth || [start.mo]) set.push(...monthDays(y, mo));
    }
    if (bymonth && freq !== "YEARLY") set = set.filter((n) => bymonth.includes(fromN(n).mo));
    set = [...new Set(set)].sort((a, b) => a - b);
    if (setpos) set = setpos.map((p) => (p > 0 ? set[p - 1] : set[set.length + p])).filter((x) => x != null).sort((a, b) => a - b);
    if (approx(periodStart) > toMs + 2 * 864e5 || approx(periodStart) > until + 2 * 864e5) break;
    for (const n of set) {
      if (n < s0) continue;
      const a = approx(n);
      if (a > until + 2 * 864e5) return out;
      const exact = a > toMs - 3 * 864e5 || a > until - 3 * 864e5 ? keyOf(n) : a;
      if (exact > until) return out;
      if (++emitted > count) return out;
      if (exact > toMs + 2 * 864e5) return out;
      if (a >= toMs - 400 * 864e5) out.push(exact === a ? keyOf(n) : exact);
    }
  }
  return out;
}

/* ================= wydarzenia → instancje dla aplikacji ================= */
type Info = { uid: string; title: string; location: string; notes: string; start: DT; durMs: number; days: number; alarm: number | null };
function info(v: Comp, tz: string): Info | null {
  const start = parseDT(prop(v, "DTSTART"), tz);
  if (!start) return null;
  const de = parseDT(prop(v, "DTEND"), tz), du = prop(v, "DURATION");
  let durMs = 0, days = 1;
  if (start.date) {
    if (de) days = Math.max(1, Math.round((dtKey(de) - dtKey(start)) / 864e5));
    else if (du) days = Math.max(1, Math.round(parseDur(du.value) / 864e5));
  } else {
    const s = dtKey(start);
    if (de) durMs = Math.max(0, (de.date ? zoned(de.y, de.mo, de.d, 0, 0, 0, start.tz) : dtKey(de)) - s);
    else if (du) durMs = Math.max(0, parseDur(du.value));
  }
  let alarm: number | null = null;
  const al = v.comps.find((c) => c.type === "VALARM" && prop(c, "TRIGGER") && !prop(c, "TRIGGER")!.params.VALUE);
  if (al) alarm = Math.round(-parseDur(prop(al, "TRIGGER")!.value) / 60000);
  return {
    uid: propText(v, "UID"), title: propText(v, "SUMMARY"), location: propText(v, "LOCATION"),
    notes: propText(v, "DESCRIPTION"), start, durMs, days, alarm,
  };
}

type Meta = { href: string; etag: string; cal: string };
type Inst = {
  id: string; href: string; etag: string; cal: string; uid: string; title: string; location: string; notes: string;
  allDay: boolean; start: number | string; end: number | string; alarm: number | null;
  recurring: boolean; rid: number | null; override: boolean;
};

function makeInst(meta: Meta, i: Info, key: number, rid: number | null, recurring: boolean, override: boolean, tz: string, from: number, to: number): Inst | null {
  let start: number | string, end: number | string, s: number, e: number;
  if (i.start.date) {
    start = ymdStr(key);
    end = ymdStr(key + i.days * 864e5);
    const a = fromN(Math.floor(key / 864e5)), b = fromN(Math.floor(key / 864e5) + i.days);
    s = zoned(a.y, a.mo, a.d, 0, 0, 0, tz);
    e = zoned(b.y, b.mo, b.d, 0, 0, 0, tz);
  } else {
    start = s = key;
    end = e = key + i.durMs;
  }
  if (!(s < to && (e > from || (e === s && s >= from)))) return null;
  return {
    id: meta.href + "|" + (rid ?? ""), href: meta.href, etag: meta.etag, cal: meta.cal, uid: i.uid,
    title: i.title, location: i.location, notes: i.notes, allDay: i.start.date, start, end, alarm: i.alarm,
    recurring, rid, override,
  };
}

function expandResource(text: string, meta: Meta, from: number, to: number, tz: string): Inst[] {
  const root = parseICS(text);
  const vcal = root.comps.find((c) => c.type === "VCALENDAR") || root;
  const vevents = vcal.comps.filter((c) => c.type === "VEVENT");
  const masters = vevents.filter((v) => !prop(v, "RECURRENCE-ID"));
  const overrides = new Map<number, Comp>();
  for (const v of vevents) {
    const r = parseDT(prop(v, "RECURRENCE-ID"), tz);
    if (r) overrides.set(dtKey(r), v);
  }
  const out: Inst[] = [];
  const push = (x: Inst | null) => { if (x) out.push(x); };
  for (const m of masters) {
    const i = info(m, tz);
    if (!i) continue;
    const rr = prop(m, "RRULE");
    if (!rr) { push(makeInst(meta, i, dtKey(i.start), null, false, false, tz, from, to)); continue; }
    const ex = new Set(multiKeys(m, "EXDATE", tz));
    const keys = expandRule(i.start, rr.value, to);
    for (const k of multiKeys(m, "RDATE", tz)) if (!keys.includes(k)) keys.push(k);
    for (const k of keys) {
      if (ex.has(k)) continue;
      const ov = overrides.get(k);
      if (ov) {
        const oi = info(ov, tz);
        if (oi && !/^CANCELLED$/i.test(propText(ov, "STATUS"))) push(makeInst(meta, oi, dtKey(oi.start), k, true, true, tz, from, to));
        overrides.delete(k);
      } else push(makeInst(meta, i, k, k, true, false, tz, from, to));
    }
    // zmienione wystąpienia przeniesione poza wyliczony zakres
    for (const [k, ov] of [...overrides]) {
      const oi = info(ov, tz);
      if (oi && !ex.has(k)) push(makeInst(meta, oi, dtKey(oi.start), k, true, true, tz, from, to));
      overrides.delete(k);
    }
  }
  if (!masters.length) {
    for (const [k, ov] of overrides) { const oi = info(ov, tz); if (oi) push(makeInst(meta, oi, dtKey(oi.start), k, true, true, tz, from, to)); }
  }
  return out;
}

/* ================= zapis zmian w VEVENT ================= */
type Fields = { title?: string; allDay?: boolean; start?: number | string; end?: number | string; location?: string; notes?: string; alarm?: number | null };

function dtLine(v: Comp, name: string, allDay: boolean, val: number | string, keepTzid: string | null, tz: string) {
  if (allDay) { setProp(v, name, String(val).replace(/-/g, "").slice(0, 8), ";VALUE=DATE"); return; }
  const ms = Number(val);
  if (keepTzid) {
    const w = wall(ms, mapTz(keepTzid, tz));
    setProp(v, name, `${w.y}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}${pad(w.s)}`, `;TZID=${/[;:,]/.test(keepTzid) ? `"${keepTzid}"` : keepTzid}`);
  } else setProp(v, name, icsUtc(ms));
}
// zapis chwili (klucz jak dtKey) w tym samym formacie, w jakim jest dana właściwość (data / TZID / UTC)
function fmtLike(p: Prop, key: number, tz: string) {
  const v = p.value.trim();
  if (p.params.VALUE === "DATE" || /^\d{8}$/.test(v)) return ymdStr(key).replace(/-/g, "");
  if (/Z$/.test(v) || !p.params.TZID) return /Z$/.test(v) ? icsUtc(key) : (() => { const w = wall(key, tz); return `${w.y}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}${pad(w.s)}`; })();
  const w = wall(key, mapTz(p.params.TZID, tz));
  return `${w.y}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}${pad(w.s)}`;
}
function writeTimes(v: Comp, allDay: boolean, start: number | string, end: number | string, tz: string) {
  const old = parseDT(prop(v, "DTSTART"), tz);
  const keep = !allDay && old && !old.date && old.tzid && validTz(mapTz(old.tzid, "")) ? old.tzid : null;
  setProp(v, "DURATION", null);
  dtLine(v, "DTSTART", allDay, start, keep, tz);
  dtLine(v, "DTEND", allDay, end, keep, tz);
}
function writeAlarm(v: Comp, alarm: number | null) {
  v.comps = v.comps.filter((c) => c.type !== "VALARM");
  if (alarm == null || !isFinite(alarm)) return;
  const m = Math.round(alarm);
  const trig = m > 0 ? `-PT${m}M` : m === 0 ? "PT0S" : `PT${-m}M`;
  v.comps.push({
    type: "VALARM", comps: [],
    props: [
      { name: "ACTION", params: {}, raw: "", value: "DISPLAY" },
      { name: "DESCRIPTION", params: {}, raw: "", value: "Przypomnienie" },
      { name: "TRIGGER", params: {}, raw: "", value: trig },
      { name: "X-WR-ALARMUID", params: {}, raw: "", value: crypto.randomUUID().toUpperCase() },
      { name: "UID", params: {}, raw: "", value: crypto.randomUUID().toUpperCase() },
    ],
  });
}
function touch(v: Comp) {
  const now = icsUtc(Date.now());
  setProp(v, "DTSTAMP", now);
  setProp(v, "LAST-MODIFIED", now);
  setProp(v, "SEQUENCE", String((+(prop(v, "SEQUENCE")?.value || 0) || 0) + 1));
}
function writeText(v: Comp, f: Fields) {
  if (f.title != null) setProp(v, "SUMMARY", esc(f.title.trim() || "Nowe wydarzenie"));
  if (f.location != null) setProp(v, "LOCATION", f.location.trim() ? esc(f.location.trim()) : null);
  if (f.location != null) setProp(v, "X-APPLE-STRUCTURED-LOCATION", null);
  if (f.notes != null) setProp(v, "DESCRIPTION", f.notes.trim() ? esc(f.notes.trim()) : null);
  if (f.alarm !== undefined) writeAlarm(v, f.alarm);
}
function checkFields(f: Fields) {
  if (!f || typeof f !== "object") throw new HttpErr(400, "bad_request", "Brak danych wydarzenia");
  if (f.start != null || f.end != null) {
    if (f.allDay) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(f.end))) throw new HttpErr(400, "bad_request", "Zła data");
      if (dateKey(String(f.end)) <= dateKey(String(f.start))) f.end = ymdStr(dateKey(String(f.start)) + 864e5);
    } else {
      if (!isFinite(Number(f.start)) || !isFinite(Number(f.end))) throw new HttpErr(400, "bad_request", "Zła godzina");
      if (Number(f.end) < Number(f.start)) f.end = f.start;
    }
  }
}

function buildNew(f: Fields, tz: string) {
  const uid = crypto.randomUUID().toUpperCase();
  const v: Comp = { type: "VEVENT", props: [{ name: "UID", params: {}, raw: "", value: uid }], comps: [] };
  const now = icsUtc(Date.now());
  setProp(v, "DTSTAMP", now);
  setProp(v, "CREATED", now);
  setProp(v, "SEQUENCE", "0");
  writeTimes(v, !!f.allDay, f.start!, f.end!, tz);
  setProp(v, "TRANSP", f.allDay ? "TRANSPARENT" : "OPAQUE");
  writeText(v, { ...f, title: f.title ?? "" });
  const cal: Comp = {
    type: "VCALENDAR", comps: [v],
    props: [
      { name: "VERSION", params: {}, raw: "", value: "2.0" },
      { name: "PRODID", params: {}, raw: "", value: "-//Plancker//Plancker 1.0//PL" },
      { name: "CALSCALE", params: {}, raw: "", value: "GREGORIAN" },
    ],
  };
  return { uid, text: serialize(cal) };
}

function findTarget(vcal: Comp, rid: number | null, tz: string) {
  const vevents = vcal.comps.filter((c) => c.type === "VEVENT");
  const master = vevents.find((v) => !prop(v, "RECURRENCE-ID")) || null;
  let ov: Comp | null = null;
  if (rid != null) ov = vevents.find((v) => { const r = parseDT(prop(v, "RECURRENCE-ID"), tz); return r && dtKey(r) === rid; }) || null;
  return { master, ov };
}

function applyUpdate(text: string, rid: number | null, f: Fields, tz: string) {
  const root = parseICS(text);
  const vcal = root.comps.find((c) => c.type === "VCALENDAR");
  if (!vcal) throw new HttpErr(422, "bad_ics", "Nie da się odczytać wydarzenia");
  const { master, ov } = findTarget(vcal, rid, tz);
  const target = ov || master;
  if (!target) throw new HttpErr(404, "gone", "Wydarzenie zniknęło z kalendarza");
  const series = !ov && rid != null && !!prop(target, "RRULE");
  if (f.start != null && f.end != null) {
    if (series) {
      // zmiana jednego wystąpienia przesuwa całą serię o tę samą różnicę
      const i = info(target, tz)!;
      if (!!f.allDay !== i.start.date) throw new HttpErr(400, "bad_request", "W serii nie można zmienić wydarzenia całodniowego na godzinowe");
      const delta = i.start.date ? dateKey(String(f.start)) - rid! : Number(f.start) - rid!;
      if (i.start.date) {
        const ns = dtKey(i.start) + delta, len = dateKey(String(f.end)) - dateKey(String(f.start));
        writeTimes(target, true, ymdStr(ns), ymdStr(ns + len), tz);
      } else {
        const ns = dtKey(i.start) + delta;
        writeTimes(target, false, ns, ns + (Number(f.end) - Number(f.start)), tz);
      }
      // wyjątki (EXDATE) i zmienione wystąpienia (RECURRENCE-ID) przesuwają się razem z serią, jak w Kalendarzu Apple
      if (delta) {
        for (const p of target.props.filter((x) => x.name === "EXDATE")) {
          p.value = p.value.split(",").map((v) => { const t = parseDT(p, tz, v); return t ? fmtLike(p, dtKey(t) + delta, tz) : v; }).join(",");
        }
        for (const v of vcal.comps) {
          const p = v.type === "VEVENT" ? prop(v, "RECURRENCE-ID") : undefined;
          const t = p && parseDT(p, tz);
          if (p && t) p.value = fmtLike(p, dtKey(t) + delta, tz);
        }
      }
    } else writeTimes(target, !!f.allDay, f.start, f.end, tz);
    if (!series && !ov) setProp(target, "TRANSP", f.allDay ? "TRANSPARENT" : "OPAQUE");
  }
  writeText(target, f);
  touch(target);
  return serialize(root);
}

function applyExdate(text: string, rid: number, tz: string) {
  const root = parseICS(text);
  const vcal = root.comps.find((c) => c.type === "VCALENDAR");
  if (!vcal) throw new HttpErr(422, "bad_ics", "Nie da się odczytać wydarzenia");
  const { master, ov } = findTarget(vcal, rid, tz);
  if (ov) vcal.comps = vcal.comps.filter((c) => c !== ov);
  if (!master) return { empty: true, text: "" };
  const s = parseDT(prop(master, "DTSTART"), tz)!;
  let line: Prop;
  if (s.date) line = { name: "EXDATE", params: {}, raw: ";VALUE=DATE", value: ymdStr(rid).replace(/-/g, "") };
  else if (s.tzid && validTz(mapTz(s.tzid, ""))) {
    const w = wall(rid, mapTz(s.tzid, tz));
    line = { name: "EXDATE", params: {}, raw: `;TZID=${s.tzid}`, value: `${w.y}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}${pad(w.s)}` };
  } else line = { name: "EXDATE", params: {}, raw: "", value: icsUtc(rid) };
  master.props.push(line);
  touch(master);
  return { empty: false, text: serialize(root) };
}

/* ================= CalDAV ================= */
type Acc = { user: string; pass: string; home: string };
const b64utf8 = (s: string) => btoa(String.fromCharCode(...enc.encode(s)));

async function dav(acc: Acc, url: string, method: string, body?: string, headers: Record<string, string> = {}) {
  let u = url;
  for (let i = 0; i < 5; i++) {
    const r = await fetch(u, {
      method, redirect: "manual", body,
      headers: {
        Authorization: "Basic " + b64utf8(acc.user + ":" + acc.pass),
        "User-Agent": "Plancker/1.0 (CalDAV)",
        ...(body != null && !headers["Content-Type"] ? { "Content-Type": "application/xml; charset=utf-8" } : {}),
        ...headers,
      },
    });
    const loc = r.headers.get("location");
    if ([301, 302, 307, 308].includes(r.status) && loc) { await r.body?.cancel(); u = new URL(loc, u).href; continue; }
    if (r.status === 401) { await r.body?.cancel(); throw new HttpErr(401, "icloud_auth", "iCloud odrzucił Apple ID lub hasło do aplikacji"); }
    return { status: r.status, text: await r.text(), headers: r.headers, url: u };
  }
  throw new HttpErr(502, "icloud", "iCloud: za dużo przekierowań");
}

// minimalny czytnik XML (Deno nie ma DOMParser) — wystarcza do odpowiedzi multistatus
function xmlText(s: string | undefined) {
  if (!s) return "";
  const cd = s.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  if (cd) return cd[1];
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function tags(xml: string, name: string) {
  const re = new RegExp(`<((?:[\\w.-]+:)?${name})(?=[\\s/>])[^>]*?(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, "g");
  return [...xml.matchAll(re)].map((m) => m[2] ?? "");
}
const tag = (xml: string, name: string) => tags(xml, name)[0];
const hasTag = (xml: string, name: string) => new RegExp(`<(?:[\\w.-]+:)?${name}(?=[\\s/>])`).test(xml);

const X = '<?xml version="1.0" encoding="UTF-8"?>';
async function discover(user: string, pass: string): Promise<Acc> {
  const acc: Acc = { user, pass, home: "" };
  const r1 = await dav(acc, ICLOUD, "PROPFIND", `${X}<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`, { Depth: "0" });
  if (r1.status !== 207) throw new HttpErr(502, "icloud", `iCloud nie odpowiada (HTTP ${r1.status})`);
  const ph = xmlText(tag(tag(r1.text, "current-user-principal") ?? "", "href")).trim();
  if (!ph) throw new HttpErr(502, "icloud", "iCloud nie zwrócił konta kalendarza");
  const principal = new URL(ph, r1.url).href;
  const r2 = await dav(acc, principal, "PROPFIND", `${X}<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`, { Depth: "0" });
  const hh = xmlText(tag(tag(r2.text, "calendar-home-set") ?? "", "href")).trim();
  if (r2.status !== 207 || !hh) throw new HttpErr(502, "icloud", "iCloud nie zwrócił adresu kalendarzy");
  acc.home = new URL(hh, principal).href;
  return acc;
}

type Cal = { id: string; name: string; color: string; writable: boolean; order: number };
async function listCalendars(acc: Acc): Promise<Cal[]> {
  const body = `${X}<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><d:current-user-privilege-set/><ic:calendar-color/><ic:calendar-order/></d:prop></d:propfind>`;
  const r = await dav(acc, acc.home, "PROPFIND", body, { Depth: "1" });
  if (r.status !== 207) throw new HttpErr(502, "icloud", `iCloud: lista kalendarzy niedostępna (HTTP ${r.status})`);
  const out: Cal[] = [];
  for (const resp of tags(r.text, "response")) {
    const rt = tag(resp, "resourcetype") ?? "";
    if (!hasTag(rt, "calendar")) continue;
    const comps = tag(resp, "supported-calendar-component-set") ?? "";
    if (comps && !/name=["']VEVENT["']/i.test(comps)) continue;
    const priv = tag(resp, "current-user-privilege-set");
    const writable = priv == null || hasTag(priv, "write") || hasTag(priv, "write-content") || hasTag(priv, "all");
    let color = xmlText(tag(resp, "calendar-color")).trim();
    if (/^#[0-9a-f]{8}$/i.test(color)) color = color.slice(0, 7);
    if (!/^#[0-9a-f]{6}$/i.test(color)) color = "#4CC2FF";
    out.push({
      id: new URL(xmlText(tag(resp, "href")).trim(), acc.home).href,
      name: xmlText(tag(resp, "displayname")).trim() || "Kalendarz",
      color, writable, order: +xmlText(tag(resp, "calendar-order")) || 0,
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

async function calEvents(acc: Acc, cal: Cal, from: number, to: number, tz: string) {
  const body = `${X}<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icsUtc(from)}" end="${icsUtc(to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
  const r = await dav(acc, cal.id, "REPORT", body, { Depth: "1" });
  if (r.status !== 207) throw new HttpErr(502, "icloud", `iCloud: wydarzenia niedostępne (HTTP ${r.status})`);
  const out: Inst[] = [];
  for (const resp of tags(r.text, "response")) {
    const data = xmlText(tag(resp, "calendar-data"));
    if (!data.includes("BEGIN:VEVENT")) continue;
    const meta = { href: new URL(xmlText(tag(resp, "href")).trim(), cal.id).href, etag: xmlText(tag(resp, "getetag")).trim(), cal: cal.id };
    try { out.push(...expandResource(data, meta, from, to, tz)); } catch (e) { console.error("ics", meta.href, e); }
  }
  return out;
}

const sameHost = (acc: Acc, url: string) => {
  try { const u = new URL(url), h = new URL(acc.home); return u.host === h.host && u.pathname.startsWith(h.pathname); } catch (_) { return false; }
};

/* ================= szyfrowanie hasła ================= */
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function aesKey() {
  const material = env("CAL_KEY") || env("SUPABASE_SERVICE_ROLE_KEY") || env("SUPABASE_DB_URL") || SUPABASE_URL;
  const hash = await crypto.subtle.digest("SHA-256", enc.encode("plancker-ical:" + material));
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function seal(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(text));
  return b64(iv) + "." + b64(new Uint8Array(ct));
}
async function unseal(s: string) {
  const [iv, ct] = s.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(ct));
  return new TextDecoder().decode(pt);
}

/* ================= Supabase (tokenem użytkownika) ================= */
async function rpc(sb: Record<string, string>, name: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST", headers: { ...sb, "Content-Type": "application/json" }, body: JSON.stringify(args),
  });
  const t = await r.text();
  if (!r.ok) {
    if (/cal_account|function .* does not exist|PGRST202/i.test(t)) throw new HttpErr(500, "no_sql", "Baza nie jest jeszcze skonfigurowana (uruchom supabase/setup.sql)");
    throw new HttpErr(500, "db", `Baza: ${t.slice(0, 200)}`);
  }
  return t ? JSON.parse(t) : null;
}
async function loadAcc(sb: Record<string, string>): Promise<Acc> {
  const rows = await rpc(sb, "cal_account_get");
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.apple_id) throw new HttpErr(409, "not_connected", "Kalendarz iCloud nie jest połączony");
  let pass: string;
  try { pass = await unseal(row.secret); } catch (_) { throw new HttpErr(409, "not_connected", "Połącz kalendarz ponownie (zmienił się klucz szyfrowania)"); }
  return { user: row.apple_id, pass, home: row.home_url };
}

async function handle(req: Request) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Tylko POST" }, 405);
  const sb = { apikey: req.headers.get("apikey") ?? "", Authorization: req.headers.get("Authorization") ?? "" };
  const who = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: sb });
  if (!who.ok) return json({ error: "Zaloguj się ponownie", code: "auth" }, 401);

  let body: Record<string, any>; // deno-lint-ignore no-explicit-any
  try { body = await req.json(); } catch (_) { return json({ error: "Zły JSON" }, 400); }
  const tz = typeof body.tz === "string" && validTz(body.tz) ? body.tz : "Europe/Warsaw";

  try {
    switch (body.action) {
      case "status": {
        const rows = await rpc(sb, "cal_account_get");
        const row = Array.isArray(rows) ? rows[0] : rows;
        return json({ connected: !!row?.apple_id, appleId: row?.apple_id ?? null });
      }
      case "connect": {
        const user = String(body.appleId || "").trim(), pass = String(body.password || "").replace(/\s+/g, "");
        if (!user || !pass) throw new HttpErr(400, "bad_request", "Podaj Apple ID i hasło do aplikacji");
        const acc = await discover(user, pass);
        const calendars = await listCalendars(acc);
        await rpc(sb, "cal_account_set", { p_apple_id: user, p_secret: await seal(pass), p_home_url: acc.home });
        return json({ connected: true, appleId: user, calendars });
      }
      case "disconnect": {
        await rpc(sb, "cal_account_delete");
        return json({ connected: false });
      }
      case "events": {
        const acc = await loadAcc(sb);
        const from = Number(body.from), to = Number(body.to);
        if (!isFinite(from) || !isFinite(to) || to <= from || to - from > 200 * 864e5) throw new HttpErr(400, "bad_request", "Zły zakres dat");
        const calendars = await listCalendars(acc);
        const lists = await Promise.all(calendars.map((c) => calEvents(acc, c, from, to, tz).catch((e) => { console.error("cal", c.name, e); return [] as Inst[]; })));
        return json({ calendars, events: lists.flat() });
      }
      case "create": {
        const acc = await loadAcc(sb);
        const f = body.fields as Fields;
        checkFields(f);
        if (f.start == null || f.end == null) throw new HttpErr(400, "bad_request", "Brak daty");
        const cal = String(body.cal || "");
        if (!sameHost(acc, cal)) throw new HttpErr(400, "bad_request", "Nieznany kalendarz");
        const { uid, text } = buildNew(f, tz);
        const href = new URL(uid + ".ics", cal.endsWith("/") ? cal : cal + "/").href;
        const r = await dav(acc, href, "PUT", text, { "Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*" });
        if (r.status >= 300) throw new HttpErr(502, "icloud", `iCloud nie zapisał wydarzenia (HTTP ${r.status})`);
        return json({ ok: true, href, uid, etag: r.headers.get("etag") ?? "" });
      }
      case "update": {
        const acc = await loadAcc(sb);
        const href = String(body.href || "");
        if (!sameHost(acc, href)) throw new HttpErr(400, "bad_request", "Nieznane wydarzenie");
        const f = body.fields as Fields;
        checkFields(f);
        const rid = body.rid == null ? null : Number(body.rid);
        const g = await dav(acc, href, "GET");
        if (g.status === 404) throw new HttpErr(404, "gone", "To wydarzenie zostało usunięte na innym urządzeniu");
        if (g.status >= 300) throw new HttpErr(502, "icloud", `iCloud: HTTP ${g.status}`);
        const text = applyUpdate(g.text, rid, f, tz);
        const etag = g.headers.get("etag");
        const r = await dav(acc, href, "PUT", text, { "Content-Type": "text/calendar; charset=utf-8", ...(etag ? { "If-Match": etag } : {}) });
        if (r.status === 412) throw new HttpErr(409, "conflict", "Wydarzenie zmieniło się w międzyczasie — odśwież i spróbuj ponownie");
        if (r.status >= 300) throw new HttpErr(502, "icloud", `iCloud nie zapisał zmian (HTTP ${r.status})`);
        return json({ ok: true, etag: r.headers.get("etag") ?? "" });
      }
      case "delete": {
        const acc = await loadAcc(sb);
        const href = String(body.href || "");
        if (!sameHost(acc, href)) throw new HttpErr(400, "bad_request", "Nieznane wydarzenie");
        const rid = body.rid == null ? null : Number(body.rid);
        if (rid != null && body.scope === "one") {
          const g = await dav(acc, href, "GET");
          if (g.status === 404) return json({ ok: true });
          const x = applyExdate(g.text, rid, tz);
          if (!x.empty) {
            const etag = g.headers.get("etag");
            const r = await dav(acc, href, "PUT", x.text, { "Content-Type": "text/calendar; charset=utf-8", ...(etag ? { "If-Match": etag } : {}) });
            if (r.status === 412) throw new HttpErr(409, "conflict", "Wydarzenie zmieniło się w międzyczasie — odśwież i spróbuj ponownie");
            if (r.status >= 300) throw new HttpErr(502, "icloud", `iCloud: HTTP ${r.status}`);
            return json({ ok: true });
          }
        }
        const r = await dav(acc, href, "DELETE");
        if (r.status >= 300 && r.status !== 404) throw new HttpErr(502, "icloud", `iCloud nie usunął wydarzenia (HTTP ${r.status})`);
        return json({ ok: true });
      }
      default:
        throw new HttpErr(400, "bad_request", "Nieznana akcja");
    }
  } catch (e) {
    if (e instanceof HttpErr) return json({ error: e.message, code: e.code }, e.status);
    console.error(e);
    return json({ error: "Błąd serwera: " + ((e as Error)?.message || e), code: "server" }, 500);
  }
}

if (DENO) DENO.serve(handle);

export { applyExdate, applyUpdate, buildNew, expandResource, expandRule, parseICS, serialize, tags, xmlText, hasTag, zoned, wall };
