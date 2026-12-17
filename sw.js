/* UNF 五区行动 · 页面离线缓存（v1.2.15 重写）
   修复旧版三个问题：
   1) 不再用压缩后的 content-length 当版本号：改为读页面头部静态 chipVer + 页面字节数；
   2) 每次导航只取页面头部（Range 256KB）比对，只有版本变化才整页下载，不再每次都拉 4.4MB；
   3) 后台校验/下载用 event.waitUntil 保活；清掉旧缓存名后重新建立缓存，旧玩家最多刷新一次。
   流程：命中缓存先出画面 → 后台校验；有新版则更新缓存并通知页面（页面显示“点击立即刷新”常驻按钮）。 */
const CACHE = 'cqb-page-3';
const OLD_PREFIX = 'cqb-page-';
const SCOPE = new URL('./', self.location).href;
const SCOPE_PATH = new URL(SCOPE).pathname;
const VER_RE = /id="chipVer"[^>]*>\s*(V[0-9][^<\s]*)\s*</;
const PROBE_RANGE = 'bytes=0-262143';
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

self.addEventListener('install', function () { self.skipWaiting(); });

function verOfText(t) {
  var m = (t || '').match(VER_RE);
  return m ? m[1] : '';
}

/* 只读页面头部 256KB，提取静态版本号与总字节数；服务端忽略 Range 时直接读完整页 */
async function probeVersion() {
  try {
    const r = await fetch(SCOPE, { cache: 'no-store', headers: { Range: PROBE_RANGE } });
    if (!r) return null;
    if (r.status === 206) {
      const t = await r.text();
      const v = verOfText(t);
      let n = '';
      const mm = (r.headers.get('content-range') || '').match(/\/(\d+)\s*$/);
      if (mm) n = mm[1];
      if (!n) n = r.headers.get('content-length') || '';
      return { v: v, n: n, head: t };
    }
    if (r.ok) {
      const t = await r.text();
      const v = verOfText(t);
      return v ? { v: v, n: '', head: t, full: t } : null;
    }
  } catch (e) { }
  return null;
}

async function fullPage() {
  try {
    const r = await fetch(SCOPE, { cache: 'no-store' });
    if (!r || !r.ok) return null;
    const buf = await r.arrayBuffer();
    const text = new TextDecoder('utf-8').decode(buf);
    const v = verOfText(text);
    if (!v) return null;
    return { buf: buf, v: v };
  } catch (e) { return null; }
}

/* 构造干净的缓存响应：丢掉 CDN 的压缩/编码头，只留类型与版本标记 */
function makeResponse(buf, ver) {
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'x-net-ver': ver || '',
      'x-net-len': String(buf.byteLength || 0)
    }
  });
}

async function cachedMeta(hit) {
  if (!hit) return null;
  let v = hit.headers.get('x-net-ver') || '';
  let n = hit.headers.get('x-net-len') || '';
  if (!v) {
    try {
      const t = await hit.clone().text();
      v = verOfText(t);
      if (!n) n = String(new TextEncoder().encode(t).length);
    } catch (e) { }
  }
  return { v: v, n: n };
}

function notify(ver) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    cs.forEach(function (c) { try { c.postMessage({ type: 'newbuild', ver: ver || '' }); } catch (e) { } });
  });
}

let busy = null;
/* 与缓存比对：版本号不同或字节数不同才下载整页；返回新 Response（已更新）或 null（无变化/失败） */
function checkUpdate(hit) {
  if (busy) return busy;
  busy = (async function () {
    try {
      const live = await probeVersion();
      if (!live) return null;
      const cur = await cachedMeta(hit);
      let liveVer = live.v;
      let liveN = live.n;
      if (!liveVer) {
        /* 头部没找到版本号（页面结构变化等）：整页取回再判断 */
        const f0 = await fullPage();
        if (!f0) return null;
        liveVer = f0.v;
        liveN = String(f0.buf.byteLength);
        if (cur && cur.v === liveVer) return null;
        const cache0 = await caches.open(CACHE);
        await cache0.put(SCOPE, makeResponse(f0.buf, liveVer));
        if (hit) { try { await notify(liveVer); } catch (e) { } }
        return makeResponse(f0.buf, liveVer);
      }
      const changed = !cur || !cur.v || cur.v !== liveVer || (liveN && cur.n && String(liveN) !== String(cur.n));
      if (!changed) return null;
      const fresh = await fullPage();
      if (!fresh) return null;
      const cache = await caches.open(CACHE);
      await cache.put(SCOPE, makeResponse(fresh.buf, fresh.v));
      if (hit) { try { await notify(fresh.v); } catch (e) { } }
      return makeResponse(fresh.buf, fresh.v);
    } catch (e) { return null; }
    finally { busy = null; }
  })();
  return busy;
}

self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    try { await self.clients.claim(); } catch (e) { }
    try {
      /* 新缓存先预热：拿到最新整页后写入 cqb-page-3，再清掉旧缓存名的历史缓存。
         预热失败就保留旧缓存，下次导航再走网络兜底，不把玩家置于离线可用性倒退。 */
      const f = await fullPage();
      if (f) {
        const cache = await caches.open(CACHE);
        await cache.put(SCOPE, makeResponse(f.buf, f.v));
        try {
          const keys = await caches.keys();
          await Promise.all(keys.filter(function (k) { return k !== CACHE && k.indexOf(OLD_PREFIX) === 0; })
            .map(function (k) { return caches.delete(k); }));
        } catch (e) { }
        try { await notify(f.v); } catch (e) { }
      }
    } catch (e) { }
  })());
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf(SCOPE_PATH) !== 0) return;

  /* 后台校验：不管前面 650ms 竞争结果如何，都用 waitUntil 保活，避免下载被提前终止 */
  event.waitUntil((async function () {
    try {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(SCOPE);
      if (hit) await checkUpdate(hit);
    } catch (e) { }
  })());

  event.respondWith((async function () {
    let cache;
    try { cache = await caches.open(CACHE); } catch (e) { return fetch(req); }
    const hit = await cache.match(SCOPE).catch(function () { return null; });

    if (!hit) {
      /* 没有当前缓存：走网络取整页并写入；失败时尝试旧缓存名兜底 */
      const fresh = await fullPage();
      if (fresh) {
        const resp = makeResponse(fresh.buf, fresh.v);
        try { await cache.put(SCOPE, resp.clone()); } catch (e) { }
        return resp;
      }
      try {
        const keys = await caches.keys();
        for (let i = 0; i < keys.length; i++) {
          if (keys[i] === CACHE || keys[i].indexOf(OLD_PREFIX) !== 0) continue;
          try {
            const c = await caches.open(keys[i]);
            const old = await c.match(SCOPE);
            if (old) return old;
          } catch (e) { }
        }
      } catch (e) { }
      return new Response('离线，且还没有缓存。请联网打开一次。', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    /* 命中缓存：先发起校验；650ms 内拿到新版就直接返回新版，否则先返回缓存（后台继续） */
    const checkP = checkUpdate(hit);
    const winner = await Promise.race([
      checkP.then(function (r) { return r ? 'NEW' : 'SAME'; }).catch(function () { return 'SAME'; }),
      sleep(650).then(function () { return 'CACHE'; })
    ]);
    if (winner === 'NEW') {
      try { const r = await checkP; if (r) return r; } catch (e) { }
    }
    return hit;
  })());
});

self.addEventListener('message', function (ev) {
  const d = ev.data || {};
  if (d.type !== 'check') return;
  const p = (async function () {
    try {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(SCOPE);
      if (hit) await checkUpdate(hit);
    } catch (e) { }
  })();
  try { ev.waitUntil(p); } catch (e) { }
});
