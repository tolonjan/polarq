// The guest's own page: northern lights alert and other notifications on this phone (Web Push).
(() => {
  const box = document.getElementById('gpush'); if (!box) return
  const T = JSON.parse(box.dataset.t || '{}'), msg = t => { box.querySelector('[data-msg]').textContent = t }
  const on = box.querySelector('[data-on]'), off = box.querySelector('[data-off]')
  const post = body => fetch(box.dataset.url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone
  on.addEventListener('click', async () => {
    if (box.dataset.on === '1') return
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { msg(ios && !standalone ? T.ios : T.no); return }
      if (await Notification.requestPermission() !== 'granted') { msg(T.blocked); return }
      const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready
      const key = Uint8Array.from(atob(box.dataset.key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      const r = await post({ op: 'on', sub: sub.toJSON() }); if (!r.ok) throw new Error()
      box.dataset.on = '1'; on.textContent = T.isOn; on.classList.add('sec'); msg('')
    } catch (e) { msg(T.no) }
  })
  if (off) off.addEventListener('click', async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/'), sub = reg && await reg.pushManager.getSubscription()
      if (sub) { await post({ op: 'off', sub: sub.toJSON() }); await sub.unsubscribe() }
    } catch (e) { /* ignore */ }
    location.reload()
  })
})()
