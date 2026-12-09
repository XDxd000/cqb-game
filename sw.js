/* UNF 五区行动 · 页面离线缓存（v1.1.1 起启用）
   第一次打开：照常走网络；装好之后在后台把整页再取一遍存进缓存（走浏览器缓存，不额外耗流量）。
   之后打开：缓存瞬间出画面（不再等那几个 MB），后台再悄悄拉最新版；
   一旦发现版本变化，就把新版本存好并通知页面「刷新即可更新」。 */
const CACHE = 'cqb-page-2';
const SCOPE = new URL('./', self.location).href;
const SCOPE_PATH = new URL(SCOPE).pathname;
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

self.addEventListener('install', function () { self.skipWaiting(); });

/* 把整页完整下载到内存（必须等 body 下完，不能只看响应头）
   useCache=true 时允许走浏览器 HTTP 缓存（预热用），false 时强制取最新版 */
async function netFull(useCache) {
  const r = await fetch(SCOPE, useCache ? { cache: 'default' } : { cache: 'no-store' });
  if (!r || !r.ok) return null;
  const len = r.headers.get('content-length') || '';
  const buf = await r.arrayBuffer();
  return {
    len: len,
    resp: new Response(buf, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'x-net-len': len } })
  };
}

self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    } catch (err) { }
    try { await self.clients.claim(); } catch (err) { }
    /* 首次访问：等页面自己加载完，再把整页写进缓存（走 HTTP 缓存，几乎不额外耗时） */
    try {
      await sleep(2200);
      const c = await caches.open(CACHE);
      const cur = await c.match(SCOPE);
      if (!cur) { const n = await netFull(true); if (n) await c.put(SCOPE, n.resp); }
    } catch (err) { }
  })());
});

function notify() {
  self.clients.matchAll({ type: 'window' }).then(function (cs) {
    cs.forEach(function (c) { try { c.postMessage({ type: 'newbuild' }); } catch (e) { } });
  });
}

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf(SCOPE_PATH) !== 0) return;

  event.respondWith((async function () {
    let cache;
    try { cache = await caches.open(CACHE); } catch (e) { return fetch(req); }
    const hit = await cache.match(SCOPE).catch(function () { return null; });

    const netP = netFull(false).then(async function (n) {
      if (!n) return null;
      const oldLen = hit ? (hit.headers.get('x-net-len') || '') : null;
      if (!hit || oldLen !== n.len) {
        await cache.put(SCOPE, n.resp.clone());
        if (hit) notify();
      }
      return n.resp;
    }).catch(function () { return null; });

    if (!hit) {
      const n = await netP;
      return n || new Response('离线，且还没有缓存。请联网打开一次。', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
    /* 600ms 内整页能下完就用最新的，否则先出缓存（后台继续下） */
    const winner = await Promise.race([
      netP.then(function () { return 'NET'; }),
      new Promise(function (res) { setTimeout(function () { res('CACHE'); }, 600); })
    ]);
    if (winner === 'NET') { const n = await netP; if (n) return n; }
    return hit;
  })());
});
