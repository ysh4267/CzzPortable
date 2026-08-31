// chzzk.naver.com 페이지에 "CzzPortable로 보기" 버튼을 띄운다.
// SPA라서 URL 변화를 주기적으로 감지한다.
(() => {
  const BTN_ID = 'czz-portable-open-btn';
  let lastHref = '';

  function currentChannelId() {
    const m = /^\/(?:live\/)?([0-9a-f]{32})(?:\/|$)/.exec(location.pathname);
    return m ? m[1] : null;
  }

  function ensureButton() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    const ch = currentChannelId();
    let btn = document.getElementById(BTN_ID);
    if (!ch) {
      if (btn) btn.remove();
      return;
    }
    if (!btn) {
      btn = document.createElement('button');
      btn.id = BTN_ID;
      btn.type = 'button';
      btn.textContent = '⚡ CzzPortable로 보기';
      btn.title = '광고 없는 자체 플레이어에서 최고 화질로 시청';
      document.documentElement.appendChild(btn);
    }
    btn.onclick = () => {
      const id = currentChannelId();
      if (id) chrome.runtime.sendMessage({ type: 'openPlayer', channelId: id });
    };
  }

  ensureButton();
  setInterval(ensureButton, 1000);
})();
