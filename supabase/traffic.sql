-- ============================================================
--  관리자 고정 · 예약 닉네임 · IP별 트래픽 집계/자동 차단 — Supabase SQL Editor 에서 실행 (여러 번 실행해도 안전)
--  · is_site_admin(): 운영자 카카오 계정(uid) 만 관리자. 닉네임으로는 절대 인정하지 않음
--  · nickname_reserved(): ykj5359*, admin, 운영자, 관리자 등은 가입 불가 (nickname_available + 가입 트리거 양쪽에서 검사)
--  · record_exam_view(subject, vid): 시험 페이지 열람을 IP 기준으로 기록. 하루 100종목 이상 열람 IP 는 7일 자동 차단 → true 반환
--  · admin_ip_traffic(days, limit): 운영자 전용. IP별 종목 수·페이지뷰·계정·차단 상태
--  · admin_block_ip(ip, block): 운영자 수동 차단(무기한)/해제
-- ============================================================

create or replace function public.is_site_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select coalesce(auth.uid() = 'be3e4409-6984-43d6-a00b-b283fbacd4b1'::uuid, false);   -- 비로그인(null)은 반드시 false
$$;

create or replace function public.nickname_reserved(p text)
returns boolean language sql immutable as $$
  select lower(trim(coalesce(p,''))) ~ '^(ykj5359|admin|administrator|운영자|관리자|cbtkorea|cbt기출문제)';
$$;

create or replace function public.nickname_available(p_nickname text)
returns boolean language sql security definer stable set search_path = public as $$
  select not public.nickname_reserved(p_nickname)
     and not exists (select 1 from public.profiles where lower(nickname) = lower(trim(p_nickname)));
$$;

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
  if public.nickname_reserved(nick) then nick := '회원'; end if;   -- 예약 닉네임은 '회원_xxxx' 로 강등
  if exists (select 1 from public.profiles where lower(nickname) = lower(nick)) or nick = '회원' then
    nick := left(nick, 11) || '_' || left(replace(new.id::text, '-', ''), 4);
  end if;
  insert into public.profiles (id, nickname, avatar_url)
  values (new.id, nick, coalesce(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'))
  on conflict (id) do nothing;
  return new;
end $$;

-- ───────── IP 트래픽 ─────────
create table if not exists public.ip_subject_hits (
  day      date not null,
  ip       inet not null,
  subject  text not null,
  hits     integer not null default 1,
  vid      text,
  user_id  uuid,
  last_at  timestamptz not null default now(),
  primary key (day, ip, subject)
);
create index if not exists ip_subject_hits_day_idx on public.ip_subject_hits (day);
alter table public.ip_subject_hits enable row level security;

create table if not exists public.blocked_ips (
  ip          inet primary key,
  reason      text,
  subjects    integer,
  blocked_at  timestamptz not null default now(),
  expires_at  timestamptz                      -- null = 운영자가 해제할 때까지
);
alter table public.blocked_ips enable row level security;

create or replace function public.client_ip()
returns inet language plpgsql stable as $$
declare h json := coalesce(current_setting('request.headers', true), '{}')::json;
        s text := coalesce(h->>'cf-connecting-ip', split_part(coalesce(h->>'x-forwarded-for',''), ',', 1));
begin
  return trim(s)::inet;
exception when others then return null;
end $$;

create or replace function public.record_exam_view(p_subject text, p_vid text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare d    date := (now() at time zone 'Asia/Seoul')::date;
        v_ip inet := public.client_ip();
        s    text := left(trim(coalesce(p_subject,'')), 60);
        ua   text := coalesce(current_setting('request.headers', true)::json->>'user-agent', '');
        n    integer;
begin
  if v_ip is null or s = '' then return false; end if;
  if ua ~* 'bot|crawl|spider|slurp|bingpreview|facebookexternalhit|lighthouse|headless' then return false; end if;  -- 검색엔진은 집계·차단 제외
  if public.is_site_admin() then return false; end if;
  if exists (select 1 from public.blocked_ips b where b.ip = v_ip and (b.expires_at is null or b.expires_at > now())) then return true; end if;

  insert into public.ip_subject_hits (day, ip, subject, vid, user_id) values (d, v_ip, s, p_vid, auth.uid())
    on conflict (day, ip, subject) do update
      set hits = public.ip_subject_hits.hits + 1, last_at = now(),
          vid = coalesce(excluded.vid, public.ip_subject_hits.vid),
          user_id = coalesce(excluded.user_id, public.ip_subject_hits.user_id);

  select count(*) into n from public.ip_subject_hits h where h.day = d and h.ip = v_ip;
  if n >= 100 then
    insert into public.blocked_ips (ip, reason, subjects, expires_at)
      values (v_ip, '자동 차단: 하루 ' || n || '개 시험종목 열람', n, now() + interval '7 days')
      on conflict (ip) do update set reason = excluded.reason, subjects = excluded.subjects, blocked_at = now(), expires_at = excluded.expires_at
      where public.blocked_ips.expires_at is not null;    -- 운영자 수동(무기한) 차단은 덮어쓰지 않음
    return true;
  end if;
  return false;
end $$;
grant execute on function public.record_exam_view(text, text) to anon, authenticated;

create or replace function public.admin_ip_traffic(p_days integer default 7, p_limit integer default 50)
returns table (ip text, nicknames text, subjects integer, peak_day_subjects integer, hits integer, days integer,
               last_at timestamptz, blocked boolean, block_reason text, block_expires timestamptz)
language plpgsql security definer stable set search_path = public as $$
declare since date := (now() at time zone 'Asia/Seoul')::date - (greatest(1, least(coalesce(p_days,7), 90)) - 1);
begin
  if not public.is_site_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select host(h.ip),
           string_agg(distinct p.nickname, ', '),
           count(distinct h.subject)::int,
           (select max(c)::int from (select count(*) c from public.ip_subject_hits x where x.ip = h.ip and x.day >= since group by x.day) t),
           sum(h.hits)::int,
           count(distinct h.day)::int,
           max(h.last_at),
           (b.ip is not null and (b.expires_at is null or b.expires_at > now())),
           b.reason, b.expires_at
    from public.ip_subject_hits h
    left join public.profiles p on p.id = h.user_id
    left join public.blocked_ips b on b.ip = h.ip
    where h.day >= since
    group by h.ip, b.ip, b.reason, b.expires_at
    order by 3 desc, 5 desc
    limit least(coalesce(p_limit,50), 200);
end $$;
grant execute on function public.admin_ip_traffic(integer, integer) to authenticated;

create or replace function public.admin_block_ip(p_ip text, p_block boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_site_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_block then
    insert into public.blocked_ips (ip, reason, expires_at) values (p_ip::inet, coalesce(p_reason, '운영자 수동 차단'), null)
      on conflict (ip) do update set reason = excluded.reason, expires_at = null, blocked_at = now();
  else
    delete from public.blocked_ips where ip = p_ip::inet;
  end if;
end $$;
grant execute on function public.admin_block_ip(text, boolean, text) to authenticated;
