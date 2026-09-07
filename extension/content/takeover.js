/* CzzPortable — 네이티브 치지직 플레이어 교체 (MAIN world, document_idle, hls.js 필요)
 *
 * 라이브 페이지에서 네이티브 영상 영역을, 광고 없는 자체 hls.js 플레이어로 덮는다.
 * 자체 컨트롤바(재생/볼륨/실시간/화질/라디오/선명/PIP/전체화면 + CzzPortable 토글)와 우상단 채팅 열기/닫기 버튼을 제공.
 * 볼륨·음소거·채팅 열림 상태는 localStorage에 기억한다.
 * 극장 모드(T): 헤더/사이드바를 숨기고 채팅 영역만 화면 위부터 남긴 채 브라우저 뷰포트 나머지를 영상이 덮는다. 재생은 최대한 실시간 지점에서 시작한다.
 * live-detail의 HLS 마스터를 CDN에서 직접 받아 재생하므로 광고 SDK가 없고 비로그인 1080p가 나온다.
 * 기본값은 OFF(치지직 기본 UI 유지) — 우하단 버튼/바 토글로 전환. 상태는 localStorage에 기억.
 */
(() => {
  'use strict';
  if (window.__czzTakeoverLoaded) return;
  window.__czzTakeoverLoaded = true;

  const Hls = window.Hls;
  const API = 'https://api.chzzk.naver.com';
  const LS = 'czzTakeoverEnabled';
  const LS_VOL = 'czzVolume';       // 0~1
  const LS_MUTE = 'czzMuted';       // '1' | '0'
  const LS_CHAT = 'czzChatClosed';  // '1' = 채팅 닫힘
  const LS_LL = 'czzLowLatency';    // '0' = 저지연(LL-HLS) 끔 (기본 켬)
  const log = (...a) => console.log('[CzzPortable]', ...a);
  const hlsOk = !!(Hls && Hls.isSupported && Hls.isSupported());
  if (!hlsOk) log('hls.js를 사용할 수 없습니다 — 광고차단 플레이어(교체)는 비활성화됩니다. 기본 UI는 정상 동작합니다.');

  const st = {
    mountedFor: null, hls: null, video: null, wrap: null, box: null, nat: null,
    natStop: null, poll: null, info: null, reinit: null, ui: null, mounting: false, gen: 0,
  };

  const enabled = () => { try { return localStorage.getItem(LS) === '1'; } catch (e) { return false; } };
  const setEnabled = (v) => { try { localStorage.setItem(LS, v ? '1' : '0'); } catch (e) {} };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const savedVolume = () => { const raw = lsGet(LS_VOL); const n = Number(raw); return raw !== null && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1; };
  const savedMuted = () => lsGet(LS_MUTE) === '1';
  const lowLatency = () => lsGet(LS_LL) !== '0';
  const saveVolume = (video) => { lsSet(LS_VOL, String(Math.round(video.volume * 100) / 100)); lsSet(LS_MUTE, video.muted ? '1' : '0'); };

  // ── 채팅(#aside-chatting) 열기/닫기 ──
  // 치지직 라이브 레이아웃은 main(flex:1) + aside 353px 이므로 aside만 숨기면 플레이어가 자동으로 넓어진다.
  const chatAside = () => document.getElementById('aside-chatting');
  const chatVisible = () => { const a = chatAside(); return !!a && getComputedStyle(a).display !== 'none'; };
  function applyChatPref() {
    const closed = lsGet(LS_CHAT) === '1';
    document.documentElement.classList.toggle('czz-nochat', closed);
    if (closed) document.documentElement.classList.remove('czz-forcechat');
  }
  function nativeChatExpandBtn() {
    for (const b of document.querySelectorAll('button[aria-label], button[title]')) {
      if (b.closest('#aside-chatting') || b.closest('#czz-takeover')) continue;
      const t = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
      if (t.includes('고정 메시지')) continue;
      if (/채팅/.test(t) && /(펼치|열기|보기|켜기)/.test(t)) return b;
    }
    return null;
  }
  function toggleChat() {
    const html = document.documentElement;
    if (chatVisible()) {
      html.classList.add('czz-nochat'); html.classList.remove('czz-forcechat');
      lsSet(LS_CHAT, '1');
      return false;
    }
    lsSet(LS_CHAT, '0');
    if (html.classList.contains('czz-nochat')) { html.classList.remove('czz-nochat'); return true; }
    // 우리가 아니라 치지직 자체 '채팅 접기'로 접힌 경우: 네이티브 펼치기 버튼(오버레이 아래)을 눌러주고, 없으면 강제 표시
    const nb = nativeChatExpandBtn();
    if (nb) { try { nb.click(); } catch (e) {} }
    else html.classList.add('czz-forcechat');
    return true;
  }

  // ── 극장 모드: 오버레이를 position:fixed로 띄워 채팅(#aside-chatting)만 남기고 뷰포트를 덮는다 ──
  const theaterOn = () => document.documentElement.classList.contains('czz-theater');
  function layoutTheater() {
    const wrap = st.wrap; if (!wrap) return;
    if (!theaterOn()) { wrap.style.left = wrap.style.right = ''; return; }
    const vw = window.innerWidth;
    let left = 0, right = 0;
    const a = chatAside();
    if (a && getComputedStyle(a).display !== 'none') {
      const r = a.getBoundingClientRect();
      if (r.width > 0) {
        if (r.left + r.width / 2 > vw / 2) right = Math.max(0, Math.round(vw - r.left)); // 채팅이 오른쪽
        else left = Math.max(0, Math.round(r.right));                                  // 채팅이 왼쪽
      }
    }
    wrap.style.left = left + 'px'; wrap.style.right = right + 'px';
  }
  function setTheater(on) {
    document.documentElement.classList.toggle('czz-theater', on);
    const wrap = st.wrap;
    if (wrap) {
      wrap.classList.toggle('czz-theater-on', on);
      // 치지직 레이아웃 조상에 transform이 있어 position:fixed가 뷰포트 기준이 안 됨 → 극장 중엔 body 직속으로 옮긴다.
      // (같은 태스크 안에서 바로 다시 붙이므로 video 재생은 끊기지 않는다)
      if (on && wrap.parentElement !== document.body) document.body.appendChild(wrap);
      else if (!on && st.box && wrap.parentElement !== st.box) st.box.appendChild(wrap);
    }
    if (on) { try { window.scrollTo(0, 0); } catch (e) {} }
    layoutTheater();
  }
  window.addEventListener('resize', layoutTheater);

  const channelId = () => { const m = /^\/live\/([0-9a-f]{32})/.exec(location.pathname); return m ? m[1] : null; };

  async function fetchDetail(id) {
    const r = await fetch(`${API}/service/v2/channels/${id}/live-detail`, { credentials: 'include' });
    if (!r.ok) throw new Error('live-detail HTTP ' + r.status);
    return r.json();
  }
  function masterUrl(playbackJson, wantLL) {
    try {
      const pb = JSON.parse(playbackJson);
      const md = pb.media || [];
      const hls = md.find((m) => m.mediaId === 'HLS');
      const ll = md.find((m) => m.mediaId === 'LLHLS');
      const chosen = (wantLL && ll) || hls || ll;
      return chosen ? { path: chosen.path, ll: chosen === ll } : null;
    } catch (e) { return null; }
  }

  function nativeVideo() {
    const list = document.querySelectorAll('video');
    for (const v of list) { if (!v.closest('#czz-takeover')) return v; }
    return null;
  }
  // 치지직은 안정적인 ID(#live_player_layout / #player_layout)를 노출한다.
  function playerBox() {
    return document.getElementById('live_player_layout') || document.getElementById('player_layout') || null;
  }
  function findBox() {
    const v = nativeVideo();
    if (!v) return null;
    let box = playerBox();
    if (!box) {
      let el = v; box = v.parentElement;
      for (let i = 0; i < 6 && el; i++) {
        const cls = (el.className && el.className.toString) ? el.className.toString() : '';
        if (/player|pzp|video/i.test(cls)) box = el;
        el = el.parentElement;
      }
    }
    return { v, box: box || v.parentElement };
  }
  function neutralize(v) {
    const stop = () => { try { v.muted = true; if (!v.paused) v.pause(); } catch (e) {} };
    stop();
    v.addEventListener('play', stop);
    st.natStop = stop;
  }

  function levelLabel(l) { const f = l.frameRate ? Math.round(l.frameRate) : 0; return l.height + 'p' + (f >= 48 ? f : ''); }
  function setMaxLevel(hls) {
    if (!hls.levels || !hls.levels.length) return -1;
    let b = 0;
    hls.levels.forEach((l, i) => {
      const B = hls.levels[b];
      if (l.height > B.height || (l.height === B.height && (l.frameRate || 0) > (B.frameRate || 0))) b = i;
    });
    hls.currentLevel = b;
    return b;
  }

  function injectStyles() {
    if (document.getElementById('czz-style')) return;
    const s = document.createElement('style');
    s.id = 'czz-style';
    s.textContent = `
#czz-takeover { position:absolute; inset:0; z-index:2147483000; background:#000; }
/* 극장 모드: 뷰포트 고정 + 채팅 폭만큼 left/right를 JS(layoutTheater)가 채움 */
#czz-takeover.czz-theater-on { position:fixed; top:0; bottom:0; z-index:2147483400; }
html.czz-theater { overflow:hidden !important; }
/* 극장 모드: 헤더/왼쪽 사이드바를 레이아웃에서 제거해 채팅 컬럼이 화면 맨 위(0px)부터 전체 높이로 붙게 함 */
html.czz-theater #header, html.czz-theater #sidebar { display:none !important; }
html.czz-theater #layout-body { padding:0 !important; margin:0 !important; min-height:100vh !important; }
html.czz-theater #layout-body > section { height:100vh !important; transform:none !important; top:0 !important; }
html.czz-theater #aside-chatting { height:100vh !important; }
/* 채팅 열기/닫기: aside만 숨기면 main(flex:1)이 자동으로 채움 */
html.czz-nochat #aside-chatting { display:none !important; }
html.czz-forcechat #aside-chatting { display:flex !important; }
#czz-takeover .czz-top { position:absolute; top:10px; right:10px; z-index:6; display:flex; gap:6px; transition:opacity .18s, transform .18s; font-family:"Segoe UI","Malgun Gothic",sans-serif; }
#czz-takeover.czz-hidebar .czz-top { opacity:0; transform:translateY(-8px); pointer-events:none; }
#czz-takeover .czz-top .czz-btn { background:rgba(0,0,0,.55); border:1px solid rgba(255,255,255,.18); border-radius:16px; height:30px; padding:0 11px; }
#czz-takeover .czz-top .czz-btn:hover { background:rgba(0,0,0,.75); }
#czz-takeover .czz-top .czz-btn svg { width:15px; height:15px; display:block; }
#czz-takeover video.czz-v { width:100%; height:100%; background:#000; display:block; }
#czz-takeover.czz-sharp video.czz-v { filter:contrast(1.06) saturate(1.08) brightness(1.02); }
#czz-takeover.czz-radio video.czz-v { visibility:hidden; }
#czz-takeover .czz-radio-cover { display:none; position:absolute; inset:0; align-items:center; justify-content:center; color:#8b93a7; font:600 15px "Segoe UI",sans-serif; gap:8px; }
#czz-takeover.czz-radio .czz-radio-cover { display:flex; }
#czz-takeover .czz-msg { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; color:#e8eaf0; font:14px/1.6 "Segoe UI",sans-serif; text-align:center; white-space:pre-line; padding:24px; background:rgba(0,0,0,.55); z-index:5; }
#czz-takeover .czz-bar { position:absolute; left:0; right:0; bottom:0; z-index:6; padding:0 10px 8px; background:linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,0)); transition:opacity .18s, transform .18s; font-family:"Segoe UI","Malgun Gothic",sans-serif; }
#czz-takeover.czz-hidebar .czz-bar { opacity:0; transform:translateY(8px); pointer-events:none; }
#czz-takeover .czz-seek { position:relative; height:14px; display:flex; align-items:center; cursor:pointer; }
#czz-takeover .czz-seek .czz-track { position:relative; width:100%; height:4px; border-radius:2px; background:rgba(255,255,255,.22); overflow:hidden; }
#czz-takeover .czz-seek .czz-buf { position:absolute; left:0; top:0; bottom:0; background:rgba(255,255,255,.32); width:0; }
#czz-takeover .czz-seek .czz-played { position:absolute; left:0; top:0; bottom:0; background:#00ffa3; width:0; }
#czz-takeover .czz-row { display:flex; align-items:center; gap:6px; height:38px; }
#czz-takeover .czz-row .sp { flex:1; }
#czz-takeover .czz-btn { background:transparent; border:0; color:#f2f4f8; cursor:pointer; height:32px; min-width:32px; padding:0 8px; border-radius:6px; font:600 13px/1 inherit; display:inline-flex; align-items:center; gap:5px; }
#czz-takeover .czz-btn:hover { background:rgba(255,255,255,.14); }
#czz-takeover .czz-btn.on { color:#00ffa3; }
#czz-takeover .czz-ic { font-size:16px; line-height:1; }
#czz-takeover .czz-vol { width:80px; accent-color:#00ffa3; cursor:pointer; }
#czz-takeover .czz-live { color:#ff5c5c; font-weight:700; }
#czz-takeover .czz-live .d { display:inline-block; width:8px; height:8px; border-radius:50%; background:#ff3b3b; margin-right:5px; }
#czz-takeover .czz-live.behind { color:#c9ced9; }
#czz-takeover .czz-live.behind .d { background:#8b93a7; }
#czz-takeover .czz-czz { background:#00ffa3; color:#04110b; font-weight:800; border-radius:16px; padding:0 12px; }
#czz-takeover .czz-czz:hover { filter:brightness(1.05); background:#00ffa3; }
#czz-takeover .czz-pop { position:absolute; right:8px; bottom:52px; z-index:7; min-width:180px; background:rgba(24,27,34,.97); border:1px solid #2f3646; border-radius:10px; padding:6px; box-shadow:0 8px 24px rgba(0,0,0,.5); }
#czz-takeover .czz-pop[hidden] { display:none; }
#czz-takeover .czz-pop .h { color:#8b93a7; font-size:11px; padding:6px 8px 3px; }
#czz-takeover .czz-pop .item { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 8px; border-radius:6px; color:#e8eaf0; font-size:13px; cursor:pointer; }
#czz-takeover .czz-pop .item:hover { background:rgba(255,255,255,.08); }
#czz-takeover .czz-pop .item.sel { color:#00ffa3; }
#czz-takeover .czz-pop .item .sw { width:34px; height:18px; border-radius:10px; background:#3a4150; position:relative; flex:none; }
#czz-takeover .czz-pop .item.on .sw { background:#00ffa3; }
#czz-takeover .czz-pop .item .sw::after { content:""; position:absolute; top:2px; left:2px; width:14px; height:14px; border-radius:50%; background:#fff; transition:left .15s; }
#czz-takeover .czz-pop .item.on .sw::after { left:18px; }
#czz-takeover .czz-pop hr { border:0; border-top:1px solid #2f3646; margin:5px 4px; }
`;
    (document.head || document.documentElement).appendChild(s);
  }

  function showMsg(wrap, text) {
    let m = wrap.querySelector('.czz-msg');
    if (!m) { m = document.createElement('div'); m.className = 'czz-msg'; wrap.appendChild(m); }
    m.textContent = text;
  }
  function clearMsg(wrap) { const m = wrap.querySelector('.czz-msg'); if (m) m.remove(); }
  function playSafe(v) { v.play().then(() => {}).catch(() => { v.muted = true; v.play().catch(() => {}); }); }

  // 컨트롤바 구성 + 이벤트 배선. update()를 반환해 주기 갱신에 쓴다.
  function buildBar(wrap, video, hls) {
    const bar = document.createElement('div');
    bar.className = 'czz-bar';
    bar.innerHTML = `
      <div class="czz-seek"><div class="czz-track"><div class="czz-buf"></div><div class="czz-played"></div></div></div>
      <div class="czz-row">
        <button class="czz-btn" data-a="play" title="재생/일시정지 (Space)"><span class="czz-ic">⏸</span></button>
        <button class="czz-btn" data-a="mute" title="음소거 (M)"><span class="czz-ic">🔊</span></button>
        <input class="czz-vol" data-a="vol" type="range" min="0" max="1" step="0.05" value="1" title="볼륨">
        <button class="czz-btn czz-live" data-a="live" title="실시간으로"><span class="d"></span>실시간</button>
        <span class="sp"></span>
        <button class="czz-btn" data-a="gear" title="설정(화질/선명/라디오)"><span class="czz-ic">⚙</span><span data-x="q">–</span></button>
        <button class="czz-btn" data-a="theater" title="극장 모드 (T)"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M16 4v16"/></svg></button>
        <button class="czz-btn" data-a="pip" title="PIP (P)"><span class="czz-ic">⧉</span></button>
        <button class="czz-btn" data-a="full" title="전체화면 (F)"><span class="czz-ic">⛶</span></button>
        <button class="czz-btn czz-czz" data-a="czz" title="치지직 기본 UI로 전환">치지직 기본</button>
      </div>
      <div class="czz-pop" data-x="pop" hidden></div>`;
    wrap.appendChild(bar);

    // 우상단: 채팅 열기/닫기
    const top = document.createElement('div');
    top.className = 'czz-top';
    top.innerHTML = `<button class="czz-btn" data-a="chat" title="채팅 열기/닫기 (C)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.2-4.2A8 8 0 1 1 21 12z"/></svg><span data-x="chat">채팅</span></button>`;
    wrap.appendChild(top);
    top.addEventListener('click', (e) => { if (e.target.closest('[data-a="chat"]')) { toggleChat(); update(); } });

    const q = (s) => bar.querySelector(s);
    const playBtn = q('[data-a="play"] .czz-ic');
    const muteBtn = q('[data-a="mute"] .czz-ic');
    const vol = q('[data-a="vol"]');
    const liveBtn = q('[data-a="live"]');
    const qLabel = q('[data-x="q"]');
    const chatLabel = top.querySelector('[data-x="chat"]');
    const chatBtn = top.querySelector('[data-a="chat"]');
    const theaterBtn = q('[data-a="theater"]');
    const jumpLive = () => {
      const lp = hls.liveSyncPosition;
      const sk = video.seekable;
      if (Number.isFinite(lp) && lp > 0) video.currentTime = lp;
      else if (sk && sk.length) video.currentTime = sk.end(sk.length - 1) - 0.5;
    };
    const sharpFilter = () => wrap.classList.contains('czz-sharp');
    const pop = q('[data-x="pop"]');
    let prevLevel = -1; // 라디오 모드 진입 전 화질

    // 팝업(설정) 렌더
    function renderPop() {
      const levels = (hls.levels || []).map((l, i) => ({ l, i })).sort((a, b) => (b.l.height - a.l.height) || ((b.l.frameRate || 0) - (a.l.frameRate || 0)));
      const cur = hls.autoLevelEnabled ? 'auto' : String(hls.currentLevel);
      let html = '<div class="h">해상도</div>';
      html += `<div class="item${cur === 'auto' ? ' sel' : ''}" data-lv="auto"><span>자동</span></div>`;
      for (const { l, i } of levels) html += `<div class="item${cur === String(i) ? ' sel' : ''}" data-lv="${i}"><span>${levelLabel(l)}</span></div>`;
      html += '<hr>';
      html += `<div class="item${wrap.classList.contains('czz-sharp') ? ' on' : ''}" data-t="sharp"><span>선명한 화면</span><span class="sw"></span></div>`;
      html += `<div class="item${wrap.classList.contains('czz-radio') ? ' on' : ''}" data-t="radio"><span>라디오 모드</span><span class="sw"></span></div>`;
      html += `<div class="item${lowLatency() ? ' on' : ''}" data-t="ll" title="끊기면 꺼 보세요 (일반 HLS로 전환)"><span>저지연 (LL-HLS)</span><span class="sw"></span></div>`;
      pop.innerHTML = html;
    }
    pop.addEventListener('click', (e) => {
      const it = e.target.closest('.item'); if (!it) return;
      if (it.dataset.lv !== undefined) {
        hls.currentLevel = it.dataset.lv === 'auto' ? -1 : Number(it.dataset.lv);
      } else if (it.dataset.t === 'sharp') {
        wrap.classList.toggle('czz-sharp');
      } else if (it.dataset.t === 'radio') {
        const on = !wrap.classList.contains('czz-radio');
        wrap.classList.toggle('czz-radio', on);
        if (on) { prevLevel = hls.currentLevel; let lo = 0; hls.levels.forEach((l, i) => { if (l.height < hls.levels[lo].height) lo = i; }); hls.currentLevel = lo; }
        else { hls.currentLevel = prevLevel; }
      } else if (it.dataset.t === 'll') {
        lsSet(LS_LL, lowLatency() ? '0' : '1');
        teardown(); tick();  // 스트림 소스가 바뀌므로 다시 마운트
        return;
      }
      renderPop();
    });

    // 액션 배선
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'play') { video.paused ? playSafe(video) : video.pause(); }
      else if (a === 'mute') { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 0.5; saveVolume(video); }
      else if (a === 'live') { jumpLive(); }
      else if (a === 'theater') { setTheater(!theaterOn()); update(); }
      else if (a === 'gear') { pop.hidden = !pop.hidden; if (!pop.hidden) renderPop(); }
      else if (a === 'pip') { try { document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture(); } catch (er) {} }
      else if (a === 'full') { try { document.fullscreenElement ? document.exitFullscreen() : wrap.requestFullscreen(); } catch (er) {} }
      else if (a === 'czz') { setEnabled(false); location.reload(); }
    });
    vol.addEventListener('input', () => { video.volume = Number(vol.value); video.muted = Number(vol.value) === 0; saveVolume(video); });
    q('.czz-seek').addEventListener('click', (e) => {
      const sk = video.seekable; if (!sk || !sk.length) return;
      const start = sk.start(0), end = sk.end(sk.length - 1);
      const r = q('.czz-seek').getBoundingClientRect();
      video.currentTime = start + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (end - start);
    });

    // 라디오 모드 커버
    const cover = document.createElement('div');
    cover.className = 'czz-radio-cover';
    cover.innerHTML = '<span class="czz-ic">📻</span> 라디오 모드 (소리만)';
    wrap.appendChild(cover);

    // 자동 숨김
    let hideT = null;
    const show = () => { wrap.classList.remove('czz-hidebar'); clearTimeout(hideT); if (!video.paused && pop.hidden) hideT = setTimeout(() => wrap.classList.add('czz-hidebar'), 2600); };
    wrap.addEventListener('mousemove', show);
    wrap.addEventListener('mouseleave', () => { if (!video.paused && pop.hidden) { clearTimeout(hideT); hideT = setTimeout(() => wrap.classList.add('czz-hidebar'), 700); } });
    show();

    // 키보드
    wrap.tabIndex = 0;
    // 치지직 자체 단축키(t=극장, m, f …)가 같이 먹지 않도록 window 캡처 단계에서 먼저 잡고 전파를 끊는다.
    // 대상: 포커스/이벤트 타깃이 자체 플레이어 안일 때만 (채팅 입력 중엔 무시).
    const onKey = (e) => {
      if (!wrap.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
      const t = e.target;
      const inWrap = (t && t.nodeType === 1 && wrap.contains(t)) || wrap.contains(document.activeElement);
      if (!inWrap || e.ctrlKey || e.altKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === ' ' || k === 'k') { video.paused ? playSafe(video) : video.pause(); }
      else if (k === 'm') { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 0.5; saveVolume(video); }
      else if (k === 'c') { toggleChat(); update(); }
      else if (k === 'f') { try { document.fullscreenElement ? document.exitFullscreen() : wrap.requestFullscreen(); } catch (er) {} }
      else if (k === 'p') { try { video.requestPictureInPicture(); } catch (er) {} }
      else if (k === 't') { setTheater(!theaterOn()); update(); }
      else if (k === 'escape' && theaterOn() && !document.fullscreenElement) { setTheater(false); update(); }
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);

    const buf = q('.czz-buf'), played = q('.czz-played');
    function update() {
      const cv = chatVisible();
      theaterBtn.classList.toggle('on', theaterOn());
      layoutTheater();
      chatLabel.textContent = cv ? '채팅 닫기' : '채팅 열기';
      chatBtn.classList.toggle('on', !cv);
      playBtn.textContent = video.paused ? '▶' : '⏸';
      muteBtn.textContent = video.muted || video.volume === 0 ? '🔇' : '🔊';
      if (document.activeElement !== vol) vol.value = video.muted ? 0 : video.volume;
      qLabel.textContent = hls.autoLevelEnabled ? '자동' : (hls.levels[hls.currentLevel] ? levelLabel(hls.levels[hls.currentLevel]) : '–');
      const sk = video.seekable;
      if (sk && sk.length) {
        const start = sk.start(0), end = sk.end(sk.length - 1), dur = Math.max(1, end - start);
        played.style.width = Math.max(0, Math.min(100, (video.currentTime - start) / dur * 100)) + '%';
        let be = 0; for (let i = 0; i < video.buffered.length; i++) { if (video.buffered.start(i) <= video.currentTime && video.currentTime <= video.buffered.end(i)) be = video.buffered.end(i); }
        buf.style.width = Math.max(0, Math.min(100, (be - start) / dur * 100)) + '%';
        liveBtn.classList.toggle('behind', (end - video.currentTime) > 5);
      }
    }
    return update;
  }

  function teardown() {
    st.gen++;
    document.documentElement.classList.remove('czz-nochat', 'czz-forcechat', 'czz-theater'); // 채팅/극장 레이아웃 원복
    clearInterval(st.poll); clearInterval(st.info); clearTimeout(st.reinit); clearInterval(st.ui);
    st.poll = st.info = st.reinit = st.ui = null;
    if (st.hls) { try { st.hls.destroy(); } catch (e) {} st.hls = null; }
    if (st.nat && st.natStop) st.nat.removeEventListener('play', st.natStop);
    if (st.wrap && st.wrap.parentElement) st.wrap.remove();
    st.wrap = st.video = st.box = st.nat = st.natStop = null;
    st.mountedFor = null; st.mounting = false;
  }

  async function mount(id) {
    const gen = ++st.gen;
    const f = findBox();
    if (!f) { log('네이티브 video 요소를 찾지 못함'); return false; }
    injectStyles();
    st.nat = f.v; st.box = f.box; st.mountedFor = id;
    neutralize(f.v);
    if (getComputedStyle(f.box).position === 'static') f.box.style.position = 'relative';

    const wrap = document.createElement('div');
    wrap.id = 'czz-takeover';
    const video = document.createElement('video');
    video.className = 'czz-v';
    video.setAttribute('playsinline', '');
    video.volume = savedVolume();
    video.muted = savedMuted();
    wrap.appendChild(video);
    applyChatPref();
    f.box.appendChild(wrap);
    st.wrap = wrap; st.video = video;
    showMsg(wrap, '불러오는 중…');

    let detail;
    try { detail = await fetchDetail(id); }
    catch (e) { if (st.gen === gen) showMsg(wrap, '방송 정보를 불러오지 못했습니다.\n' + e.message); return true; }
    if (st.gen !== gen) return true;
    const c = (detail && detail.content) || {};
    if (c.status !== 'OPEN') {
      showMsg(wrap, '현재 방송 중이 아닙니다.');
      st.reinit = setTimeout(() => { if (channelId() === id) { teardown(); tick(); } }, 20000);
      return true;
    }
    const pick = masterUrl(c.livePlaybackJson, lowLatency());
    const url = pick && pick.path;
    if (!url) {
      showMsg(wrap, c.adult
        ? '연령 제한(19+) 방송입니다.\n네이버 로그인(성인인증) 후 새로고침하세요.'
        : '재생 가능한 스트림을 찾지 못했습니다.');
      return true;
    }

    clearMsg(wrap);
    // 실시간에 최대한 가깝게 시작:
    //  - LL-HLS: 플레이리스트의 PART-HOLD-BACK(보통 수 초)을 그대로 쓰도록 liveSync*를 건드리지 않는다(지정하면 그 값이 hold-back을 덮어씀).
    //  - 일반 HLS: TARGETDURATION이 10초로 커서 세그먼트 개수 기준(liveSyncDurationCount)은 쓸모없음 → 초 단위(liveSyncDuration)로 지정.
    const ll = !!(pick && pick.ll);
    const hlsCfg = { enableWorker: true, capLevelToPlayerSize: false, backBufferLength: 60, lowLatencyMode: true, maxLiveSyncPlaybackRate: 1.1 };
    if (!ll) Object.assign(hlsCfg, { liveSyncDuration: 4, liveMaxLatencyDuration: 12 });
    const hls = new Hls(hlsCfg);
    st.hls = hls;
    const update = buildBar(wrap, video, hls);
    st.ui = setInterval(update, 500);
    hls.on(Hls.Events.MANIFEST_PARSED, () => { setMaxLevel(hls); playSafe(video); update(); });
    // 첫 재생 시작 시 한 번 더 실시간 지점으로: 초기 버퍼링 동안 밀린 만큼 따라잡는다
    video.addEventListener('playing', function onFirstPlaying() {
      video.removeEventListener('playing', onFirstPlaying);
      const lp = hls.liveSyncPosition;
      if (Number.isFinite(lp) && lp - video.currentTime > 1.5) video.currentTime = lp;
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, update);
    hls.on(Hls.Events.ERROR, (evt, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      clearTimeout(st.reinit);
      st.reinit = setTimeout(() => { if (channelId() === id) { teardown(); tick(); } }, 3000);
    });
    hls.loadSource(url);
    hls.attachMedia(video);

    st.info = setInterval(async () => {
      try {
        const d = await fetchDetail(id);
        if (((d && d.content) || {}).status !== 'OPEN') { teardown(); tick(); }
      } catch (e) {}
    }, 45000);
    return true;
  }

  function startMount(id) {
    if (st.mounting) return;
    st.mounting = true;
    let tries = 0;
    clearInterval(st.poll);
    st.poll = setInterval(() => {
      tries++;
      if (!enabled() || channelId() !== id) { clearInterval(st.poll); st.mounting = false; return; }
      if (nativeVideo()) {
        clearInterval(st.poll);
        mount(id).catch((e) => log('mount 오류', e)).finally(() => { st.mounting = false; });
      } else if (tries > 40) { clearInterval(st.poll); st.mounting = false; log('네이티브 video 대기 시간 초과'); }
    }, 500);
  }

  // ── 기본 UI 모드에서만 뜨는 '광고차단 켜기' 플로팅 버튼 ──
  function syncToggle(id) {
    let b = document.getElementById('czz-toggle');
    const show = !!id && !enabled();  // 자체 플레이어 모드에선 바 안의 토글을 쓰므로 숨김
    if (!show) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('button');
      b.id = 'czz-toggle';
      b.type = 'button';
      b.textContent = '⚡ CzzPortable 광고차단';
      b.title = '영상을 광고 없는 자체 플레이어로 교체';
      b.onclick = () => { setEnabled(true); location.reload(); };
    }
    // 채팅과 겹치지 않도록 플레이어 박스 안 우하단(네이티브 컨트롤 위)에 배치
    const host = playerBox();
    if (host) {
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      if (b.parentElement !== host) host.appendChild(b);
      b.style.cssText = 'position:absolute;right:14px;bottom:64px;z-index:60;border:0;border-radius:20px;padding:8px 13px;font:700 12px/1 "Segoe UI",sans-serif;cursor:pointer;box-shadow:0 3px 10px rgba(0,0,0,.4);background:#00ffa3;color:#04110b;opacity:.92;';
    } else {
      if (b.parentElement !== document.documentElement) document.documentElement.appendChild(b);
      b.style.cssText = 'position:fixed;right:16px;bottom:80px;z-index:2147483600;border:0;border-radius:20px;padding:9px 14px;font:700 12px/1 "Segoe UI",sans-serif;cursor:pointer;box-shadow:0 3px 10px rgba(0,0,0,.4);background:#00ffa3;color:#04110b;opacity:.92;';
    }
  }

  function trySkipAd() {
    try {
      const nodes = document.querySelectorAll('button, [role="button"], a');
      for (const b of nodes) {
        if (!b.offsetParent) continue;
        const label = ((b.innerText || b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
        if (!label || label.length > 24) continue;
        const low = label.toLowerCase();
        if (low.includes('skip') || label.includes('건너뛰기') || label.includes('스킵')) b.click();
      }
    } catch (e) {}
  }

  function tick() {
    const id = channelId();
    syncToggle(id);
    if (!id) { if (st.mountedFor) teardown(); return; }
    if (!enabled() || !hlsOk) { if (st.mountedFor) teardown(); trySkipAd(); return; }
    const overlayAlive = st.mountedFor === id && document.getElementById('czz-takeover');
    if (overlayAlive) {
      const v = nativeVideo();
      if (v && v !== st.nat) { neutralize(v); st.nat = v; }
      return;
    }
    if (st.mountedFor && st.mountedFor !== id) teardown();
    else if (st.mountedFor === id) teardown();
    startMount(id);
  }

  setInterval(tick, 1000);
  tick();
})();
