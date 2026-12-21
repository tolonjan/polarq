// Monitoring page: turn on alarms on this phone (Web Push), send a test alarm, refresh while open.
(() => {
  const box = document.getElementById('push'); if (!box) return
  const msg = t => { box.querySelector('[data-msg]').textContent = t }
  const on = box.querySelector('[data-push-on]'), test = box.querySelector('[data-push-test]')
  const post = body => fetch('/api/push', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone
  async function current() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null
    const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? reg.pushManager.getSubscription() : null
  }
  current().then(s => { if (s) { on.textContent = 'Hälytykset ovat päällä tässä puhelimessa ✓'; on.classList.add('sec') } }).catch(() => {})
  on.addEventListener('click', async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        msg(ios && !standalone ? 'iPhonessa: paina Safarin Jaa-painiketta, valitse "Lisää Koti-valikkoon", avaa PolarQ kotivalikosta ja paina tätä painiketta uudelleen.' : 'Tämä selain ei tue hälytyksiä. Kokeile Chromea, Edgeä tai Firefoxia.')
        return
      }
      if (await Notification.requestPermission() !== 'granted') { msg('Ilmoitukset on estetty. Salli ilmoitukset selaimen asetuksista ja yritä uudelleen.'); return }
      const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready
      const key = Uint8Array.from(atob(box.dataset.key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      const r = await post({ op: 'on', sub: sub.toJSON() })
      if (!r.ok) throw new Error()
      on.textContent = 'Hälytykset ovat päällä tässä puhelimessa ✓'; on.classList.add('sec')
      msg('Valmis. Lähetetään testihälytys.')
      const t = await post({ op: 'test' }); msg(t.sent ? 'Testihälytys lähetetty. Jos ilmoitusta ei näy, tarkista puhelimen ilmoitusasetukset.' : 'Hälytykset ovat päällä.')
    } catch (e) { msg('Käyttöönotto ei onnistunut. Yritä hetken päästä uudelleen.') }
  })
  if (test) test.addEventListener('click', async () => { const t = await post({ op: 'test' }).catch(() => ({})); msg(t.sent ? `Testihälytys lähetetty ${t.sent} laitteeseen.` : 'Testihälytystä ei saatu lähetettyä.') })
  // Keep the page fresh while it is open (unless someone is typing in a form).
  setInterval(() => { if (!document.hidden && !document.querySelector('details[open] input:focus, form input:focus, select:focus')) location.reload() }, 60000)
})()
