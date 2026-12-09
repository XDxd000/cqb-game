/* UNF 五区行动 · 页面离线缓存（v1.1.1 起启用）
   作用：第一次打开把整页存进浏览器缓存，之后打开先给缓存（立刻出画面），
   同时在后台悄悄拉取最新版；一旦发现版本变化就通知页面「刷新即可更新」。 */
const CACHE = 'cqb-page-1';
const SCOPE = new URL('./', self.location).href;

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.mode !== 'navigate') return;
  if (url.pathname.indexOf(new URL(SCOPE).pathname) !== 0) return;

  event.respondWith((async function () {
    let cache;
    try { cache = await caches.open(CACHE); } catch (e) { return fetch(req); }
    const hit = await cache.match(SCOPE).catch(function () { return null; });

    const netP = fetch(SCOPE, { cache: 'no-store' }).then(function (r) {
      if (!r || !r.ok) return null;
      const oldLen = hit ? hit.headers.get('content-length') : null;
      const newLen = r.headers.get('content-length');
      if (hit && oldLen && newLen && oldLen !== newLen) {
        cache.put(SCOPE, r.clone()).catch(function () { });
        self.clients.matchAll({ type: 'window' }).then(function (cs) {
          cs.forEach(function (c) { try { c.postMessage({ type: 'newbuild' }); } catch (e) { } });
        });
      } else if (!hit) {
        cache.put(SCOPE, r.clone()).catch(function () { });
      }
      return r;
    }).catch(function () { return null; });

    if (!hit) {
      const r = await netP;
      if (r) return r;
      return new Response('离线，且还没有缓存。请联网打开一次。', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
    /* 400ms 内能拿到网络就用最新的，否则直接用缓存（慢网也就立刻出画面） */
    const winner = await Promise.race([
      netP.then(function () { return 'NET'; }),
      new Promise(function (res) { setTimeout(function () { res('CACHE'); }, 400); })
    ]);
    if (winner === 'NET') { const r = await netP; if (r) return r; }
    return hit;
  })());
});
