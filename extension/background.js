// CzzPortable service worker: 툴바 버튼/컨텐츠 스크립트에서 플레이어 탭을 연다.
const PLAYER = chrome.runtime.getURL('player/player.html');

function extractChannelId(url) {
  const m = /chzzk\.naver\.com\/(?:live\/|video\/)?([0-9a-f]{32})/.exec(url || '');
  return m ? m[1] : null;
}

chrome.action.onClicked.addListener((tab) => {
  const ch = extractChannelId(tab && tab.url);
  chrome.tabs.create({ url: ch ? `${PLAYER}?ch=${ch}` : PLAYER });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'openPlayer' && /^[0-9a-f]{32}$/.test(msg.channelId || '')) {
    chrome.tabs.create({ url: `${PLAYER}?ch=${msg.channelId}` });
  }
});
