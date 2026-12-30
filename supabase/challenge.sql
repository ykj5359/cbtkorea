-- ============================================================
--  도전! 한줄평 — Supabase SQL Editor 에서 실행 (여러 번 실행해도 안전)
--  · post_challenge(nick, msg, vid): 누구나(anon) 등록. 길이 검사 + 기기당 하루 3건 제한
--  · list_challenges(limit): 누구나 조회 (닉네임/내용/시각만 노출, vid 비노출)
--  · admin_delete_challenge(id): 운영자만 삭제 (is_site_admin 재사용)
-- ============================================================
create table if not exists public.challenge_posts (
  id          bigint generated always as identity primary key,
  nickname    text not null,
  message     text not null,
  vid         text,
  user_id     uuid,
  created_at  timestamptz not null default now()
);
create index if not exists challenge_posts_created_idx on public.challenge_posts (created_at desc);
alter table public.challenge_posts enable row level security;   -- 정책 없음 = 직접 접근 불가, RPC 로만

create or replace function public.post_challenge(p_nick text, p_msg text, p_vid text)
returns table (id bigint, nickname text, message text, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare n text := regexp_replace(coalesce(trim(p_nick), ''), '\s+', ' ', 'g');
        m text := regexp_replace(coalesce(trim(p_msg),  ''), '\s+', ' ', 'g');
        cnt int;
begin
  if length(n) < 1 or length(n) > 20 then raise exception '닉네임은 1~20자로 입력해 주세요.' using errcode = '22023'; end if;
  if length(m) < 2 or length(m) > 80 then raise exception '한줄평은 2~80자로 입력해 주세요.' using errcode = '22023'; end if;
  if p_vid is null or length(p_vid) < 8 then raise exception '잘못된 요청입니다.' using errcode = '22023'; end if;
  select count(*) into cnt from public.challenge_posts c
   where c.vid = p_vid and c.created_at > now() - interval '1 day';
  if cnt >= 3 then raise exception '하루에 3개까지만 남길 수 있어요. 내일 다시 도전해 주세요!' using errcode = '22023'; end if;
  return query
    insert into public.challenge_posts (nickname, message, vid, user_id)
    values (n, m, p_vid, auth.uid())
    returning challenge_posts.id, challenge_posts.nickname, challenge_posts.message, challenge_posts.created_at;
end $$;
grant execute on function public.post_challenge(text, text, text) to anon, authenticated;

create or replace function public.list_challenges(p_limit integer default 50)
returns table (id bigint, nickname text, message text, created_at timestamptz)
language sql security definer stable set search_path = public as $$
  select c.id, c.nickname, c.message, c.created_at
    from public.challenge_posts c
   order by c.created_at desc
   limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;
grant execute on function public.list_challenges(integer) to anon, authenticated;

create or replace function public.admin_delete_challenge(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_site_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from public.challenge_posts where id = p_id;
end $$;
grant execute on function public.admin_delete_challenge(bigint) to authenticated;
