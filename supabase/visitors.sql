-- ============================================================
--  자체 방문자 집계 (GA4 키 없이 실시간) — Supabase SQL Editor 에서 실행 (여러 번 실행해도 안전)
--  · record_visit(vid): 누구나 호출(anon). 하루(KST) 단위 고유 방문자 + 페이지뷰 누적
--  · admin_daily_visitors(days): 운영자 계정(auth.uid)만 조회 가능
-- ============================================================
create table if not exists public.site_visits (
  day  date not null,
  vid  text not null,
  primary key (day, vid)
);
create table if not exists public.site_pageviews (
  day   date primary key,
  views integer not null default 0
);
alter table public.site_visits    enable row level security;   -- 정책 없음 = 직접 조회/수정 불가
alter table public.site_pageviews enable row level security;

create or replace function public.record_visit(p_vid text)
returns void language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Seoul')::date;
begin
  if p_vid is null or length(p_vid) < 8 or length(p_vid) > 64 then return; end if;
  insert into public.site_visits (day, vid) values (d, p_vid) on conflict do nothing;
  insert into public.site_pageviews (day, views) values (d, 1)
    on conflict (day) do update set views = public.site_pageviews.views + 1;
end $$;
grant execute on function public.record_visit(text) to anon, authenticated;

create or replace function public.is_site_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select auth.uid() is not null and (
    auth.uid() = 'be3e4409-6984-43d6-a00b-b283fbacd4b1'::uuid
    or exists (select 1 from public.profiles p where p.id = auth.uid() and lower(p.nickname) = 'ykj5359')
  );
$$;

create or replace function public.admin_daily_visitors(p_days integer default 14)
returns table (day date, users integer, views integer)
language plpgsql security definer stable set search_path = public as $$
declare today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_site_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select g.d::date,
           coalesce((select count(*)::int from public.site_visits v where v.day = g.d), 0),
           coalesce((select pv.views from public.site_pageviews pv where pv.day = g.d), 0)
    from generate_series(today - (greatest(1, least(p_days, 90)) - 1), today, interval '1 day') as g(d)
    order by 1;
end $$;
grant execute on function public.admin_daily_visitors(integer) to authenticated;

-- 90일 넘은 원본 행 정리가 필요하면 Supabase SQL Editor 에서 수동으로:
--   remove rows from public.site_visits where day < (now() at time zone 'Asia/Seoul')::date - 90
