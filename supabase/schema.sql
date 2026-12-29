-- ============================================================
--  CBT 기출문제 (cbtkorea.kr) — Supabase 스키마
--  Supabase 대시보드 > SQL Editor 에 전체 붙여넣고 Run 하세요. (여러 번 실행해도 안전)
-- ============================================================

-- 1) 프로필 (닉네임 고유)
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  nickname    text not null,
  avatar_url  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists profiles_nickname_lower_idx on public.profiles (lower(nickname));

-- 2) 학습 기록 (풀이기록 / 오답노트 / 북마크)
create table if not exists public.user_records (
  user_id     uuid not null references auth.users(id) on delete cascade,
  kind        text not null check (kind in ('history','wrong','bookmark')),
  key         text not null,
  payload     jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, kind, key)
);
create index if not exists user_records_user_kind_idx on public.user_records (user_id, kind);

-- 3) RLS: 본인 데이터만
alter table public.profiles     enable row level security;
alter table public.user_records enable row level security;

drop policy if exists "profiles self select" on public.profiles;
drop policy if exists "profiles self insert" on public.profiles;
drop policy if exists "profiles self update" on public.profiles;
create policy "profiles self select" on public.profiles for select using (auth.uid() = id);
create policy "profiles self insert" on public.profiles for insert with check (auth.uid() = id);
create policy "profiles self update" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "records self all" on public.user_records;
create policy "records self all" on public.user_records
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 4) 가입 시 프로필 자동 생성 (닉네임 중복이면 접미사)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  nick text;
begin
  nick := coalesce(
    nullif(trim(new.raw_user_meta_data->>'nickname'), ''),
    nullif(trim(new.raw_user_meta_data->>'name'), ''),
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'preferred_username'), ''),
    '회원'
  );
  nick := left(nick, 16);
  if exists (select 1 from public.profiles where lower(nickname) = lower(nick)) then
    nick := left(nick, 11) || '_' || left(replace(new.id::text, '-', ''), 4);
  end if;
  insert into public.profiles (id, nickname, avatar_url)
  values (new.id, nick, coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 5) 닉네임 사용 가능 여부 (비로그인 호출 가능, 존재 여부만 반환)
create or replace function public.nickname_available(p_nickname text)
returns boolean language sql security definer stable set search_path = public as $$
  select not exists (select 1 from public.profiles where lower(nickname) = lower(trim(p_nickname)));
$$;
grant execute on function public.nickname_available(text) to anon, authenticated;

-- 6) 회원 탈퇴 (본인 계정 삭제 → cascade 로 기록 삭제)
create or replace function public.delete_own_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_own_account() from public;
grant execute on function public.delete_own_account() to authenticated;

-- 7) updated_at 자동 갱신
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists user_records_touch on public.user_records;
create trigger user_records_touch before update on public.user_records for each row execute function public.touch_updated_at();
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();
