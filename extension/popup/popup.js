'use strict';
const REPO = 'ysh4267/CzzPortable';
const HOST = 'com.czzportable.updater';
const $ = (id) => document.getElementById(id);

const cur = chrome.runtime.getManifest().version;
$('cur').textContent = 'v' + cur;

function status(msg, cls) {
  const el = $('status');
  el.textContent = msg || '';
  el.className = cls || '';
}
function cmpVer(a, b) { // a<b => -1
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1; }
  return 0;
}

let latestTag = null;
const CHECK_TTL = 5 * 60 * 1000; // 최신버전 조회는 5분에 한 번만

function applyLatest(tag) {
  latestTag = tag;
  $('latest').textContent = 'v' + tag;
  const btn = $('btn-update');
  btn.disabled = false;
  if (tag && cmpVer(cur, tag) < 0) {
    btn.textContent = `⬇ v${tag}로 업데이트`;
    status(`새 버전 v${tag}가 있습니다.`, 'ok');
  } else {
    btn.textContent = '최신 상태 · 다시 받기';
    status('이미 최신 버전입니다.');
  }
}

async function checkLatest() {
  let cached = null;
  try { cached = (await chrome.storage.local.get('latestCheck')).latestCheck; } catch (e) {}
  const now = Date.now();
  if (cached && cached.tag && (now - cached.at) < CHECK_TTL) { applyLatest(cached.tag); return; }
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const tag = (d.tag_name || '').replace(/^v/, '');
    try { await chrome.storage.local.set({ latestCheck: { tag, at: now } }); } catch (e) {}
    applyLatest(tag);
  } catch (e) {
    if (cached && cached.tag) { applyLatest(cached.tag); return; } // 실패 시 캐시라도 사용
    $('latest').textContent = '확인 실패';
    $('btn-update').disabled = false;
    $('btn-update').textContent = '지금 업데이트';
    status('최신 버전 확인 실패: ' + e.message);
  }
}

function runUpdate() {
  status('업데이트 중… (최신 버전 받는 중)', '');
  $('btn-update').disabled = true;
  let done = false;
  let port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    status('업데이트 프로그램에 연결할 수 없습니다.\n먼저 updater/install-updater.bat 을 더블클릭해 주세요.', 'err');
    $('btn-update').disabled = false;
    return;
  }
  const timeout = setTimeout(() => {
    if (done) return;
    done = true;
    try { port.disconnect(); } catch (e) {}
    status('업데이트가 시간 내에 끝나지 않았습니다. 잠시 후 다시 시도해 주세요.', 'err');
    $('btn-update').disabled = false;
  }, 90000);
  port.onMessage.addListener((msg) => {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    if (msg && msg.ok) {
      const changed = msg.updated !== false;
      status((changed ? '업데이트 완료. ' : '이미 최신. ') + '재적용 중…', 'ok');
      setTimeout(() => chrome.runtime.reload(), 900);
    } else {
      status('업데이트 실패:\n' + ((msg && msg.error) || '알 수 없는 오류'), 'err');
      $('btn-update').disabled = false;
    }
  });
  port.onDisconnect.addListener(() => {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    const err = chrome.runtime.lastError && chrome.runtime.lastError.message;
    status('업데이트 프로그램 연결이 끊겼습니다.\n먼저 updater/install-updater.bat 을 더블클릭해 등록했는지 확인해 주세요.\n' + (err || ''), 'err');
    $('btn-update').disabled = false;
  });
  port.postMessage({ cmd: 'pull' });
}

$('btn-update').addEventListener('click', runUpdate);
$('btn-player').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('player/player.html') });
});
$('btn-repo').addEventListener('click', () => {
  chrome.tabs.create({ url: `https://github.com/${REPO}` });
});

// 원클릭 업데이트 설정(네이티브 호스트 등록) 여부를 부작용 없는 ping으로 감지
function showSetup() { $('setup').hidden = false; }
function hideSetup() { $('setup').hidden = true; }
function checkSetup() {
  let port, answered = false;
  const done = (needSetup) => {
    if (answered) return;
    answered = true;
    try { port && port.disconnect(); } catch (e) {}
    needSetup ? showSetup() : hideSetup();
  };
  try { port = chrome.runtime.connectNative(HOST); }
  catch (e) { showSetup(); return; }
  const timer = setTimeout(() => done(true), 3000);
  port.onMessage.addListener((m) => { clearTimeout(timer); done(!(m && m.ok)); });
  port.onDisconnect.addListener(() => { clearTimeout(timer); done(true); });
  try { port.postMessage({ cmd: 'ping' }); } catch (e) { clearTimeout(timer); done(true); }
}

checkLatest();
checkSetup();
