-- ============================================================
--  검색어·시험종목 인기 집계 — Supabase SQL Editor 에서 실행 (여러 번 실행해도 안전)
--  · record_search(kind, q, vid): 누구나 호출(anon). kind = 'search'(검색어) | 'subject'(클릭한 시험종목)
--      같은 방문자가 같은 날 같은 키워드를 여러 번 보내도 1건만 저장(타이핑 중 중복 방지)
--  · admin_top_searches(kind, days, limit): 운영자 계정만. 키워드별 건수·고유 방문자 수 내림차순
-- ============================================================
create table if not exists public.site_searches (
  day     date not null,
  kind    text not null check (kind in ('search','subject')),
  keyword text not null,
  vid     text not null,
  hits    integer,                       -- 검색 결과 개수(검색어일 때)
  primary key (day, kind, keyword, vid)
);
create index if not exists site_searches_day_idx on public.site_searches (day);
alter table public.site_searches enable row level security;   -- 정책 없음 = 직접 조회/수정 불가

create or replace function public.record_search(p_kind text, p_q text, p_vid text, p_hits integer default null)
returns void language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Seoul')::date;
        q text := left(regexp_replace(trim(coalesce(p_q,'')), '\s+', ' ', 'g'), 40);
begin
  if p_kind not in ('search','subject') then return; end if;
  if p_vid is null or length(p_vid) < 8 or length(p_vid) > 64 then return; end if;
  if length(q) < 1 then return; end if;
  if p_kind = 'search' then q := lower(q); end if;
  insert into public.site_searches (day, kind, keyword, vid, hits) values (d, p_kind, q, p_vid, p_hits)
    on conflict do nothing;
end $$;
grant execute on function public.record_search(text, text, text, integer) to anon, authenticated;

create or replace function public.admin_top_searches(p_kind text default 'search', p_days integer default 7, p_limit integer default 30)
returns table (keyword text, cnt integer, visitors integer, last_day date)
language plpgsql security definer stable set search_path = public as $$
declare today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if not public.is_site_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select s.keyword, count(*)::int, count(distinct s.vid)::int, max(s.day)
    from public.site_searches s
    where s.kind = p_kind and s.day > today - greatest(1, least(coalesce(p_days,7), 365))
    group by s.keyword
    order by 2 desc, 3 desc, 4 desc
    limit greatest(1, least(coalesce(p_limit,30), 200));
end $$;
grant execute on function public.admin_top_searches(text, integer, integer) to authenticated;
