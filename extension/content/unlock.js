/* CzzPortable — 치지직 네이티브 사이트 1080p 해금 (MAIN world, document_start)
 *
 * 치지직 웹 플레이어는 1080p를 P2P '그리드'(네이버 라이브 커넥터 설치)로만 허용한다.
 * live-detail 응답에서 P2P 관련 필드를 제거하면 플레이어가 CDN 직접 수신으로
 * 전환하면서 그리드/플러그인 설치 없이 1080p를 그대로 노출한다.
 * (광고 로직은 건드리지 않으므로 안티-애드블록을 자극하지 않는다.)
 */
(() => {
  'use strict';
  const isTarget = (u) => typeof u === 'string' && u.indexOf('live-detail') !== -1;

  function strip(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { return text; }
    const c = data && data.content;
    if (!c) return text;
    try {
      if ('p2pQuality' in c) c.p2pQuality = [];
      if (typeof c.livePlaybackJson === 'string') {
        const pb = JSON.parse(c.livePlaybackJson);
        if (pb && pb.meta) pb.meta.p2p = false;
        if (pb && Array.isArray(pb.media)) {
          for (const m of pb.media) {
            if (Array.isArray(m.encodingTrack)) {
              for (const t of m.encodingTrack) {
                delete t.p2pPath;
                delete t.p2pPathUrlEncoding;
              }
            }
          }
        }
        c.livePlaybackJson = JSON.stringify(pb);
      }
      return JSON.stringify(data);
    } catch (e) {
      return text;
    }
  }

  /* fetch (SPA가 주로 사용) */
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && (input.url || input.href));
      const p = origFetch.apply(this, arguments);
      if (!isTarget(url)) return p;
      return p.then((res) => {
        if (!res || !res.ok) return res;
        return res.clone().text().then((t) => {
          const body = strip(t);
          if (body === t) return res; // 변경 없으면 원본 유지
          return new Response(body, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
        }).catch(() => res);
      });
    };
  }

  /* XMLHttpRequest (폴백) — 리스너 실행 순서에 의존하지 않도록 responseText/response
     게터를 재정의한다. 앱이 open 이전에 핸들러를 걸어도, 누가 먼저 읽든 가공된 값이 나온다. */
  const XO = XMLHttpRequest.prototype.open;
  const textGetter = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText').get;
  const respGetter = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response').get;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (isTarget(url)) {
      const xhr = this;
      let cached, hasCache = false;
      const strippedText = () => {
        if (!hasCache) { cached = strip(textGetter.call(xhr)); hasCache = true; }
        return cached;
      };
      try {
        Object.defineProperty(xhr, 'responseText', {
          configurable: true,
          get() { return xhr.readyState === 4 ? strippedText() : textGetter.call(xhr); },
        });
        Object.defineProperty(xhr, 'response', {
          configurable: true,
          get() {
            const rt = xhr.responseType;
            if (rt === '' || rt === 'text') {
              return xhr.readyState === 4 ? strippedText() : respGetter.call(xhr);
            }
            if (rt === 'json' && xhr.readyState === 4) {
              const raw = respGetter.call(xhr);
              try { return raw ? JSON.parse(strip(JSON.stringify(raw))) : raw; } catch (e) { return raw; }
            }
            return respGetter.call(xhr); // arraybuffer/blob/document 등은 손대지 않음
          },
        });
      } catch (e) { /* 게터 재정의 실패 시 원본 동작 유지 */ }
    }
    return XO.apply(this, arguments);
  };
})();
