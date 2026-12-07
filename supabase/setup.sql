-- Grochu Plan — jednorazowa konfiguracja bazy (Supabase → SQL Editor → New query → wklej → Run).
-- Ten sam projekt co Habbitcker / Foodcker / Traincker / Grochu life, więc konto (e-mail + hasło) jest wspólne.
-- Zadania (To do) trzymamy we wspólnej tabeli life_data (sekcja 'todo') — tworzy ją setup.sql z Grochu life;
-- poniżej jest na wszelki wypadek ta sama definicja (if not exists).

create table if not exists public.life_data (
  user_id uuid not null references auth.users (id) on delete cascade,
  section text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, section)
);
alter table public.life_data enable row level security;
drop policy if exists "life_data: własne wiersze" on public.life_data;
create policy "life_data: własne wiersze" on public.life_data
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
alter table public.life_data replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.life_data;
exception when duplicate_object then null; end $$;

-- Połączenie z Kalendarzem iCloud: Apple ID, zaszyfrowane hasło do aplikacji i adres kalendarzy.
-- Brak polityk RLS = nikt nie czyta tabeli bezpośrednio; dostęp tylko przez funkcje poniżej (zawsze własny wiersz).
create table if not exists public.cal_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  apple_id text not null,
  secret text not null,
  home_url text not null,
  updated_at timestamptz not null default now()
);
alter table public.cal_accounts enable row level security;

create or replace function public.cal_account_get()
returns table (apple_id text, secret text, home_url text)
language sql stable security definer set search_path = public
as $$ select apple_id, secret, home_url from public.cal_accounts where user_id = auth.uid() $$;

create or replace function public.cal_account_set(p_apple_id text, p_secret text, p_home_url text)
returns void
language sql security definer set search_path = public
as $$
  insert into public.cal_accounts (user_id, apple_id, secret, home_url)
  values (auth.uid(), p_apple_id, p_secret, p_home_url)
  on conflict (user_id) do update
    set apple_id = excluded.apple_id, secret = excluded.secret, home_url = excluded.home_url, updated_at = now();
$$;

create or replace function public.cal_account_delete()
returns void
language sql security definer set search_path = public
as $$ delete from public.cal_accounts where user_id = auth.uid() $$;

revoke all on function public.cal_account_get() from public, anon;
revoke all on function public.cal_account_set(text, text, text) from public, anon;
revoke all on function public.cal_account_delete() from public, anon;
grant execute on function public.cal_account_get() to authenticated;
grant execute on function public.cal_account_set(text, text, text) to authenticated;
grant execute on function public.cal_account_delete() to authenticated;
