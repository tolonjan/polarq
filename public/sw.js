// PolarQ service worker: the app opens even without a network connection.
// Pages and app files: network first, cached copy when offline. Data API is never cached.
const CACHE = 'polarq-__VERSION__'
const SHELL = ['/', '/pq.js', '/manifest.webmanifest', '/icons/polarq-app-icon-192.png', '/icons/polarq-symbol-dark.svg']
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting() })
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())) })
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url)
  if (r.method !== 'GET' || u.origin !== location.origin) return
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/_blob/') || ['/kirjaudu', '/ulos', '/kayttajat', '/aloitus', '/valvonta', '/agentit', '/vieraat'].includes(u.pathname)) return
  const key = r.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html') ? '/' : r
  e.respondWith(fetch(r).then(res => {
    if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)) }
    return res
  }).catch(() => caches.match(key).then(m => m || new Response('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>PolarQ</title><body style="font:16px system-ui;background:#090b13;color:#eef3fb;padding:24px"><h1>Ei verkkoyhteyttä</h1><p>Avaa PolarQ uudelleen, kun verkko toimii.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }))))
})
// Alarms from PolarQ monitoring (cold cabin, water leak, door left open) and guest messages (quiet)
self.addEventListener('push', e => {
  let m = {}; try { m = e.data ? e.data.json() : {} } catch (err) { m = { title: 'PolarQ', body: e.data && e.data.text() } }
  e.waitUntil(self.registration.showNotification(m.title || 'PolarQ-hälytys', { body: m.body || '', tag: m.tag || 'polarq', renotify: true, requireInteraction: !m.quiet, vibrate: m.quiet ? [200, 100, 200] : [300, 120, 300, 120, 600], icon: '/icons/polarq-app-icon-192.png', badge: '/icons/polarq-app-icon-192.png', data: { url: m.url || '/valvonta' } }))
})
self.addEventListener('notificationclick', e => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/valvonta'
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => { const c = cs.find(c => new URL(c.url).pathname === url); return c ? c.focus() : self.clients.openWindow(url) }))
})
