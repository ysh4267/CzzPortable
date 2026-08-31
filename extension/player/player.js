/* CzzPortable 자체 플레이어
 * - 치지직 API(live-detail)에서 HLS 마스터 플레이리스트를 직접 받아 hls.js로 재생
 * - P2P(그리드) 미사용, 광고 로직 없음, 비로그인 1080p 재생
 * - 로그인돼 있으면 쿠키가 함께 전송되므로(성인인증 등) 그대로 활용됨
 */
'use strict';

const API = 'https://api.chzzk.naver.com';
const $ = (id) => document.getElementById(id);

const ui = {
  topInfo: $('chinfo'), avatar: $('ch-avatar'), title: $('ch-title'),
  name: $('ch-name'), category: $('ch-category'), viewers: $('ch-viewers'), uptime: $('ch-uptime'),
  controls: $('controls'), quality: $('quality'), llToggle: $('ll-toggle'),
  btnStats: $('btn-stats'), btnPip: $('btn-pip'), btnChat: $('btn-chat'), btnFs: $('btn-fs'),
  watch: $('watch'), stage: $('stage'), video: $('video'),
  overlay: $('overlay'), overlayText: $('overlay-text'), overlayBtn: $('overlay-btn'),
  stats: $('stats'), chatpane: $('chatpane'), chatframe: $('chatframe'),
  landing: $('landing'), openform: $('openform'), chanInput: $('chan-input'),
  recentWrap: $('recent-wrap'), recent: $('recent'), popular: $('popular'),
};

const state = {
  channelId: null,
  hls: null,
  detail: null,
  chatLoaded: false,
  uptimeTimer: null,
  infoTimer: null,
  statsTimer: null,
  reinitTimer: null,
  offlinePollTimer: null,
  settings: {
    quality: 'max',      // 'max' | 'auto' | 숫자(height)
    lowLatency: false,
    chatVisible: true,
    statsVisible: false,
    volume: 1,
    muted: false,
  },
};

/* ── 설정 저장/불러오기 ── */
async function loadSettings() {
  try {
    const got = await chrome.storage.local.get('settings');
    if (got && got.settings) Object.assign(state.settings, got.settings);
  } catch (e) { /* storage 실패해도 기본값으로 진행 */ }
}
function saveSettings() {
  try { chrome.storage.local.set({ settings: state.settings }); } catch (e) {}
}

/* ── API ── */
async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${url.split('?')[0]})`);
  return res.json();
}
const fetchLiveDetail = (ch) => fetchJson(`${API}/service/v2/channels/${ch}/live-detail`);
const fetchPopular = () => fetchJson(`${API}/service/v1/lives?size=12&sortType=POPULAR`);

function extractChannelId(text) {
  const m = /([0-9a-f]{32})/.exec((text || '').trim());
  return m ? m[1] : null;
}

/* ── 오버레이 ── */
function showOverlay(text, btnLabel, onBtn) {
  ui.overlayText.textContent = text;
  if (btnLabel) {
    ui.overlayBtn.textContent = btnLabel;
    ui.overlayBtn.hidden = false;
    ui.overlayBtn.onclick = onBtn;
  } else {
    ui.overlayBtn.hidden = true;
    ui.overlayBtn.onclick = null;
  }
  ui.overlay.hidden = false;
}
function hideOverlay() { ui.overlay.hidden = true; }

/* ── 재생 ── */
function pickMediaPath(playback, wantLL) {
  const media = (playback && playback.media) || [];
  const hls = media.find((m) => m.mediaId === 'HLS');
  const llhls = media.find((m) => m.mediaId === 'LLHLS');
  const chosen = (wantLL && llhls) || hls || llhls;
  return chosen ? chosen.path : null;
}

function destroyHls() {
  if (state.hls) { try { state.hls.destroy(); } catch (e) {} state.hls = null; }
}

function applyQualityPreference() {
  const hls = state.hls;
  if (!hls || !hls.levels || !hls.levels.length) return;
  const pref = state.settings.quality;
  if (pref === 'auto') { hls.currentLevel = -1; syncQualitySelect(); return; }
  let idx = -1;
  if (typeof pref === 'number') {
    idx = hls.levels.findIndex((l) => l.height === pref);
  }
  if (idx < 0) { // 'max' 또는 저장된 화질이 없으면 최고 화질
    let best = 0;
    hls.levels.forEach((l, i) => {
      const b = hls.levels[best];
      if (l.height > b.height || (l.height === b.height && (l.frameRate || 0) > (b.frameRate || 0))) best = i;
    });
    idx = best;
  }
  hls.currentLevel = idx;
  syncQualitySelect();
}

function levelLabel(l) {
  const fps = l.frameRate ? Math.round(l.frameRate) : 0;
  return `${l.height}p${fps >= 48 ? fps : ''}`;
}

function buildQualitySelect() {
  const hls = state.hls;
  ui.quality.innerHTML = '';
  const optAuto = new Option('자동', 'auto');
  ui.quality.add(optAuto);
  const order = hls.levels
    .map((l, i) => ({ l, i }))
    .sort((a, b) => (b.l.height - a.l.height) || ((b.l.frameRate || 0) - (a.l.frameRate || 0)));
  for (const { l, i } of order) ui.quality.add(new Option(levelLabel(l), String(i)));
  syncQualitySelect();
}

function syncQualitySelect() {
  const hls = state.hls;
  if (!hls) return;
  ui.quality.value = hls.autoLevelEnabled ? 'auto' : String(hls.currentLevel);
  if (ui.quality.selectedIndex < 0) ui.quality.value = 'auto';
}

function attachAndPlay(masterUrl) {
  destroyHls();
  const cfg = {
    enableWorker: true,
    capLevelToPlayerSize: false,
    backBufferLength: 60,
    lowLatencyMode: !!state.settings.lowLatency,
  };
  const hls = new Hls(cfg);
  state.hls = hls;

  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    buildQualitySelect();
    applyQualityPreference();
    tryPlay();
  });

  hls.on(Hls.Events.LEVEL_SWITCHED, syncQualitySelect);

  hls.on(Hls.Events.ERROR, (evt, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      // 네트워크/기타 치명 오류: 토큰 만료·방송 재시작 등 → 처음부터 다시
      scheduleReinit('스트림 연결이 끊어졌습니다. 다시 연결하는 중…');
    }
  });

  hls.loadSource(masterUrl);
  hls.attachMedia(ui.video);
}

function tryPlay() {
  ui.video.volume = state.settings.volume;
  ui.video.muted = state.settings.muted;
  ui.video.play().then(hideOverlay).catch(() => {
    // 자동재생 정책으로 소리있는 재생이 막히면 음소거로 시작
    ui.video.muted = true;
    ui.video.play().catch(() => {});
    showOverlay('', '🔇 클릭해서 소리 켜기', () => {
      ui.video.muted = false;
      state.settings.muted = false;
      saveSettings();
      hideOverlay();
    });
  });
}

function scheduleReinit(message) {
  if (state.reinitTimer) return;
  if (message) showOverlay(message);
  destroyHls();
  state.reinitTimer = setTimeout(() => {
    state.reinitTimer = null;
    startWatch(state.channelId, { silent: true });
  }, 3000);
}

/* ── 채널 정보 표시 ── */
function renderInfo(content) {
  const chan = content.channel || {};
  ui.avatar.src = chan.channelImageUrl || '';
  ui.title.textContent = content.liveTitle || '';
  ui.title.title = content.liveTitle || '';
  ui.name.textContent = chan.channelName || '';
  ui.category.textContent = content.liveCategoryValue || content.categoryValue || '기타';
  ui.viewers.textContent = `시청자 ${(content.concurrentUserCount || 0).toLocaleString()}명`;
  document.title = `${chan.channelName || '치지직'} — CzzPortable`;
  ui.topInfo.hidden = false;

  clearInterval(state.uptimeTimer);
  // openDate는 타임존 표기 없는 KST(UTC+9). 시청자 로컬 타임존과 무관하게 맞도록 +09:00 명시.
  const open = content.openDate ? new Date(content.openDate.replace(' ', 'T') + '+09:00') : null;
  const tick = () => {
    if (!open || isNaN(open)) { ui.uptime.textContent = ''; return; }
    let s = Math.max(0, Math.floor((Date.now() - open.getTime()) / 1000));
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60); s %= 60;
    ui.uptime.textContent = `${h ? h + '시간 ' : ''}${m}분 ${String(s).padStart(2, '0')}초`;
  };
  tick();
  state.uptimeTimer = setInterval(tick, 1000);
}

function saveRecent(content) {
  const chan = content.channel || {};
  if (!chan.channelId) return;
  chrome.storage.local.get('recent').then((got) => {
    let list = (got && got.recent) || [];
    list = list.filter((r) => r.id !== chan.channelId);
    list.unshift({ id: chan.channelId, name: chan.channelName || '', image: chan.channelImageUrl || '', at: Date.now() });
    chrome.storage.local.set({ recent: list.slice(0, 12) });
  }).catch(() => {});
}

/* ── 채팅 ── */
function updateChatPane() {
  const visible = state.settings.chatVisible;
  ui.chatpane.classList.toggle('hidden', !visible);
  ui.btnChat.classList.toggle('active', visible);
  if (visible && !state.chatLoaded && state.channelId) {
    ui.chatframe.src = `https://chzzk.naver.com/live/${state.channelId}/chat`;
    state.chatLoaded = true;
  }
}

/* ── 통계 ── */
function updateStatsPane() {
  const on = state.settings.statsVisible;
  ui.stats.hidden = !on;
  ui.btnStats.classList.toggle('active', on);
  clearInterval(state.statsTimer);
  if (!on) return;
  state.statsTimer = setInterval(() => {
    const hls = state.hls;
    const v = ui.video;
    if (!hls || !hls.levels || hls.currentLevel < 0) { ui.stats.textContent = '대기 중…'; return; }
    const lvl = hls.levels[hls.currentLevel];
    let buffered = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime && v.currentTime <= v.buffered.end(i)) {
        buffered = v.buffered.end(i) - v.currentTime;
        break;
      }
    }
    const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    const latency = Number.isFinite(hls.latency) ? `${hls.latency.toFixed(1)}s` : '-';
    const lines = [
      `화질     ${levelLabel(lvl)} (${(lvl.bitrate / 1e6).toFixed(1)} Mbps)${hls.autoLevelEnabled ? ' [자동]' : ''}`,
      `대역폭   ${(hls.bandwidthEstimate / 1e6).toFixed(1)} Mbps`,
      `버퍼     ${buffered.toFixed(1)}s`,
      `지연     ${latency}${state.settings.lowLatency ? ' (LL)' : ''}`,
      q ? `프레임   드롭 ${q.droppedVideoFrames}/${q.totalVideoFrames}` : '',
    ];
    ui.stats.textContent = lines.filter(Boolean).join('\n');
  }, 500);
}

/* ── 시청 시작 ── */
async function startWatch(channelId, opts = {}) {
  state.channelId = channelId;
  ui.landing.hidden = true;
  ui.watch.hidden = false;
  ui.controls.hidden = false;
  // 진입 시 보류 중인 타이머를 모두 취소 — 이 호출이 이전 상태를 대체한다.
  clearTimeout(state.offlinePollTimer);
  clearTimeout(state.reinitTimer);
  state.reinitTimer = null;
  clearInterval(state.infoTimer);
  if (!opts.silent) showOverlay('방송 정보를 불러오는 중…');

  let detail;
  try {
    detail = await fetchLiveDetail(channelId);
  } catch (e) {
    showOverlay(`방송 정보를 가져오지 못했습니다.\n${e.message}`, '다시 시도', () => startWatch(channelId));
    return;
  }
  const content = (detail && detail.content) || {};
  state.detail = content;
  renderInfo(content);
  updateChatPane();
  updateStatsPane();

  if (content.status !== 'OPEN') {
    destroyHls();
    showOverlay('현재 방송 중이 아닙니다.\n방송이 시작되면 자동으로 재생됩니다.');
    state.offlinePollTimer = setTimeout(() => startWatch(channelId, { silent: true }), 20000);
    return;
  }

  let playback = null;
  try { playback = content.livePlaybackJson ? JSON.parse(content.livePlaybackJson) : null; } catch (e) {}
  const masterUrl = pickMediaPath(playback, state.settings.lowLatency);

  if (!masterUrl) {
    destroyHls();
    if (content.adult) {
      showOverlay('연령 제한(19+) 방송입니다.\n이 브라우저에서 네이버에 로그인(성인인증 완료)되어 있어야 재생할 수 있습니다.\n로그인 후 다시 시도하세요.', '다시 시도', () => startWatch(channelId));
    } else {
      showOverlay('재생 가능한 스트림을 찾지 못했습니다.', '다시 시도', () => startWatch(channelId));
    }
    return;
  }

  saveRecent(content);
  hideOverlay();
  attachAndPlay(masterUrl);

  // 제목/시청자수 주기 갱신 + 방송 종료 감지
  clearInterval(state.infoTimer);
  state.infoTimer = setInterval(async () => {
    try {
      const d = await fetchLiveDetail(channelId);
      const c = (d && d.content) || {};
      if (c.status !== 'OPEN') {
        clearInterval(state.infoTimer);
        startWatch(channelId, { silent: true });
        return;
      }
      renderInfo(c);
    } catch (e) { /* 일시적 실패는 무시 */ }
  }, 45000);
}

/* ── 랜딩 ── */
function tile({ image, avatar, title, sub, live, onClick }) {
  const btn = document.createElement('button');
  btn.className = 'tile';
  btn.type = 'button';
  const thumb = document.createElement('img');
  thumb.className = 'thumb';
  thumb.loading = 'lazy';
  if (image) thumb.src = image;
  const body = document.createElement('div');
  body.className = 't-body';
  const av = document.createElement('img');
  av.className = 't-avatar';
  if (avatar) av.src = avatar;
  const txt = document.createElement('div');
  const t = document.createElement('div');
  t.className = 't-title';
  t.textContent = title;
  const s = document.createElement('div');
  s.className = 't-sub';
  if (live) {
    const liveEl = document.createElement('span');
    liveEl.className = 't-live';
    liveEl.textContent = 'LIVE ';
    s.appendChild(liveEl);
  }
  s.appendChild(document.createTextNode(sub));
  txt.append(t, s);
  body.append(av, txt);
  btn.append(thumb, body);
  btn.onclick = onClick;
  return btn;
}

async function renderLanding() {
  ui.landing.hidden = false;
  ui.watch.hidden = true;
  ui.controls.hidden = true;
  ui.topInfo.hidden = true;
  document.title = 'CzzPortable';

  chrome.storage.local.get('recent').then((got) => {
    const list = (got && got.recent) || [];
    if (!list.length) return;
    ui.recentWrap.hidden = false;
    ui.recent.innerHTML = '';
    for (const r of list) {
      ui.recent.appendChild(tile({
        image: '', avatar: r.image, title: r.name, sub: '바로 열기', live: false,
        onClick: () => { location.search = `?ch=${r.id}`; },
      }));
    }
  }).catch(() => {});

  try {
    const res = await fetchPopular();
    const data = ((res && res.content) || {}).data || [];
    ui.popular.innerHTML = '';
    for (const item of data) {
      const chan = item.channel || {};
      const thumb = (item.liveImageUrl || '').replace('{type}', '480') || item.defaultThumbnailImageUrl || '';
      ui.popular.appendChild(tile({
        image: thumb,
        avatar: chan.channelImageUrl,
        title: (item.adult ? '🔞 ' : '') + (item.liveTitle || ''),
        sub: `${chan.channelName} · ${(item.concurrentUserCount || 0).toLocaleString()}명 · ${item.liveCategoryValue || ''}`,
        live: true,
        onClick: () => { location.search = `?ch=${chan.channelId}`; },
      }));
    }
    if (!data.length) ui.popular.innerHTML = '<span class="muted">목록을 가져오지 못했습니다.</span>';
  } catch (e) {
    ui.popular.innerHTML = '<span class="muted">인기 라이브를 가져오지 못했습니다.</span>';
  }
}

/* ── 컨트롤 이벤트 ── */
ui.quality.addEventListener('change', () => {
  const v = ui.quality.value;
  if (!state.hls) return;
  if (v === 'auto') {
    state.settings.quality = 'auto';
    state.hls.currentLevel = -1;
  } else {
    const idx = Number(v);
    const lvl = state.hls.levels[idx];
    state.hls.currentLevel = idx;
    // 최고 화질을 골랐으면 '항상 최고 화질'로 기억
    const maxH = Math.max(...state.hls.levels.map((l) => l.height));
    state.settings.quality = lvl && lvl.height === maxH ? 'max' : (lvl ? lvl.height : 'max');
  }
  saveSettings();
});

ui.llToggle.addEventListener('change', () => {
  state.settings.lowLatency = ui.llToggle.checked;
  saveSettings();
  if (state.channelId) startWatch(state.channelId, { silent: true });
});

ui.btnChat.addEventListener('click', () => {
  state.settings.chatVisible = !state.settings.chatVisible;
  saveSettings();
  updateChatPane();
});

ui.btnStats.addEventListener('click', () => {
  state.settings.statsVisible = !state.settings.statsVisible;
  saveSettings();
  updateStatsPane();
});

ui.btnPip.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await ui.video.requestPictureInPicture();
  } catch (e) {}
});

ui.btnFs.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else ui.stage.requestFullscreen().catch(() => {});
});

ui.video.addEventListener('volumechange', () => {
  state.settings.volume = ui.video.volume;
  state.settings.muted = ui.video.muted;
  saveSettings();
});

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  switch (e.key.toLowerCase()) {
    case 'f': ui.btnFs.click(); break;
    case 'm': ui.video.muted = !ui.video.muted; break;
    case 't': ui.btnChat.click(); break;
    case 's': ui.btnStats.click(); break;
    case 'p': ui.btnPip.click(); break;
    default: return;
  }
  e.preventDefault();
});

ui.openform.addEventListener('submit', (e) => {
  e.preventDefault();
  const ch = extractChannelId(ui.chanInput.value);
  if (ch) location.search = `?ch=${ch}`;
  else ui.chanInput.select();
});

/* ── 시작 ── */
(async function main() {
  await loadSettings();
  ui.llToggle.checked = !!state.settings.lowLatency;
  const ch = extractChannelId(new URLSearchParams(location.search).get('ch') || '');
  if (ch) startWatch(ch);
  else renderLanding();
})();
