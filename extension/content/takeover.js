/* CzzPortable — 네이티브 치지직 플레이어 교체 (MAIN world, document_idle, hls.js 필요)
 *
 * 라이브 페이지(chzzk.naver.com/live/{id})에서 네이티브 영상 영역을 광고 없는
 * 자체 hls.js 플레이어로 덮는다. live-detail의 HLS 마스터를 CDN에서 직접 받아
 * 재생하므로 광고 SDK가 로드되지 않고(=광고 없음), 비로그인 1080p가 나온다.
 * 채팅/페이지 UI는 그대로 유지된다. 우하단 토글로 네이티브와 전환 가능.
 *
 * MAIN world에서 도는 이유:
 *  - MSE(blob URL)를 페이지 origin에서 만들어 붙이므로 격리월드 blob 파티션 문제 회피
 *  - fetch가 페이지 origin(chzzk)이라 API Origin 검사(403) 없이 통과
 */
(() => {
  'use strict';
  if (window.__czzTakeoverLoaded) return;
  window.__czzTakeoverLoaded = true;

  const Hls = window.Hls;
  const API = 'https://api.chzzk.naver.com';
  const LS = 'czzTakeoverEnabled';
  const log = (...a) => console.log('[CzzPortable]', ...a);
  const hlsOk = !!(Hls && Hls.isSupported && Hls.isSupported());
  if (!hlsOk) log('hls.js를 사용할 수 없습니다 — 광고차단 플레이어(교체)는 비활성화됩니다. 기본 UI는 정상 동작합니다.');

  const st = {
    mountedFor: null, hls: null, video: null, wrap: null, box: null, nat: null,
    natStop: null, poll: null, info: null, reinit: null, mounting: false, gen: 0,
  };

  // 기본값 OFF: 치지직 기본 UI를 그대로 쓴다. 사용자가 토글로 켜야 우리 플레이어로 교체.
  const enabled = () => { try { return localStorage.getItem(LS) === '1'; } catch (e) { return false; } };
  const setEnabled = (v) => { try { localStorage.setItem(LS, v ? '1' : '0'); } catch (e) {} };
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
      return chosen ? chosen.path : null;
    } catch (e) { return null; }
  }

  // 우리 오버레이 video를 제외한, 페이지의 네이티브 <video>만 반환.
  function nativeVideo() {
    const list = document.querySelectorAll('video');
    for (const v of list) { if (!v.closest('#czz-takeover')) return v; }
    return null;
  }

  // 네이티브 <video>와, 컨트롤까지 포함하는 플레이어 박스를 찾는다.
  function findBox() {
    const v = nativeVideo();
    if (!v) return null;
    let el = v, box = v.parentElement;
    for (let i = 0; i < 6 && el; i++) {
      const cls = (el.className && el.className.toString) ? el.className.toString() : '';
      if (/player|pzp|video/i.test(cls)) box = el;
      el = el.parentElement;
    }
    return { v, box: box || v.parentElement };
  }
  // 네이티브 영상 무력화: 음소거 + 정지 유지(광고/소리 차단)
  function neutralize(v) {
    const stop = () => { try { v.muted = true; if (!v.paused) v.pause(); } catch (e) {} };
    stop();
    v.addEventListener('play', stop);
    st.natStop = stop;
  }

  function levelLabel(l) { const f = l.frameRate ? Math.round(l.frameRate) : 0; return l.height + 'p' + (f >= 48 ? f : ''); }
  function setMaxLevel(hls) {
    if (!hls.levels || !hls.levels.length) return;
    let b = 0;
    hls.levels.forEach((l, i) => {
      const B = hls.levels[b];
      if (l.height > B.height || (l.height === B.height && (l.frameRate || 0) > (B.frameRate || 0))) b = i;
    });
    hls.currentLevel = b;
  }
  function buildSelect(hls, sel) {
    sel.innerHTML = '';
    const auto = document.createElement('option'); auto.value = 'auto'; auto.textContent = '자동'; sel.appendChild(auto);
    hls.levels.map((l, i) => ({ l, i }))
      .sort((a, b) => (b.l.height - a.l.height) || ((b.l.frameRate || 0) - (a.l.frameRate || 0)))
      .forEach(({ l, i }) => { const o = document.createElement('option'); o.value = String(i); o.textContent = levelLabel(l); sel.appendChild(o); });
    sel.onchange = () => { hls.currentLevel = sel.value === 'auto' ? -1 : Number(sel.value); };
  }
  function syncSelect(hls, sel) { sel.value = hls.autoLevelEnabled ? 'auto' : String(hls.currentLevel); if (sel.selectedIndex < 0) sel.value = 'auto'; }

  function styleControl(el) {
    el.style.cssText = 'background:rgba(18,20,26,.88);color:#e8eaf0;border:1px solid #2a2f3a;border-radius:8px;padding:5px 9px;font:12px/1.2 "Segoe UI",sans-serif;cursor:pointer;';
  }
  function showMsg(wrap, text) {
    let m = wrap.querySelector('.czz-msg');
    if (!m) {
      m = document.createElement('div'); m.className = 'czz-msg';
      m.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#e8eaf0;font:14px/1.6 "Segoe UI",sans-serif;text-align:center;white-space:pre-line;padding:24px;background:rgba(0,0,0,.55);';
      wrap.appendChild(m);
    }
    m.textContent = text;
  }
  function clearMsg(wrap) { const m = wrap.querySelector('.czz-msg'); if (m) m.remove(); }
  function playSafe(v) { v.play().then(() => {}).catch(() => { v.muted = true; v.play().catch(() => {}); }); }

  function teardown() {
    st.gen++; // 진행 중인 mount() 무효화
    clearInterval(st.poll); clearInterval(st.info); clearTimeout(st.reinit);
    st.poll = st.info = st.reinit = null;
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
    st.nat = f.v; st.box = f.box; st.mountedFor = id;
    neutralize(f.v);
    if (getComputedStyle(f.box).position === 'static') f.box.style.position = 'relative';

    const wrap = document.createElement('div');
    wrap.id = 'czz-takeover';
    wrap.style.cssText = 'position:absolute;inset:0;z-index:2147483000;background:#000;display:flex;';
    const video = document.createElement('video');
    video.setAttribute('playsinline', '');
    video.controls = true;
    video.style.cssText = 'width:100%;height:100%;background:#000;';
    wrap.appendChild(video);

    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;top:10px;right:10px;z-index:2;display:flex;gap:6px;';
    const sel = document.createElement('select'); sel.title = '화질'; styleControl(sel);
    bar.appendChild(sel);
    wrap.appendChild(bar);

    f.box.appendChild(wrap);
    st.wrap = wrap; st.video = video;
    showMsg(wrap, '불러오는 중…');

    let detail;
    try { detail = await fetchDetail(id); }
    catch (e) { if (st.gen === gen) showMsg(wrap, '방송 정보를 불러오지 못했습니다.\n' + e.message); return true; }
    if (st.gen !== gen) return true; // 그 사이 이동/재마운트 → 이 mount는 폐기
    const c = (detail && detail.content) || {};

    if (c.status !== 'OPEN') {
      showMsg(wrap, '현재 방송 중이 아닙니다.');
      st.reinit = setTimeout(() => { if (channelId() === id) { teardown(); tick(); } }, 20000);
      return true;
    }
    const url = masterUrl(c.livePlaybackJson, false);
    if (!url) {
      showMsg(wrap, c.adult
        ? '연령 제한(19+) 방송입니다.\n네이버 로그인(성인인증) 후 새로고침하세요.'
        : '재생 가능한 스트림을 찾지 못했습니다.');
      return true;
    }

    clearMsg(wrap);
    const hls = new Hls({ enableWorker: true, capLevelToPlayerSize: false, backBufferLength: 60 });
    st.hls = hls;
    hls.on(Hls.Events.MANIFEST_PARSED, () => { buildSelect(hls, sel); setMaxLevel(hls); syncSelect(hls, sel); playSafe(video); });
    hls.on(Hls.Events.LEVEL_SWITCHED, () => syncSelect(hls, sel));
    hls.on(Hls.Events.ERROR, (evt, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      clearTimeout(st.reinit);
      st.reinit = setTimeout(() => { if (channelId() === id) { teardown(); tick(); } }, 3000);
    });
    hls.loadSource(url);
    hls.attachMedia(video);

    // 방송 종료/토큰 상황 감지용 주기 조회
    st.info = setInterval(async () => {
      try {
        const d = await fetchDetail(id);
        if (((d && d.content) || {}).status !== 'OPEN') { teardown(); tick(); }
      } catch (e) { /* 일시적 실패 무시 */ }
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

  // ── 우하단 토글 버튼 ──
  function syncToggle(id) {
    let b = document.getElementById('czz-toggle');
    if (!id) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('button');
      b.id = 'czz-toggle';
      b.type = 'button';
      b.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483600;border:0;border-radius:20px;padding:8px 13px;font:700 12px/1 "Segoe UI",sans-serif;cursor:pointer;box-shadow:0 3px 10px rgba(0,0,0,.4);opacity:.9;';
      b.onclick = () => { setEnabled(!enabled()); location.reload(); };
      document.documentElement.appendChild(b);
    }
    const on = enabled();
    b.textContent = on ? '⚡ 광고차단 켜짐 (클릭: 기본 UI)' : '치지직 기본 UI (클릭: 광고차단)';
    b.style.background = on ? '#00ffa3' : '#3a4150';
    b.style.color = on ? '#04110b' : '#e8eaf0';
  }

  // 기본 UI 모드에서 '광고 건너뛰기/SKIP' 버튼이 뜨면 자동 클릭한다.
  // (네트워크 차단이 아니라 사용자 클릭과 동일 → 안티-애드블록을 유발하지 않음)
  function trySkipAd() {
    try {
      const nodes = document.querySelectorAll('button, [role="button"], a');
      for (const b of nodes) {
        if (!b.offsetParent) continue; // 화면에 보이는 것만
        const label = ((b.innerText || b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
        if (!label || label.length > 24) continue;
        const low = label.toLowerCase();
        if (low.includes('skip') || label.includes('건너뛰기') || label.includes('스킵')) b.click();
      }
    } catch (e) { /* 무시 */ }
  }

  // ── 메인 루프: SPA 라우팅 + 오버레이 생존 감시 ──
  function tick() {
    const id = channelId();
    syncToggle(id);
    if (!id) { if (st.mountedFor) teardown(); return; }
    if (!enabled() || !hlsOk) {             // 기본 UI 모드: 교체하지 않고, 광고 스킵 버튼만 자동 클릭
      if (st.mountedFor) teardown();
      trySkipAd();
      return;
    }
    const overlayAlive = st.mountedFor === id && document.getElementById('czz-takeover');
    if (overlayAlive) {
      // 네이티브 video가 리렌더로 교체됐으면 새 요소를 다시 무력화(소리/광고 새는 것 방지)
      const v = nativeVideo();
      if (v && v !== st.nat) { neutralize(v); st.nat = v; }
      return;
    }
    if (st.mountedFor && st.mountedFor !== id) teardown();       // 다른 방송으로 이동
    else if (st.mountedFor === id) teardown();                    // 오버레이가 제거됨(리렌더) → 재마운트
    startMount(id);
  }

  setInterval(tick, 1000);
  tick();
})();
