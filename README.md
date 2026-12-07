# Grochu Plan

Zadania (To do) i kalendarz iPhone'a w jednej aplikacji. Ciemny motyw, błękitne akcenty, dużo animacji.
Czysty HTML/CSS/JS bez budowania, PWA (można dodać do ekranu głównego iPhone'a).

- **To do** — zadania z terminem, godziną, priorytetem i notatką; filtry Dziś / Wszystkie / Plan / Zrobione;
  szybkie dodawanie z polem tekstowym („siłownia jutro 18:00”, „raport w piątek”), animowane odhaczanie z cofaniem.
  Zadania synchronizują się między urządzeniami przez Supabase (tabela `life_data`, sekcja `todo`).
- **Kalendarz** — miesiąc + lista dnia. Dwukierunkowa synchronizacja z **Kalendarzem iCloud** (tym wbudowanym w iPhone'a):
  wydarzenie dodane w aplikacji pojawia się na iPhonie, a dodane na iPhonie — w aplikacji (odświeżanie co minutę
  i po powrocie do aplikacji). Zadanie z terminem może też trafić do kalendarza iPhone'a jako wydarzenie.

## Jak działa połączenie z iPhone'em

Przeglądarka nie może rozmawiać z iCloud bezpośrednio, więc pośredniczy funkcja Supabase `ical`
(`supabase/functions/ical/index.ts`) — klient CalDAV. W aplikacji podajesz Apple ID i **hasło do aplikacji**
(account.apple.com → Logowanie i bezpieczeństwo → Hasła do aplikacji). Funkcja szyfruje je (AES-GCM) i trzyma
w tabeli `cal_accounts`, do której nie ma dostępu z przeglądarki. Wydarzenia nie są kopiowane do Supabase —
funkcja czyta i zapisuje je prosto w iCloud. Obsługuje wydarzenia cykliczne (RRULE, wyjątki, zmienione wystąpienia),
całodniowe, wielodniowe, strefy czasowe i przypomnienia.

## Konfiguracja Supabase (jednorazowo, ten sam projekt co Habbitcker)

1. **SQL Editor** → wklej `supabase/setup.sql` → Run.
2. **Edge Functions** → Deploy a new function → Via Editor → nazwa `ical` → wklej `supabase/functions/ical/index.ts` → Deploy.
   Albo z terminala: `supabase functions deploy ical --project-ref xumjkmfctdutouvfgzsh`.
   Sekrety nie są potrzebne (opcjonalnie `CAL_KEY` — własny klucz szyfrowania haseł).

## Uruchomienie lokalnie

```bash
node .claude/serve.js 5185
```

`http://localhost:5185/?local` — podgląd bez logowania z przykładowymi danymi i atrapą kalendarza (`js/mock.js`),
`?local&nocal` — stan „kalendarz niepołączony”.

## Pliki

- `index.html`, `css/app.css` — wygląd, animacje, własny pasek przewijania
- `js/app.js` — aplikacja (To do, kalendarz, arkusze)
- `js/cloud.js` — konto, synchronizacja zadań, wywołania funkcji `ical`
- `supabase/setup.sql`, `supabase/functions/ical/index.ts` — baza i most do iCloud
- `manifest.webmanifest`, `sw.js`, `icons/` — PWA
