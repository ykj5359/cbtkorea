/* ═══════════════════════════════════════════════════════════════
   cbt-challenge.js — "도전! 한줄평"
   · 메인페이지(index.html): 첫 방문 시 한줄평 + 닉네임을 남겨야 입장하는 게이트
   · 커뮤니티(community.html): #cbt-challenge-board 에 한줄평 게시판(목록 + 작성) 렌더
   · 저장소: Supabase RPC post_challenge / list_challenges (supabase/challenge.sql)
   의존: cbt-auth(-v3).js 가 먼저 로드되면 닉네임 자동 채움·운영자 삭제 버튼 사용 (없어도 동작)
   ═══════════════════════════════════════════════════════════════ */
(function () {
    'use strict';
    var SUPABASE_URL = 'https://jivsypxefzfmpyhynhbt.supabase.co';
    var SUPABASE_KEY = 'sb_publishable_3hTqFAWylwFItwFjil-dMA_ja-ktYmK';   // 공개용(anon) 키
    var LS_DONE = 'cbt_challenge_done';     // 마지막 작성 시각(ms)
    var LS_VID  = 'cbt_vid';
    var REPROMPT_DAYS = 30;                 // 이 기간이 지나면 메인 방문 시 다시 한줄평 요청
    var EXAMPLE_COUNT = 6;                  // 게이트에 보여줄 실제 최신 한줄평 개수
    var EXAMPLES = [                        // 실제 한줄평이 아직 없을 때만 쓰는 기본 예시
        ['나는 오늘 100문제 풀고 간다!', '민숙이'],
        ['건설기계기사합격! 도전!!!', '망치돌'],
        ['하늘이 나에게 준 최고의 기회!', '믿음뿐으로'],
        ['밥대신 문제먹자', '배나온민트'],
        ['전기기사 자격증 따면 내 인생은 탄탄대로~~ 룰루랄라~', '뺀찌로까~'],
        ['60점 만점 도전!', '만찬해']
    ];

    /* ─── 유틸 ─── */
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function vid() {
        var v = null;
        try { v = localStorage.getItem(LS_VID); } catch (e) {}
        if (v && v.length >= 8) return v;
        v = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
        try { localStorage.setItem(LS_VID, v); } catch (e) {}
        return v;
    }
    function rpc(name, args) {
        return fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
            method: 'POST',
            headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify(args || {})
        }).then(function (r) {
            return r.text().then(function (txt) {
                var j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
                if (!r.ok) throw new Error((j && j.message) || ('요청 실패 (' + r.status + ')'));
                return j;
            });
        });
    }
    function myNickname() {
        try { var u = window.CBT_AUTH && CBT_AUTH.getUser && CBT_AUTH.getUser(); return (u && u.nickname) || ''; } catch (e) { return ''; }
    }
    function isAdmin() { try { return !!(window.CBT_AUTH && CBT_AUTH.isAdmin && CBT_AUTH.isAdmin()); } catch (e) { return false; } }
    function timeAgo(iso) {
        var t = new Date(iso).getTime(), d = Date.now() - t;
        if (isNaN(t)) return '';
        if (d < 60e3) return '방금 전';
        if (d < 3600e3) return Math.floor(d / 60e3) + '분 전';
        if (d < 86400e3) return Math.floor(d / 3600e3) + '시간 전';
        if (d < 7 * 86400e3) return Math.floor(d / 86400e3) + '일 전';
        var dt = new Date(t); return (dt.getMonth() + 1) + '/' + dt.getDate();
    }
    function exampleItems(list) {        // list: [[message, nickname], ...]
        return list.map(function (x) { return '<li data-m="' + esc(x[0]) + '">' + esc(x[0]) + ' <span>/ ' + esc(x[1]) + '</span></li>'; }).join('');
    }
    function latestExamples() {           // 실제 방문자들이 남긴 최신 한줄평 → 없으면 기본 예시
        return rpc('list_challenges', { p_limit: EXAMPLE_COUNT }).then(function (rows) {
            rows = (rows || []).filter(function (r) { return r && r.message && r.nickname; });
            return rows.length ? { live: true, items: rows.map(function (r) { return [r.message, r.nickname]; }) } : { live: false, items: EXAMPLES };
        }).catch(function () { return { live: false, items: EXAMPLES }; });
    }
    function toast(msg) {
        var t = document.getElementById('cbt-ch-toast');
        if (!t) { t = document.createElement('div'); t.id = 'cbt-ch-toast'; document.body.appendChild(t); }
        t.textContent = msg; t.classList.add('show');
        clearTimeout(toast._tmr); toast._tmr = setTimeout(function () { t.classList.remove('show'); }, 3200);
    }

    /* ─── 스타일 ─── */
    var css = [
        '#cbt-ch-gate { position:fixed; inset:0; z-index:2000; background:rgba(15,23,42,.72); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; padding:16px; overflow-y:auto; }',
        '#cbt-ch-gate .box { background:#fff; width:100%; max-width:560px; border-radius:20px; box-shadow:0 24px 60px rgba(0,0,0,.35); overflow:hidden; animation:cbtChIn .3s ease-out; margin:auto; }',
        '@keyframes cbtChIn { from { opacity:0; transform:translateY(16px) scale(.98);} to { opacity:1; transform:none; } }',
        '#cbt-ch-gate .head { background:linear-gradient(135deg,#1e3a8a,#2563eb); color:#fff; padding:22px 24px 18px; }',
        '#cbt-ch-gate .head h2 { margin:0; font-size:22px; font-weight:800; letter-spacing:-.3px; }',
        '#cbt-ch-gate .head p { margin:6px 0 0; font-size:13.5px; color:#dbeafe; line-height:1.5; }',
        '#cbt-ch-gate .head p.tip { margin-top:10px; padding:8px 12px; background:rgba(255,255,255,.14); border-radius:10px; color:#fef3c7; font-size:13px; }',
        '#cbt-ch-gate .head p.tip b { color:#fde68a; }',
        '#cbt-ch-gate .ex li.loading { color:#94a3b8; cursor:default; } #cbt-ch-gate .ex li.loading::before { content:"…"; color:#94a3b8; }',
        '#cbt-ch-gate .body { padding:20px 24px 8px; }',
        '#cbt-ch-gate label { display:block; font-size:13px; font-weight:700; color:#374151; margin:0 0 6px; }',
        '#cbt-ch-gate textarea, #cbt-ch-gate input { width:100%; box-sizing:border-box; border:1.5px solid #d1d5db; border-radius:10px; padding:11px 13px; font-size:15px; font-family:inherit; outline:none; transition:border .15s, box-shadow .15s; }',
        '#cbt-ch-gate textarea:focus, #cbt-ch-gate input:focus { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.15); }',
        '#cbt-ch-gate textarea { resize:none; height:72px; line-height:1.45; }',
        '#cbt-ch-gate .cnt { text-align:right; font-size:11.5px; color:#9ca3af; margin:3px 0 10px; }',
        '#cbt-ch-gate .err { color:#dc2626; font-size:13px; min-height:18px; margin:4px 0 2px; }',
        '#cbt-ch-gate .ex { background:#f8fafc; border:1px dashed #cbd5e1; border-radius:12px; padding:12px 14px; margin-top:6px; }',
        '#cbt-ch-gate .ex b { display:block; font-size:12.5px; color:#475569; margin-bottom:6px; }',
        '#cbt-ch-gate .ex ul { margin:0; padding:0; list-style:none; }',
        '#cbt-ch-gate .ex li { font-size:13px; color:#334155; padding:3px 0 3px 14px; position:relative; cursor:pointer; line-height:1.4; }',
        '#cbt-ch-gate .ex li::before { content:"✦"; position:absolute; left:0; color:#f59e0b; font-size:11px; }',
        '#cbt-ch-gate .ex li:hover { color:#1d4ed8; }',
        '#cbt-ch-gate .ex li span { color:#64748b; }',
        '#cbt-ch-gate .foot { padding:14px 24px 20px; }',
        '#cbt-ch-gate .btn { width:100%; border:0; border-radius:12px; padding:14px; font-size:16px; font-weight:800; color:#fff; background:linear-gradient(135deg,#f59e0b,#ef4444); cursor:pointer; box-shadow:0 8px 20px rgba(239,68,68,.3); transition:transform .1s, opacity .15s; }',
        '#cbt-ch-gate .btn:hover { transform:translateY(-1px); } #cbt-ch-gate .btn:disabled { opacity:.6; cursor:default; transform:none; }',
        '#cbt-ch-gate .note a { color:#6b7280; text-decoration:underline; }',
        '#cbt-ch-gate .note { text-align:center; font-size:12.5px; color:#6b7280; margin:12px 0 0; line-height:1.5; }',
        '#cbt-ch-gate .note strong { color:#b91c1c; }',
        '#cbt-ch-toast { position:fixed; left:50%; bottom:40px; transform:translate(-50%, 20px); background:#111827; color:#fff; padding:12px 22px; border-radius:999px; font-size:14px; font-weight:600; z-index:2100; opacity:0; pointer-events:none; transition:all .25s; box-shadow:0 8px 24px rgba(0,0,0,.3); max-width:92vw; text-align:center; }',
        '#cbt-ch-toast.show { opacity:1; transform:translate(-50%, 0); }',
        '@media (max-width:480px){ #cbt-ch-gate .head h2 { font-size:19px; } #cbt-ch-gate .body, #cbt-ch-gate .foot { padding-left:18px; padding-right:18px; } }',
        /* 커뮤니티 게시판 */
        '#cbt-challenge-board .ch-item { display:flex; gap:12px; align-items:flex-start; padding:12px 4px; border-bottom:1px solid #f1f5f9; }',
        '#cbt-challenge-board .ch-item:last-child { border-bottom:0; }',
        '#cbt-challenge-board .ch-av { flex:none; width:36px; height:36px; border-radius:50%; background:linear-gradient(135deg,#60a5fa,#2563eb); color:#fff; font-weight:800; display:flex; align-items:center; justify-content:center; font-size:14px; }',
        '#cbt-challenge-board .ch-msg { font-size:15px; color:#111827; line-height:1.5; word-break:break-word; }',
        '#cbt-challenge-board .ch-meta { font-size:12px; color:#6b7280; margin-top:2px; }',
        '#cbt-challenge-board .ch-del { margin-left:auto; flex:none; font-size:11px; color:#9ca3af; background:none; border:1px solid #e5e7eb; border-radius:6px; padding:2px 7px; cursor:pointer; }',
        '#cbt-challenge-board .ch-del:hover { color:#dc2626; border-color:#fca5a5; }',
        '#cbt-challenge-board .ch-form input, #cbt-challenge-board .ch-form textarea { width:100%; box-sizing:border-box; border:1.5px solid #d1d5db; border-radius:10px; padding:10px 12px; font-size:14px; font-family:inherit; outline:none; }',
        '#cbt-challenge-board .ch-form textarea { resize:none; height:64px; }',
        '#cbt-challenge-board .ch-form input:focus, #cbt-challenge-board .ch-form textarea:focus { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.15); }'
    ].join('\n');
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

    /* ─── 공통: 등록 ─── */
    function submit(nick, msg) {
        return rpc('post_challenge', { p_nick: nick, p_msg: msg, p_vid: vid() }).then(function (rows) {
            try { localStorage.setItem(LS_DONE, String(Date.now())); } catch (e) {}
            var row = Array.isArray(rows) ? rows[0] : rows;
            try { window.dispatchEvent(new CustomEvent('cbt-challenge-posted', { detail: row })); } catch (e) {}
            return row;
        });
    }

    /* ═══════════ 1) 메인페이지 입장 게이트 ═══════════ */
    function shouldGate() {
        if (!document.body || document.body.getAttribute('data-cbt-challenge-gate') !== '1') return false;
        if (/[?&]nogate=1/.test(location.search)) return false;
        if (/bot|crawl|spider|slurp|bingpreview|facebookexternalhit|lighthouse|headless/i.test(navigator.userAgent)) return false;   // 검색엔진/미리보기 제외
        try { if (sessionStorage.getItem('cbt_challenge_skip')) return false; } catch (e) {}   // 이번 방문에서 건너뜀
        var last = 0; try { last = parseInt(localStorage.getItem(LS_DONE) || '0', 10) || 0; } catch (e) {}
        return (Date.now() - last) > REPROMPT_DAYS * 86400e3;
    }
    function openGate() {
        if (document.getElementById('cbt-ch-gate')) return;
        var nick = myNickname();
        var wrap = document.createElement('div'); wrap.id = 'cbt-ch-gate'; wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-labelledby', 'cbt-ch-title');
        wrap.innerHTML =
            '<div class="box">' +
              '<div class="head"><h2 id="cbt-ch-title">🔥 도전! 한줄평</h2>' +
              '<p>오늘 공부를 시작하기 전에, 나만의 각오나 공부 명언을 한 줄 남겨 주세요.<br>남겨 주신 한줄평은 <b>커뮤니티 &gt; 도전! 한줄평</b> 게시판에 바로 올라갑니다.</p>' +
              '<p class="tip">💡 <b>긍정적인 도전! 글</b>로 적어 주세요. 합격 다짐, 오늘의 목표, 나와 다른 수험생을 응원하는 한마디면 충분합니다.</p></div>' +
              '<form class="body" id="cbt-ch-form" novalidate>' +
                '<label for="cbt-ch-msg">도전 한줄평 · 하고 싶은 말</label>' +
                '<textarea id="cbt-ch-msg" maxlength="80" placeholder="예) 나는 오늘 100문제 풀고 간다! (긍정적인 도전 글로 적어 주세요)" required></textarea>' +
                '<div class="cnt"><span id="cbt-ch-cnt">0</span>/80</div>' +
                '<label for="cbt-ch-nick">닉네임</label>' +
                '<input id="cbt-ch-nick" maxlength="20" placeholder="예) 민숙이" value="' + esc(nick) + '" required autocomplete="nickname">' +
                '<div class="err" id="cbt-ch-err"></div>' +
                '<div class="ex"><b id="cbt-ch-ex-title">최근 도전! 한줄평 (누르면 입력됩니다)</b><ul id="cbt-ch-ex-list">' +
                  '<li class="loading">최신 한줄평을 불러오는 중…</li>' +
                '</ul></div>' +
              '</form>' +
              '<div class="foot">' +
                '<button type="submit" form="cbt-ch-form" class="btn" id="cbt-ch-btn">✍️ 한줄평 남기고 입장하기</button>' +
                '<p class="note"><strong>한줄평을 남기고 입장해 주세요.</strong> 바쁘시면 <a href="#" id="cbt-ch-skip">나중에 쓸게요</a><br>작성한 내용은 모든 방문자에게 공개되며, 닉네임만 함께 표시됩니다.<br>비방·욕설·광고 글은 운영자가 삭제할 수 있습니다.</p>' +
              '</div>' +
            '</div>';
        document.body.appendChild(wrap);
        var prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';

        var $msg = wrap.querySelector('#cbt-ch-msg'), $nick = wrap.querySelector('#cbt-ch-nick'),
            $err = wrap.querySelector('#cbt-ch-err'), $btn = wrap.querySelector('#cbt-ch-btn'), $cnt = wrap.querySelector('#cbt-ch-cnt');
        wrap.querySelector('#cbt-ch-skip').addEventListener('click', function (e) {
            e.preventDefault(); try { sessionStorage.setItem('cbt_challenge_skip', '1'); } catch (x) {}
            document.body.style.overflow = prevOverflow; wrap.remove();
        });
        $msg.addEventListener('input', function () { $cnt.textContent = $msg.value.length; });
        latestExamples().then(function (ex) {       // 실제 방문자들의 최신 한줄평을 예시로 표시
            var $ul = wrap.querySelector('#cbt-ch-ex-list'), $tt = wrap.querySelector('#cbt-ch-ex-title');
            if (!$ul) return;
            $ul.innerHTML = exampleItems(ex.items);
            if ($tt) $tt.textContent = ex.live ? '방문자들이 남긴 최근 도전! 한줄평 (누르면 입력됩니다)' : '이렇게 남겨 보세요 (누르면 입력됩니다)';
        });
        wrap.querySelector('.ex').addEventListener('click', function (e) {
            var li = e.target.closest('li[data-m]'); if (!li) return;
            $msg.value = li.getAttribute('data-m'); $cnt.textContent = $msg.value.length; ($nick.value ? $msg : $nick).focus();
        });
        wrap.querySelector('#cbt-ch-form').addEventListener('submit', function (e) {
            e.preventDefault();
            var m = $msg.value.replace(/\s+/g, ' ').trim(), n = $nick.value.replace(/\s+/g, ' ').trim();
            if (m.length < 2) { $err.textContent = '한줄평을 2자 이상 적어 주세요.'; $msg.focus(); return; }
            if (!n) { $err.textContent = '닉네임을 입력해 주세요.'; $nick.focus(); return; }
            $err.textContent = ''; $btn.disabled = true; $btn.textContent = '등록 중…';
            submit(n, m).then(function () {
                document.body.style.overflow = prevOverflow; wrap.remove();
                toast('🔥 "' + m.slice(0, 24) + (m.length > 24 ? '…' : '') + '" 한줄평이 커뮤니티에 등록되었습니다. 오늘도 합격을 향해!');
            }).catch(function (err) {
                $err.textContent = err.message || '등록에 실패했습니다. 잠시 후 다시 시도해 주세요.';
                $btn.disabled = false; $btn.textContent = '✍️ 한줄평 남기고 입장하기';
            });
        });
        setTimeout(function () { ($msg.value ? $nick : $msg).focus(); }, 50);
    }

    /* ═══════════ 2) 커뮤니티 한줄평 게시판 ═══════════ */
    function renderBoard() {
        var root = document.getElementById('cbt-challenge-board'); if (!root) return;
        root.innerHTML =
            '<div class="bg-white rounded-xl shadow-sm p-5">' +
              '<div class="flex items-center justify-between mb-3">' +
                '<h2 class="text-lg font-bold text-gray-900">🔥 도전! 한줄평 <span class="text-sm font-normal text-gray-500 ml-1" id="cbt-ch-total"></span></h2>' +
                '<button type="button" id="cbt-ch-toggle" class="text-sm font-semibold text-blue-600 hover:underline">나도 한줄평 남기기</button>' +
              '</div>' +
              '<form class="ch-form hidden mb-4 p-4 rounded-xl bg-blue-50 border border-blue-100 space-y-2" id="cbt-ch-bform" novalidate>' +
                '<textarea id="cbt-ch-bmsg" maxlength="80" placeholder="긍정적인 도전! 한줄평 · 하고 싶은 말 (예: 밥대신 문제먹자)" required></textarea>' +
                '<div class="flex gap-2">' +
                  '<input id="cbt-ch-bnick" maxlength="20" placeholder="닉네임" value="' + esc(myNickname()) + '" required class="flex-1">' +
                  '<button type="submit" class="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-bold whitespace-nowrap hover:bg-blue-700" id="cbt-ch-bbtn">등록</button>' +
                '</div>' +
                '<div class="text-xs text-red-600 min-h-[16px]" id="cbt-ch-berr"></div>' +
              '</form>' +
              '<div id="cbt-ch-list"><div class="text-center text-gray-400 text-sm py-8">불러오는 중…</div></div>' +
            '</div>';
        var $list = root.querySelector('#cbt-ch-list'), $form = root.querySelector('#cbt-ch-bform');
        root.querySelector('#cbt-ch-toggle').addEventListener('click', function () {
            $form.classList.toggle('hidden'); if (!$form.classList.contains('hidden')) root.querySelector('#cbt-ch-bmsg').focus();
        });
        function load() {
            rpc('list_challenges', { p_limit: 100 }).then(function (rows) {
                rows = rows || [];
                root.querySelector('#cbt-ch-total').textContent = rows.length ? '· ' + rows.length + '개' : '';
                if (!rows.length) {
                    $list.innerHTML = '<div class="text-center text-gray-400 text-sm py-8">아직 한줄평이 없습니다. 첫 번째 도전을 남겨 보세요!</div>'; return;
                }
                var adm = isAdmin();
                $list.innerHTML = rows.map(function (r) {
                    var ini = esc(String(r.nickname || '?').trim().charAt(0).toUpperCase());
                    return '<div class="ch-item" data-id="' + r.id + '"><div class="ch-av">' + ini + '</div>' +
                        '<div class="min-w-0"><div class="ch-msg">' + esc(r.message) + '</div>' +
                        '<div class="ch-meta">' + esc(r.nickname) + ' · ' + timeAgo(r.created_at) + '</div></div>' +
                        (adm ? '<button type="button" class="ch-del" data-del="' + r.id + '">삭제</button>' : '') + '</div>';
                }).join('');
            }).catch(function () {
                $list.innerHTML = '<div class="text-center text-gray-400 text-sm py-8">한줄평을 불러오지 못했습니다.</div>';
            });
        }
        $list.addEventListener('click', function (e) {
            var b = e.target.closest('[data-del]'); if (!b) return;
            if (!window.CBT_AUTH || !CBT_AUTH.adminDeleteChallenge) return;
            if (!confirm('이 한줄평을 삭제할까요?')) return;
            CBT_AUTH.adminDeleteChallenge(parseInt(b.getAttribute('data-del'), 10)).then(load).catch(function (err) { alert(err.message || '삭제 실패'); });
        });
        $form.addEventListener('submit', function (e) {
            e.preventDefault();
            var $m = root.querySelector('#cbt-ch-bmsg'), $n = root.querySelector('#cbt-ch-bnick'), $e = root.querySelector('#cbt-ch-berr'), $b = root.querySelector('#cbt-ch-bbtn');
            var m = $m.value.replace(/\s+/g, ' ').trim(), n = $n.value.replace(/\s+/g, ' ').trim();
            if (m.length < 2) { $e.textContent = '한줄평을 2자 이상 적어 주세요.'; return; }
            if (!n) { $e.textContent = '닉네임을 입력해 주세요.'; return; }
            $e.textContent = ''; $b.disabled = true;
            submit(n, m).then(function () { $m.value = ''; $b.disabled = false; $form.classList.add('hidden'); toast('한줄평이 등록되었습니다!'); load(); })
                .catch(function (err) { $e.textContent = err.message || '등록 실패'; $b.disabled = false; });
        });
        load();
    }

    /* ─── 초기화 ─── */
    var boardBound = false;
    function init() {
        if (shouldGate()) openGate();
        renderBoard();
        if (!boardBound) { boardBound = true; window.addEventListener('cbt-auth', function () { renderBoard(); }); }   // 로그인/로그아웃 시 운영자 버튼·닉네임 갱신
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

    window.CBT_CHALLENGE = { open: openGate, post: submit, examples: latestExamples, list: function (n) { return rpc('list_challenges', { p_limit: n || 50 }); } };
})();
