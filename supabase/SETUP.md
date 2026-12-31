# Supabase 계정 동기화 — 설정 현황 (2026-12-29)

| 항목 | 상태 |
|---|---|
| 프로젝트 `cbtkorea` (ref `jivsypxefzfmpyhynhbt`, 서울 리전, Free) | ✅ 생성됨 |
| 테이블/함수/RLS (`schema.sql`) + authenticated 권한 grant | ✅ 적용됨 |
| 이메일 공급자: Confirm email OFF | ✅ |
| URL 설정: Site URL + Redirect(login.html ×3) | ✅ |
| 사이트 코드에 Project URL / publishable key 입력 | ✅ (`cbt-auth.js`, `cbt-auth-v3.js`) |
| 카카오 디벨로퍼: Redirect URI `https://jivsypxefzfmpyhynhbt.supabase.co/auth/v1/callback` | ✅ 등록됨 |
| Supabase Kakao 공급자: REST API 키 + Client Secret 입력, Enable | ⏳ 운영자가 직접 입력 |

> 키 참고: 이 프로젝트는 신형 `sb_publishable_...` 키를 씁니다(구 anon JWT 와 동일 역할, 공개 가능).
> `sb_secret_...` 키는 절대 사이트 코드나 외부에 넣지 마세요.

---

# (참고) 처음부터 다시 설정할 때의 전체 절차

사이트 코드는 이미 Supabase 를 쓸 준비가 되어 있습니다. 아래 순서대로 진행한 뒤
**Project URL** 과 **anon public key** 두 값을 알려주시면 코드에 넣어 배포합니다.
키를 넣기 전까지는 기존처럼 "기기 전용 저장" 모드로 동작합니다.

---

## 1. Supabase 프로젝트 만들기 (약 3분)
1. https://supabase.com 접속 → GitHub 또는 이메일로 가입/로그인
2. **New project**
   - Organization: 기본값
   - Name: `cbtkorea`
   - Database Password: 아무거나 길게 (잊어도 사이트 동작과 무관, 메모만 해두세요)
   - **Region: Northeast Asia (Seoul)**  ← 개인정보처리방침에 "서울 리전"으로 적어 두었습니다
   - Plan: Free
3. 생성이 끝나면 왼쪽 메뉴 **Project Settings(톱니) → API** 에서
   - `Project URL`  (예: https://abcdefghijk.supabase.co)
   - `anon` `public` 키 (eyJ... 로 시작하는 긴 문자열)
   두 값을 복사해 두세요. (anon 키는 브라우저에 공개되는 키라 노출돼도 괜찮습니다. **service_role 키는 절대 주지 마세요.**)

## 2. 테이블 만들기 (1분)
1. 왼쪽 메뉴 **SQL Editor → New query**
2. 이 폴더의 `schema.sql` 파일 내용을 전부 붙여넣고 **Run**
3. "Success. No rows returned" 가 나오면 완료

## 3. 인증 설정 (2분)
**Authentication → Providers → Email**
- `Enable Email provider` 켜기
- **`Confirm email` 끄기** ← 중요. 닉네임 계정은 내부용 가짜 이메일(…@member.cbtkorea.kr)을 쓰므로 메일 확인이 불가능합니다.
- `Minimum password length` 6

**Authentication → URL Configuration**
- Site URL: `https://cbtkorea.kr`
- Redirect URLs 에 추가:
  - `https://cbtkorea.kr/login.html`
  - `https://www.cbtkorea.kr/login.html`
  - `http://localhost:8123/login.html` (로컬 테스트용)

## 4. 카카오 로그인 연결 (5분, 선택이지만 권장)
### 4-1. Kakao Developers (https://developers.kakao.com)
1. 내 애플리케이션 → 기존 앱(JS 키 6e17535…) 선택 → **앱 키** 에서 `REST API 키` 복사
2. **카카오 로그인 → 활성화 ON**
3. **카카오 로그인 → Redirect URI** 에 추가:
   `https://<프로젝트ref>.supabase.co/auth/v1/callback`
   (Supabase 의 Authentication → Providers → Kakao 화면 하단에 정확한 Callback URL 이 표시됩니다)
4. **카카오 로그인 → 보안 → Client Secret** 생성, 활성화 ON, 값 복사
5. **동의항목**: 닉네임(필수), 프로필 사진(선택), **카카오계정(이메일)** 을 최소 "선택 동의"로 켜기
   - Supabase 는 이메일을 받지 못하면 로그인을 거부합니다. 이메일 항목을 아예 끄면 안 됩니다.
   - 이메일을 "필수 동의"로 하려면 비즈 앱 전환이 필요합니다. 선택 동의로도 동작합니다.

### 4-2. Supabase
**Authentication → Providers → Kakao**
- Enable 켜기
- Client ID: 카카오 `REST API 키`
- Client Secret: 4-1-4 에서 만든 값
- Save

## 5. 저에게 알려주실 것
```
Project URL : https://xxxxxxxxxxxx.supabase.co
anon key    : eyJhbGciOi...
카카오 연결 : 했음 / 안 했음
```
받는 즉시 `cbt-auth.js` / `cbt-auth-v3.js` 상단 설정값에 넣고 로컬 테스트 후 배포합니다.

## 6. 배포 후 운영자님이 하실 일
1. cbtkorea.kr 에서 **회원가입** 으로 닉네임 `ykj5359` 계정을 먼저 만드세요.
   운영자 통계 페이지(admin-stats.html)는 이제 서버 인증을 거친 `ykj5359` 계정만 볼 수 있습니다.
   (예전처럼 게스트 닉네임 입력만으로는 열리지 않습니다.)
2. 폰과 PC 에서 같은 계정으로 로그인해 북마크가 양쪽에 보이는지 확인

## 참고: 무료 플랜 한도
- DB 500MB, 월 활성 사용자 5만 명, 월 전송량 5GB → 현재 규모(하루 150명)에서는 충분합니다.
- 7일간 API 요청이 전혀 없으면 프로젝트가 일시 정지됩니다. 매일 방문자가 있으면 해당 없음.
- 사용량은 대시보드 **Reports** 에서 볼 수 있습니다.

## 추가 SQL (2026-12-30 적용 완료)
| 파일 | 내용 | 상태 |
|---|---|---|
| `supabase/visitors.sql` | 자체 방문자 집계: `record_visit`(anon), `admin_daily_visitors`(운영자), `is_site_admin` | 적용됨 |
| `supabase/challenge.sql` | 도전! 한줄평: `post_challenge`(anon, 기기당 하루 3건), `list_challenges`(anon), `admin_delete_challenge`(운영자) | 적용됨 |

운영자 판정(`is_site_admin`)은 카카오 계정 uid `be3e4409-…` 또는 프로필 닉네임 `ykj5359` 입니다. 운영자를 바꾸려면 두 SQL의 해당 값을 수정해 다시 실행하세요.

| searches.sql (2026-12-31 적용 완료) | `site_searches` + `record_search`(anon) / `admin_top_searches`(운영자) — 메인 검색어·클릭한 시험종목 인기 집계, 관리자 통계 페이지 '인기 검색어' 섹션 |
