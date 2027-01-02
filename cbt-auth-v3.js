/**
 * CBT 기출문제 — 공통 인증 / 학습 데이터 모듈 (v4, Supabase 동기화)
 *
 *  - 로그인: Supabase Auth (카카오 OAuth / 닉네임+비밀번호), 게스트(기기 전용)
 *  - 학습 기록(풀이기록·오답노트·북마크): localStorage 우선 저장 + Supabase 동기화
 *  - 공개 API: window.CBT_AUTH.*  (기존 API 호환, signup/pwLogin 은 Promise 반환)
 *
 *  메인 페이지 → <script src="cbt-auth-v3.js">   시험 페이지 → <script src="../../cbt-auth.js">
 *  (두 파일은 동일한 내용입니다)
 */
(function () {
    'use strict';

    if (location.protocol === 'http:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        location.replace('https://' + location.hostname + location.pathname + location.search + location.hash);
        return;
    }

    /* ═══════════════════ 설정 ═══════════════════ */
    var SUPABASE_URL      = 'https://jivsypxefzfmpyhynhbt.supabase.co';   // Supabase > Settings > API > Project URL
    var SUPABASE_ANON_KEY = 'sb_publishable_3hTqFAWylwFItwFjil-dMA_ja-ktYmK';                                        // Supabase > Settings > API > anon public key
    var SUPABASE_SDK_URL  = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/dist/umd/supabase.min.js';
    var MEMBER_EMAIL_DOMAIN = 'member.cbtkorea.kr';   // 닉네임 계정용 내부 이메일 도메인 (실제 메일 발송 없음)
    var ADMIN_USER_IDS    = ['be3e4409-6984-43d6-a00b-b283fbacd4b1']; // 운영자 카카오 계정(Supabase uid)
    var KAKAO_APP_KEY     = '6e17535219b4a0f4db5654e88297e303';   // Supabase 미설정 시 폴백용 Kakao JS 키

    var LS_SESSION   = 'cbt_session';
    var LS_HISTORY   = 'cbt_quiz_history';
    var LS_WRONG     = 'cbt_wrong_answers';
    var LS_BOOKMARKS = 'cbt_bookmarks';
    var LS_REDIRECT  = 'cbt_redirect';
    var LS_ACCOUNTS  = 'cbt_accounts';      // 레거시(Supabase 미설정 시) 로컬 계정
    var LS_DIRTY     = 'cbt_sync_dirty';    // 아직 서버에 올리지 못한 변경
    var LS_META      = 'cbt_sync_meta';     // 동기화 메타(마지막 동기화, 마이그레이션 여부)
    var LS_PREV      = 'cbt_prev_local_user'; // Supabase 로그인 직전 로컬 세션(기록 이관용)

    var KIND_KEY = { history: LS_HISTORY, wrong: LS_WRONG, bookmark: LS_BOOKMARKS };
    var LIMIT    = { history: 500, wrong: 2000, bookmark: 500 };

    /* ═══════════════════ 헬퍼 ═══════════════════ */
    function _read(key)    { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
    function _readArr(key) { var v = _read(key); return Array.isArray(v) ? v : []; }
    function _write(key, val) {
        try { localStorage.setItem(key, JSON.stringify(val)); }
        catch (e) { console.warn('[CBT_AUTH] localStorage write failed:', e); }
    }
    function _base() {
        var p = (location.pathname || '').replace(/\\/g, '/').toLowerCase();
        return p.indexOf('/cbt/') !== -1 ? '../../' : '';
    }
    function _esc(s) {
        return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function _hash(str) {   // 레거시 로컬 계정 비밀번호 해시
        var h = 5381; str = 'cbt!' + str + '!korea';
        for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
        return 'h' + (h >>> 0).toString(36);
    }
    function _sha256hex(str) {
        if (window.crypto && crypto.subtle && window.TextEncoder) {
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (buf) {
                var a = new Uint8Array(buf), s = '';
                for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
                return s;
            });
        }
        return Promise.resolve(_hash(str) + _hash(str.split('').reverse().join('')));
    }
    function _memberEmail(nickname) {   // 닉네임 → 내부 로그인 이메일 (ASCII, 64자 이하)
        return _sha256hex(String(nickname || '').trim().toLowerCase()).then(function (hex) {
            return 'm' + hex.slice(0, 40) + '@' + MEMBER_EMAIL_DOMAIN;
        });
    }
    function _emit(name, detail) {
        try { window.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch (e) {}
    }
    function _hasSupabase() {
        return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL) && SUPABASE_URL.indexOf('YOUR-PROJECT') === -1 && SUPABASE_ANON_KEY.length > 20;
    }
    function _isSbUser(u) { return !!(u && u.provider === 'supabase'); }
    function _dest() { var d = localStorage.getItem(LS_REDIRECT) || 'index.html'; localStorage.removeItem(LS_REDIRECT); return d; }

    /* ═══════════════════ Supabase 클라이언트 ═══════════════════ */
    var sb = null, sbPromise = null, syncState = { status: 'off', lastSync: null, error: null };

    function _loadSdk() {
        if (window.supabase && window.supabase.createClient) return Promise.resolve();
        return new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = SUPABASE_SDK_URL; s.async = true;
            s.onload = function () { resolve(); };
            s.onerror = function () { reject(new Error('Supabase SDK 로드 실패')); };
            document.head.appendChild(s);
        });
    }
    function _client() {
        if (!_hasSupabase()) return Promise.resolve(null);
        if (sbPromise) return sbPromise;
        syncState.status = 'loading';
        sbPromise = _loadSdk().then(function () {
            sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
                auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'cbt_sb_auth' }
            });
            sb.auth.onAuthStateChange(function (event, session) { _onAuth(event, session); });
            return sb;
        }).catch(function (e) {
            console.warn('[CBT_AUTH]', e); syncState.status = 'error'; syncState.error = String(e && e.message || e);
            sb = null; return null;
        });
        return sbPromise;
    }

    var _authHandled = false;
    function _onAuth(event, session) {
        var cached = _read(LS_SESSION);
        if (session && session.user) {
            var u = _mapUser(session.user);
            var prev = cached && !_isSbUser(cached) ? cached : null;
            if (prev) _write(LS_PREV, prev);
            if (!cached || cached.id !== u.id || cached.nickname !== u.nickname || cached.profileImage !== u.profileImage) {
                _write(LS_SESSION, Object.assign({}, u, { loginAt: (cached && cached.id === u.id && cached.loginAt) || new Date().toISOString() }));
            }
            _updateNav(); _emit('cbt-auth', { user: _read(LS_SESSION) });
            if (!_authHandled || event === 'SIGNED_IN') {
                _authHandled = true;
                _ensureProfile(session.user).then(function () { return _migrateLocal(u.id); })
                    .then(function () { return _pull(u.id); })
                    .then(function () { return _flush(); })
                    .catch(function (e) { console.warn('[CBT_AUTH sync]', e); });
            }
        } else if (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && cached && _isSbUser(cached))) {
            if (cached && _isSbUser(cached)) { localStorage.removeItem(LS_SESSION); _updateNav(); _emit('cbt-auth', { user: null }); }
            syncState.status = 'off';
        }
    }
    function _mapUser(su) {
        var m = su.user_metadata || {}, app = su.app_metadata || {};
        var nick = m.nickname || m.name || m.full_name || m.preferred_username || m.user_name ||
                   (su.email && su.email.indexOf('@' + MEMBER_EMAIL_DOMAIN) === -1 ? su.email.split('@')[0] : '') || '회원';
        return {
            id: su.id,
            nickname: String(nick).slice(0, 16),
            profileImage: m.avatar_url || m.picture || m.profile_image || '',
            email: m.contact_email || (su.email && su.email.indexOf('@' + MEMBER_EMAIL_DOMAIN) === -1 ? su.email : ''),
            provider: 'supabase',
            authProvider: app.provider || 'email'
        };
    }
    function _ensureProfile(su) {
        if (!sb) return Promise.resolve();
        var u = _mapUser(su);
        return sb.from('profiles').select('id,nickname,avatar_url').eq('id', su.id).maybeSingle().then(function (r) {
            if (r.error) throw r.error;
            if (r.data) {
                if (r.data.nickname && r.data.nickname !== u.nickname) {   // 서버 프로필 닉네임이 기준
                    var cached = _read(LS_SESSION) || {};
                    _write(LS_SESSION, Object.assign({}, cached, { nickname: r.data.nickname, profileImage: r.data.avatar_url || cached.profileImage || '' }));
                    _updateNav();
                }
                return;
            }
            return sb.from('profiles').upsert({ id: su.id, nickname: u.nickname, avatar_url: u.profileImage || null }).then(function (r2) {
                if (r2.error && r2.error.code === '23505') {   // 닉네임 중복 → 접미사
                    var alt = u.nickname.slice(0, 11) + '_' + su.id.slice(0, 4);
                    return sb.from('profiles').upsert({ id: su.id, nickname: alt, avatar_url: u.profileImage || null }).then(function () {
                        var cached = _read(LS_SESSION) || {};
                        _write(LS_SESSION, Object.assign({}, cached, { nickname: alt })); _updateNav();
                    });
                }
            });
        }).catch(function (e) { console.warn('[CBT_AUTH profile]', e); });
    }

    /* ═══════════════════ 동기화 ═══════════════════ */
    function _recKey(kind, rec) {
        if (kind === 'history') return (rec.savedAt || rec.solvedAt || '') + '|' + (rec.examId || '');
        return rec.key;
    }
    function _dirty() { return _read(LS_DIRTY) || { history: {}, wrong: {}, bookmark: {} }; }
    function _markDirty(kind, key, payload) {   // payload === null → 삭제
        var u = _read(LS_SESSION);
        if (!_isSbUser(u)) return;
        var d = _dirty(); d[kind] = d[kind] || {}; d[kind][key] = payload === null ? null : payload;
        _write(LS_DIRTY, d);
        _scheduleFlush();
    }
    function _markDirtyAll(kind, rows) {
        var u = _read(LS_SESSION);
        if (!_isSbUser(u)) return;
        var d = _dirty(); d[kind] = d[kind] || {};
        rows.forEach(function (r) { d[kind][_recKey(kind, r)] = r; });
        _write(LS_DIRTY, d); _scheduleFlush();
    }
    function _markClear(kind) {
        var u = _read(LS_SESSION);
        if (!_isSbUser(u)) return;
        var d = _dirty(); d[kind] = { '*': null }; _write(LS_DIRTY, d); _scheduleFlush();
    }
    var _flushTimer = null;
    function _scheduleFlush() { clearTimeout(_flushTimer); _flushTimer = setTimeout(function () { _flush(); }, 400); }

    function _flush() {
        var u = _read(LS_SESSION);
        if (!_isSbUser(u)) return Promise.resolve();
        return _client().then(function (c) {
            if (!c) return;
            var d = _dirty(), ops = [];
            Object.keys(d).forEach(function (kind) {
                var m = d[kind] || {};
                if (m['*'] === null) {
                    ops.push(c.from('user_records').delete().eq('user_id', u.id).eq('kind', kind).then(function (r) {
                        if (r.error) throw r.error; delete m['*'];
                    }));
                }
                var upserts = [], dels = [];
                Object.keys(m).forEach(function (k) { if (k === '*') return; if (m[k] === null) dels.push(k); else upserts.push({ user_id: u.id, kind: kind, key: k, payload: m[k], updated_at: new Date().toISOString() }); });
                for (var i = 0; i < upserts.length; i += 200) {
                    (function (chunk) {
                        ops.push(c.from('user_records').upsert(chunk, { onConflict: 'user_id,kind,key' }).then(function (r) {
                            if (r.error) throw r.error; chunk.forEach(function (row) { delete m[row.key]; });
                        }));
                    })(upserts.slice(i, i + 200));
                }
                if (dels.length) ops.push(c.from('user_records').delete().eq('user_id', u.id).eq('kind', kind).in('key', dels).then(function (r) {
                    if (r.error) throw r.error; dels.forEach(function (k) { delete m[k]; });
                }));
            });
            if (!ops.length) return;
            syncState.status = 'syncing';
            return Promise.all(ops.map(function (p) { return p.catch(function (e) { syncState.error = String(e.message || e); }); })).then(function () {
                _write(LS_DIRTY, d);
                var remain = Object.keys(d).some(function (k) { return Object.keys(d[k] || {}).length; });
                syncState.status = remain ? 'error' : 'ok';
                if (!remain) { syncState.error = null; syncState.lastSync = new Date().toISOString(); }
                _emit('cbt-sync', { phase: 'push', state: syncState });
            });
        });
    }

    function _pull(uid) {
        return _client().then(function (c) {
            if (!c) return;
            syncState.status = 'syncing';
            return c.from('user_records').select('kind,key,payload,updated_at').eq('user_id', uid).then(function (r) {
                if (r.error) throw r.error;
                var byKind = { history: [], wrong: [], bookmark: [] };
                (r.data || []).forEach(function (row) { if (byKind[row.kind]) byKind[row.kind].push(row.payload); });
                var d = _dirty();
                Object.keys(byKind).forEach(function (kind) {
                    var m = d[kind] || {}, list = byKind[kind];
                    if (m['*'] === null) list = [];
                    list = list.filter(function (rec) { return m[_recKey(kind, rec)] !== null; });
                    var have = {}; list.forEach(function (rec) { have[_recKey(kind, rec)] = true; });
                    Object.keys(m).forEach(function (k) { if (k !== '*' && m[k] && !have[k]) list.push(m[k]); });
                    var others = _readArr(KIND_KEY[kind]).filter(function (rec) { return rec.userId !== uid; });  // 다른(게스트) 사용자 기록은 유지
                    list.sort(function (a, b) { return String(b.savedAt || b.lastWrong || '').localeCompare(String(a.savedAt || a.lastWrong || '')); });
                    _write(KIND_KEY[kind], list.slice(0, LIMIT[kind]).concat(others));
                });
                syncState.status = 'ok'; syncState.lastSync = new Date().toISOString(); syncState.error = null;
                var meta = _read(LS_META) || {}; meta['pulled_' + uid] = syncState.lastSync; _write(LS_META, meta);
                _emit('cbt-sync', { phase: 'pull', state: syncState });
            });
        }).catch(function (e) { syncState.status = 'error'; syncState.error = String(e.message || e); _emit('cbt-sync', { phase: 'pull', state: syncState }); });
    }

    /* 로컬(게스트/레거시) 기록 → Supabase 계정으로 이관 */
    function _rekey(kind, rec, uid) {
        var r = Object.assign({}, rec, { userId: uid });
        if (kind !== 'history' && r.questionId !== undefined) r.key = uid + '_' + r.questionId;
        return r;
    }
    function _importLocal(uid, filterFn) {
        var moved = 0;
        Object.keys(KIND_KEY).forEach(function (kind) {
            var list = _readArr(KIND_KEY[kind]), out = [], seen = {};
            list.filter(function (r) { return r.userId === uid; }).forEach(function (r) { seen[_recKey(kind, r)] = true; });
            list.forEach(function (r) {
                if (r.userId !== uid && filterFn(r)) {
                    var nr = _rekey(kind, r, uid);
                    if (!seen[_recKey(kind, nr)]) { out.push(nr); seen[_recKey(kind, nr)] = true; moved++; }
                } else out.push(r);
            });
            _write(KIND_KEY[kind], out);
            _markDirtyAll(kind, out.filter(function (r) { return r.userId === uid; }));
        });
        return moved;
    }
    function _migrateLocal(uid) {
        var meta = _read(LS_META) || {};
        if (meta['migrated_' + uid]) return Promise.resolve(0);
        var prev = _read(LS_PREV);
        var moved = 0;
        if (prev && prev.id && !_isSbUser(prev)) moved = _importLocal(uid, function (r) { return r.userId === prev.id; });
        meta['migrated_' + uid] = new Date().toISOString(); _write(LS_META, meta);
        localStorage.removeItem(LS_PREV);
        if (moved) _emit('cbt-sync', { phase: 'migrate', moved: moved });
        return Promise.resolve(moved);
    }

    /* ═══════════════════ PUBLIC API ═══════════════════ */
    window.CBT_AUTH = {

        syncEnabled: function () { return _hasSupabase(); },
        syncState:   function () { return Object.assign({}, syncState); },
        isSynced:    function () { return _isSbUser(this.getUser()) && _hasSupabase(); },
        isAdmin: function () {
            var u = this.getUser();
            if (!_isSbUser(u)) return false;
            return ADMIN_USER_IDS.indexOf(String(u.id || '')) !== -1;   // 운영자 카카오 계정만. 닉네임으로는 인정하지 않음(서버 is_site_admin 과 동일)
        },
        /* 운영자 전용: 최근 N일 일별 방문자/페이지뷰 (서버에서 auth.uid 로 권한 검사) → [{day, users, views}] */
        adminVisitors: function (days) {
            if (!this.isAdmin()) return Promise.reject(new Error('운영자 계정이 아닙니다.'));
            return _client().then(function (c) {
                if (!c) throw new Error('서버 연결 불가');
                return c.rpc('admin_daily_visitors', { p_days: days || 14 }).then(function (r) {
                    if (r.error) throw new Error(r.error.message || '조회 실패');
                    return (r.data || []).map(function (x) { return { date: x.day, users: x.users, views: x.views }; });
                });
            });
        },
        /* 검색어/시험종목 클릭 기록 (누구나, 익명) */
        trackSearch: function (q, hits) { _trackSearch('search', q, hits); },
        trackSubject: function (name) { _trackSearch('subject', name); },
        /* 운영자 전용: 인기 검색어/종목 (kind: 'search' | 'subject') */
        adminTopSearches: function (kind, days, limit) {
            if (!this.isAdmin()) return Promise.reject(new Error('운영자 계정이 아닙니다.'));
            return _client().then(function (c) {
                if (!c) throw new Error('서버 연결 불가');
                return c.rpc('admin_top_searches', { p_kind: kind || 'search', p_days: days || 7, p_limit: limit || 30 }).then(function (r) {
                    if (r.error) throw new Error(r.error.message || '조회 실패');
                    return (r.data || []).map(function (x) { return { keyword: x.keyword, count: x.cnt, visitors: x.visitors, lastDay: x.last_day }; });
                });
            });
        },
        /* 운영자 전용: 최근 N일 IP별 열람 종목 수·페이지뷰·계정·차단 상태 */
        adminIpTraffic: function (days) {
            if (!this.isAdmin()) return Promise.reject(new Error('운영자 계정이 아닙니다.'));
            return _client().then(function (c) {
                if (!c) throw new Error('서버 연결 불가');
                return c.rpc('admin_ip_traffic', { p_days: days || 7, p_limit: 100 }).then(function (r) {
                    if (r.error) throw new Error(r.error.message || '조회 실패');
                    return r.data || [];
                });
            });
        },
        /* 운영자 전용: IP 수동 차단(무기한) / 해제 */
        adminBlockIp: function (ip, block) {
            if (!this.isAdmin()) return Promise.reject(new Error('운영자 계정이 아닙니다.'));
            return _client().then(function (c) {
                if (!c) throw new Error('서버 연결 불가');
                return c.rpc('admin_block_ip', { p_ip: ip, p_block: !!block }).then(function (r) { if (r.error) throw new Error(r.error.message || '실패'); return true; });
            });
        },
        /* 시험 페이지 열람 기록(IP 기준, 하루 100종목 초과 시 자동 차단). 차단된 IP 면 true */
        trackExamView: function (subject) { return _trackExamView(subject); },
        /* 운영자 전용: 도전! 한줄평 삭제 (서버에서 is_site_admin 검사) */
        adminDeleteChallenge: function (id) {
            if (!this.isAdmin()) return Promise.reject(new Error('운영자 계정이 아닙니다.'));
            return _client().then(function (c) {
                if (!c) throw new Error('서버 연결 불가');
                return c.rpc('admin_delete_challenge', { p_id: id }).then(function (r) { if (r.error) throw new Error(r.error.message || '삭제 실패'); return true; });
            });
        },
        onSync: function (cb) { window.addEventListener('cbt-sync', function (e) { cb(e.detail || {}); }); },
        refresh: function () { var u = this.getUser(); return _isSbUser(u) ? _pull(u.id).then(function () { return _flush(); }) : Promise.resolve(); },

        getUser: function () { return _read(LS_SESSION); },
        setUser: function (u) { _write(LS_SESSION, Object.assign({}, u, { loginAt: new Date().toISOString() })); },
        isLoggedIn: function () { return !!this.getUser(); },

        logout: function () {
            var u = this.getUser();
            var done = function () {
                localStorage.removeItem(LS_SESSION); localStorage.removeItem(LS_DIRTY);
                try { if (window.Kakao && Kakao.Auth && Kakao.Auth.getAccessToken()) Kakao.Auth.logout(function () {}); } catch (e) {}
                location.reload();
            };
            if (_isSbUser(u)) {
                _flush().then(function () { return _client(); }).then(function (c) { return c ? c.auth.signOut() : null; }).then(done, done);
            } else done();
        },

        requireLogin: function (msg) {
            if (this.isLoggedIn()) return true;
            _write(LS_REDIRECT, location.href);
            if (msg) alert(msg);
            location.href = _base() + 'login.html';
            return false;
        },

        /* ── 카카오 로그인 ── */
        kakaoLogin: function (onSuccess, onFail) {
            var self = this;
            if (_hasSupabase()) {
                return _client().then(function (c) {
                    if (!c) throw new Error('인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.');
                    var cur = self.getUser(); if (cur && !_isSbUser(cur)) _write(LS_PREV, cur);
                    var redirect = location.origin + '/login.html';
                    return c.auth.signInWithOAuth({ provider: 'kakao', options: { redirectTo: redirect } });
                }).then(function (r) { if (r && r.error) throw r.error; })
                  .catch(function (e) { if (onFail) onFail({ msg: e.message || String(e) }); else alert(e.message || e); });
            }
            /* 폴백: Kakao JS SDK (기기 전용 세션) */
            if (window.Kakao && !window.Kakao.isInitialized()) { try { window.Kakao.init(KAKAO_APP_KEY); } catch (e) {} }
            if (!window.Kakao || !window.Kakao.isInitialized() || !window.Kakao.Auth || typeof window.Kakao.Auth.login !== 'function') {
                if (onFail) onFail({ msg: '카카오 SDK 초기화 실패. 페이지를 새로고침 해주세요.' }); return;
            }
            window.Kakao.Auth.login({
                throughTalk: false,
                success: function (authObj) {
                    try { if (authObj && authObj.access_token) window.Kakao.Auth.setAccessToken(authObj.access_token); } catch (e) {}
                    window.Kakao.API.request({
                        url: '/v2/user/me',
                        success: function (res) {
                            var profile = (res.kakao_account && res.kakao_account.profile) || {};
                            var user = { id: 'kakao_' + res.id, nickname: profile.nickname || '카카오회원',
                                         profileImage: profile.profile_image_url || profile.thumbnail_image_url || '', provider: 'kakao' };
                            self.setUser(user); if (onSuccess) onSuccess(user);
                            window.location.href = _dest();
                        },
                        fail: function (err) { console.warn('[Kakao me fail]', err); if (onFail) onFail({ msg: '카카오 사용자 정보를 가져오지 못했습니다.' }); }
                    });
                },
                fail: function (err) { console.warn('[Kakao Login Fail]', err); if (onFail) onFail({ msg: '카카오 로그인이 취소되었거나 실패했습니다.' }); }
            });
        },

        /* ── 게스트(기기 전용) ── */
        nicknameLogin: function (nickname) {
            nickname = String(nickname || '').trim() || '익명유저';
            var user = { id: 'guest_' + nickname.toLowerCase(), nickname: nickname, profileImage: '', provider: 'guest' };
            this.setUser(user);
            return user;
        },

        /* ── 닉네임 + 비밀번호 회원 (Supabase Auth / 폴백: 로컬) ── */
        getAccounts: function () { return _readArr(LS_ACCOUNTS); },

        checkNickname: function (nickname) {
            nickname = String(nickname || '').trim();
            if (nickname.length < 2)  return Promise.resolve({ ok: false, msg: '닉네임은 2자 이상 입력해 주세요.' });
            if (nickname.length > 16) return Promise.resolve({ ok: false, msg: '닉네임은 16자 이하로 입력해 주세요.' });
            if (/^(ykj5359|admin|administrator|운영자|관리자|cbtkorea|cbt기출문제)/i.test(nickname)) return Promise.resolve({ ok: false, msg: '사용할 수 없는 닉네임입니다.' });   // 서버(nickname_reserved)도 같은 규칙
            if (!_hasSupabase()) return Promise.resolve({ ok: true });
            return _client().then(function (c) {
                if (!c) return { ok: true };
                return c.rpc('nickname_available', { p_nickname: nickname }).then(function (r) {
                    if (r.error) return { ok: true };
                    return r.data ? { ok: true } : { ok: false, msg: '이미 사용 중인 닉네임입니다.' };
                });
            });
        },

        signup: function (nickname, email, password) {
            var self = this;
            nickname = String(nickname || '').trim(); email = String(email || '').trim(); password = String(password || '');
            if (nickname.length < 2)  return Promise.resolve({ ok: false, msg: '닉네임은 2자 이상 입력해 주세요.' });
            if (nickname.length > 16) return Promise.resolve({ ok: false, msg: '닉네임은 16자 이하로 입력해 주세요.' });
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Promise.resolve({ ok: false, msg: '이메일 형식이 올바르지 않습니다.' });

            if (_hasSupabase()) {
                if (password.length < 6) return Promise.resolve({ ok: false, msg: '비밀번호는 6자 이상 입력해 주세요.' });
                return self.checkNickname(nickname).then(function (chk) {
                    if (!chk.ok) return chk;
                    return Promise.all([_client(), _memberEmail(nickname)]).then(function (arr) {
                        var c = arr[0], loginEmail = arr[1];
                        if (!c) return { ok: false, msg: '인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' };
                        var cur = self.getUser(); if (cur && !_isSbUser(cur)) _write(LS_PREV, cur);
                        return c.auth.signUp({ email: loginEmail, password: password,
                            options: { data: { nickname: nickname, contact_email: email || null, login_type: 'nickname' } } }).then(function (r) {
                            if (r.error) {
                                var m = r.error.message || '';
                                if (/already|registered|exists/i.test(m)) return { ok: false, msg: '이미 사용 중인 닉네임입니다.' };
                                if (/password/i.test(m)) return { ok: false, msg: '비밀번호가 너무 짧거나 단순합니다. 6자 이상 입력해 주세요.' };
                                return { ok: false, msg: '가입 실패: ' + m };
                            }
                            if (!r.data.session) return { ok: false, msg: '가입은 되었지만 로그인되지 않았습니다. 관리자에게 문의해 주세요. (이메일 확인 설정)' };
                            var user = _mapUser(r.data.user);
                            _write(LS_SESSION, Object.assign({}, user, { loginAt: new Date().toISOString() }));
                            return { ok: true, msg: '가입 완료', user: user };
                        });
                    });
                });
            }

            /* 폴백: 로컬 계정 */
            if (password.length < 4) return Promise.resolve({ ok: false, msg: '비밀번호는 4자 이상 입력해 주세요.' });
            var accounts = this.getAccounts(), lower = nickname.toLowerCase();
            for (var i = 0; i < accounts.length; i++) if ((accounts[i].nickname || '').toLowerCase() === lower) return Promise.resolve({ ok: false, msg: '이미 사용 중인 닉네임입니다.' });
            var account = { id: 'member_' + Date.now(), nickname: nickname, email: email, pwHash: _hash(password), createdAt: new Date().toISOString() };
            accounts.push(account); _write(LS_ACCOUNTS, accounts);
            var u = { id: account.id, nickname: nickname, email: email, profileImage: '', provider: 'member' };
            this.setUser(u);
            return Promise.resolve({ ok: true, msg: '가입 완료', user: u });
        },

        pwLogin: function (nickname, password) {
            var self = this;
            nickname = String(nickname || '').trim(); password = String(password || '');
            if (!nickname || !password) return Promise.resolve({ ok: false, msg: '닉네임과 비밀번호를 입력해 주세요.' });

            if (_hasSupabase()) {
                return Promise.all([_client(), _memberEmail(nickname)]).then(function (arr) {
                    var c = arr[0], loginEmail = arr[1];
                    if (!c) return { ok: false, msg: '인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' };
                    var cur = self.getUser(); if (cur && !_isSbUser(cur)) _write(LS_PREV, cur);
                    var email = nickname.indexOf('@') !== -1 ? nickname : loginEmail;
                    return c.auth.signInWithPassword({ email: email, password: password }).then(function (r) {
                        if (r.error) {
                            var legacy = self.getAccounts().some(function (a) { return (a.nickname || '').toLowerCase() === nickname.toLowerCase(); });
                            if (legacy) return { ok: false, msg: '이 닉네임은 이전 방식(기기 저장)으로 가입된 계정입니다. 같은 닉네임으로 다시 회원가입하면 이 기기의 기록이 새 계정으로 옮겨집니다.' };
                            return { ok: false, msg: '닉네임 또는 비밀번호가 올바르지 않습니다.' };
                        }
                        var user = _mapUser(r.data.user);
                        _write(LS_SESSION, Object.assign({}, user, { loginAt: new Date().toISOString() }));
                        return { ok: true, msg: '로그인 성공', user: user };
                    });
                });
            }

            var accounts = this.getAccounts(), lower = nickname.toLowerCase();
            for (var i = 0; i < accounts.length; i++) {
                var a = accounts[i];
                if ((a.nickname || '').toLowerCase() === lower) {
                    if (a.pwHash !== _hash(password)) return Promise.resolve({ ok: false, msg: '비밀번호가 일치하지 않습니다.' });
                    var u = { id: a.id, nickname: a.nickname, email: a.email || '', profileImage: '', provider: 'member' };
                    this.setUser(u);
                    return Promise.resolve({ ok: true, msg: '로그인 성공', user: u });
                }
            }
            return Promise.resolve({ ok: false, msg: '등록되지 않은 닉네임입니다. 회원가입을 먼저 해주세요.' });
        },

        /* 이 기기에 남아 있는 다른(게스트/이전) 기록을 현재 계정으로 가져오기 */
        importLocalRecords: function () {
            var u = this.getUser();
            if (!_isSbUser(u)) return 0;
            var moved = _importLocal(u.id, function (r) { return !/^[0-9a-f-]{36}$/.test(String(r.userId || '')); });
            if (moved) _emit('cbt-sync', { phase: 'migrate', moved: moved });
            return moved;
        },
        countLocalOrphans: function () {
            var u = this.getUser(); if (!_isSbUser(u)) return 0;
            var n = 0;
            Object.keys(KIND_KEY).forEach(function (kind) {
                n += _readArr(KIND_KEY[kind]).filter(function (r) { return r.userId !== u.id && !/^[0-9a-f-]{36}$/.test(String(r.userId || '')); }).length;
            });
            return n;
        },

        /* 회원 탈퇴 (Supabase 계정 + 서버 기록 삭제) */
        deleteAccount: function () {
            var u = this.getUser();
            if (!_isSbUser(u)) return Promise.resolve({ ok: false, msg: '서버 계정이 아닙니다.' });
            return _client().then(function (c) {
                if (!c) return { ok: false, msg: '인증 서버에 연결할 수 없습니다.' };
                return c.rpc('delete_own_account').then(function (r) {
                    if (r.error) return { ok: false, msg: r.error.message };
                    Object.keys(KIND_KEY).forEach(function (kind) {
                        _write(KIND_KEY[kind], _readArr(KIND_KEY[kind]).filter(function (rec) { return rec.userId !== u.id; }));
                    });
                    localStorage.removeItem(LS_DIRTY); localStorage.removeItem(LS_SESSION);
                    return c.auth.signOut().then(function () { return { ok: true }; }, function () { return { ok: true }; });
                });
            });
        },

        /* ── 풀이 기록 ── */
        getHistory: function () { return _readArr(LS_HISTORY); },
        saveHistory: function (result) {
            if (!this.isLoggedIn()) return;
            var h = this.getHistory();
            var rec = Object.assign({}, result, { userId: this.getUser().id, savedAt: new Date().toISOString() });
            h.unshift(rec);
            _write(LS_HISTORY, h.slice(0, LIMIT.history));
            _markDirty('history', _recKey('history', rec), rec);
        },
        clearHistory: function () {
            var u = this.getUser();
            if (_isSbUser(u)) { _write(LS_HISTORY, this.getHistory().filter(function (r) { return r.userId !== u.id; })); _markClear('history'); }
            else localStorage.removeItem(LS_HISTORY);
        },

        /* ── 오답노트 ── */
        getWrong: function () { return _readArr(LS_WRONG); },
        saveWrong: function (items) {
            if (!this.isLoggedIn()) return;
            var list = this.getWrong(), uid = this.getUser().id, now = new Date().toISOString(), changed = [];
            items.forEach(function (w) {
                var key = uid + '_' + w.questionId, idx = -1;
                for (var i = 0; i < list.length; i++) if (list[i].key === key) { idx = i; break; }
                if (idx >= 0) {
                    list[idx].wrongCount = (list[idx].wrongCount || 1) + 1; list[idx].lastWrong = now; list[idx].userAnswer = w.userAnswer;
                    changed.push(list[idx]);
                } else {
                    var rec = Object.assign({ key: key, userId: uid, wrongCount: 1, lastWrong: now }, w);
                    list.unshift(rec); changed.push(rec);
                }
            });
            _write(LS_WRONG, list.slice(0, LIMIT.wrong));
            _markDirtyAll('wrong', changed);
        },
        removeWrong: function (key) {
            _write(LS_WRONG, this.getWrong().filter(function (w) { return w.key !== key; }));
            _markDirty('wrong', key, null);
        },
        clearWrong: function () {
            var u = this.getUser();
            if (_isSbUser(u)) { _write(LS_WRONG, this.getWrong().filter(function (r) { return r.userId !== u.id; })); _markClear('wrong'); }
            else localStorage.removeItem(LS_WRONG);
        },

        /* ── 북마크 ── */
        getBookmarks: function () { return _readArr(LS_BOOKMARKS); },
        toggleBookmark: function (item) {
            if (!this.isLoggedIn()) return null;
            var list = this.getBookmarks(), uid = this.getUser().id, key = uid + '_' + item.questionId, idx = -1;
            for (var i = 0; i < list.length; i++) if (list[i].key === key) { idx = i; break; }
            if (idx >= 0) {
                list.splice(idx, 1); _write(LS_BOOKMARKS, list); _markDirty('bookmark', key, null); return false;
            }
            var rec = Object.assign({ key: key, userId: uid, savedAt: new Date().toISOString() }, item);
            list.unshift(rec); _write(LS_BOOKMARKS, list.slice(0, LIMIT.bookmark)); _markDirty('bookmark', key, rec);
            return true;
        },
        isBookmarked: function (questionId) {
            if (!this.isLoggedIn()) return false;
            var key = this.getUser().id + '_' + questionId;
            return this.getBookmarks().some(function (b) { return b.key === key; });
        },
        removeBookmark: function (key) {
            _write(LS_BOOKMARKS, this.getBookmarks().filter(function (b) { return b.key !== key; }));
            _markDirty('bookmark', key, null);
        },
        clearBookmarks: function () {
            var u = this.getUser();
            if (_isSbUser(u)) { _write(LS_BOOKMARKS, this.getBookmarks().filter(function (r) { return r.userId !== u.id; })); _markClear('bookmark'); }
            else localStorage.removeItem(LS_BOOKMARKS);
        },

        calcStats: function () {
            var uid = this.isLoggedIn() ? this.getUser().id : null;
            if (!uid) return { totalAttempts: 0, avgScore: 0, totalCorrect: 0, totalQ: 0 };
            var h = this.getHistory().filter(function (r) { return r.userId === uid; });
            var n = h.length;
            return {
                totalAttempts: n,
                avgScore: n ? Math.round(h.reduce(function (s, r) { return s + (r.score || 0); }, 0) / n) : 0,
                totalCorrect: h.reduce(function (s, r) { return s + (r.correct || 0); }, 0),
                totalQ: h.reduce(function (s, r) { return s + (r.totalQ || 0); }, 0)
            };
        }
    };

    /* ═══════════════════ 네비게이션 ═══════════════════ */
    function _updateNav() {
        var el = document.getElementById('navAuthArea');
        if (!el) return;
        var user = CBT_AUTH.getUser(), base = _base();
        if (user) {
            var avatarHtml = user.profileImage
                ? '<img src="' + _esc(user.profileImage) + '" alt="" style="width:20px;height:20px;border-radius:50%;object-fit:cover;flex-shrink:0;">'
                : '<span style="display:inline-flex;width:20px;height:20px;border-radius:50%;background:#2563eb;color:#fff;font-size:10px;font-weight:700;align-items:center;justify-content:center;flex-shrink:0;">' + _esc((user.nickname || '?').charAt(0)) + '</span>';
            var syncIcon = _isSbUser(user)
                ? '<i class="fas fa-cloud" title="계정 동기화 중" style="font-size:10px;color:#10b981;margin-left:2px;"></i>'
                : '<i class="fas fa-mobile-screen" title="이 기기에만 저장됨" style="font-size:10px;color:#9ca3af;margin-left:2px;"></i>';
            el.innerHTML =
                '<span style="display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#1f2937;font-weight:600;white-space:nowrap;">' +
                    avatarHtml + '<span style="max-width:75px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;vertical-align:middle;">' + _esc(user.nickname) + '님</span>' + syncIcon +
                '</span>' +
                '<a href="' + base + 'mypage.html" style="font-size:12px;color:#2563eb;font-weight:700;text-decoration:none;white-space:nowrap;">마이페이지</a>' +
                '<button onclick="CBT_AUTH.logout()" style="font-size:11px;color:#6b7280;background:none;border:none;cursor:pointer;padding:0;white-space:nowrap;">로그아웃</button>';
        } else {
            el.innerHTML =
                '<a href="' + base + 'login.html" style="font-size:12px;font-weight:500;color:#4b5563;text-decoration:none;white-space:nowrap;">로그인</a>' +
                '<a href="' + base + 'signup.html" style="background:#2563eb;color:#fff;padding:4px 8px;border-radius:6px;font-size:12px;font-weight:700;text-decoration:none;white-space:nowrap;">회원가입</a>';
        }
    }

    function _highlightQnet() {
        if (document.getElementById('cbtq-hot-style')) return;
        var st = document.createElement('style');
        st.id = 'cbtq-hot-style';
        st.textContent =
            '.cbtq-hot{position:relative;display:inline-flex !important;align-items:center;gap:5px;' +
            'background:linear-gradient(135deg,#059669,#047857);color:#fff !important;font-weight:800;' +
            'padding:7px 15px 7px 13px;border-radius:999px;box-shadow:0 3px 12px rgba(5,150,105,.4);' +
            'text-decoration:none;transition:transform .15s,box-shadow .15s;animation:cbtqPulse 2.2s ease-in-out infinite;border:none;}' +
            '.cbtq-hot:hover{transform:translateY(-2px);box-shadow:0 6px 18px rgba(5,150,105,.55);color:#fff !important;}' +
            '.cbtq-hot .cbtq-ico{color:#fde047;}' +
            '.cbtq-hot .cbtq-badge{position:absolute;top:-7px;right:-6px;background:#ef4444;color:#fff;' +
            'font-size:9px;font-weight:900;padding:1px 5px;border-radius:999px;letter-spacing:.5px;box-shadow:0 1px 4px rgba(0,0,0,.25);}' +
            '@keyframes cbtqPulse{0%,100%{box-shadow:0 3px 12px rgba(5,150,105,.4);}50%{box-shadow:0 3px 18px rgba(5,150,105,.75);}}';
        document.head.appendChild(st);
        var links = document.querySelectorAll('nav a[href$="cbt-qnet.html"]');
        for (var i = 0; i < links.length; i++) {
            var a = links[i];
            if (a.className.indexOf('qnet-menu') !== -1 || a.children.length > 1) continue;
            if ((a.textContent || '').indexOf('CBT') === -1) continue;
            a.className = 'cbtq-hot';
            a.innerHTML = '<i class="fas fa-desktop cbtq-ico"></i>뀨-Net CBT<span class="cbtq-badge">EVENT</span>';
        }
    }

    /* ═══════════════════ 방문자 집계(자체) ═══════════════════ */
    /* 하루(KST) 1회 고유 방문자 + 페이지뷰를 Supabase RPC(record_visit)로 기록. SDK 없이 가벼운 fetch 한 번.
       식별자는 무작위 ID(cbt_vid)만 보내며 개인정보는 포함하지 않음. 운영자(ADMIN)만 집계를 조회할 수 있음. */
    var LS_VID = 'cbt_vid';
    function _visitorId() {
        var v = null;
        try { v = localStorage.getItem(LS_VID); } catch (e) {}
        if (v && v.length >= 8) return v;
        v = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
        try { localStorage.setItem(LS_VID, v); } catch (e) {}
        return v;
    }
    function _trackVisit() {
        if (!_hasSupabase() || !window.fetch) return;
        if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;   // 로컬 개발은 제외
        if (window.__cbtVisitTracked) return; window.__cbtVisitTracked = true;
        try {
            fetch(SUPABASE_URL + '/rest/v1/rpc/record_visit', {
                method: 'POST', keepalive: true,
                headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ p_vid: _visitorId() })
            }).catch(function () {});
        } catch (e) {}
    }

    /* 검색어('search') / 클릭한 시험종목('subject') 기록 → 운영자 통계 '인기 검색어'. 키워드와 무작위 ID만 전송. */
    function _trackSearch(kind, q, hits) {
        if (!_hasSupabase() || !window.fetch) return;
        if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
        q = String(q == null ? '' : q).replace(/\s+/g, ' ').trim();
        if (!q || q.length > 40 || (kind !== 'search' && kind !== 'subject')) return;
        try {
            fetch(SUPABASE_URL + '/rest/v1/rpc/record_search', {
                method: 'POST', keepalive: true,
                headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ p_kind: kind, p_q: q, p_vid: _visitorId(), p_hits: (typeof hits === 'number' ? hits : null) })
            }).catch(function () {});
        } catch (e) {}
    }

    /* 시험 페이지 열람 → record_exam_view. 로그인 클라이언트가 있으면 그걸로(계정 귀속), 없으면 anon fetch. 차단 여부(boolean) 반환 */
    function _trackExamView(subject) {
        if (!_hasSupabase() || !window.fetch) return Promise.resolve(false);
        if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return Promise.resolve(false);
        var args = { p_subject: String(subject || '').slice(0, 60), p_vid: _visitorId() };
        return _client().then(function (c) {
            if (c) return c.rpc('record_exam_view', args).then(function (r) { return r.data === true; });
            return fetch(SUPABASE_URL + '/rest/v1/rpc/record_exam_view', {
                method: 'POST',
                headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify(args)
            }).then(function (r) { return r.json(); }).then(function (v) { return v === true; });
        }).catch(function () { return false; });
    }

    /* ═══════════════════ 초기화 ═══════════════════ */
    /* 레거시 세션 정리: 과거 모듈이 만들어낸 가짜 카카오 세션(kakao_<timestamp>, 닉네임 ykj5359) 제거 */
    (function () {
        var s = _read(LS_SESSION);
        if (s && s.provider === 'kakao' && /^kakao_\d{13}$/.test(String(s.id || ''))) localStorage.removeItem(LS_SESSION);
    })();

    function _onReady() {
        _updateNav(); _highlightQnet();
        _trackVisit();
        if (_hasSupabase()) {
            _client().then(function (c) {
                if (!c) return;
                var u = _read(LS_SESSION);
                if (_isSbUser(u)) {   // 세션 캐시가 있으면 주기적으로 미반영 변경 전송
                    _flush();
                    window.addEventListener('online', function () { _flush(); });
                    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') _flush(); });
                }
            });
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _onReady); else _onReady();
})();
