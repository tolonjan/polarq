// PolarQ runtime for the standalone server.
// The app page was first built as a Claude artifact; it asks window.claude for
// its database, photo storage, downloads, AI and dictation. This file provides
// the same calls on top of the PolarQ server, and adds sign-in and roles.
(() => {
  const me = document.currentScript
  if (me && me.hasAttribute('data-logout')) {
    ;['aq_cache', 'aq_name', 'aq_outbox', 'pq_user'].forEach(k => { try { localStorage.removeItem(k) } catch (e) {} })
    try { caches.keys().then(ks => ks.forEach(k => caches.delete(k))) } catch (e) {}
    return
  }
  const PQ = window.PQ || { user: null }
  const user = PQ.user

  /* ---------- who may open which view ---------- */
  const ALL = ['asiakas', 'opas', 'huolto', 'ravintola', 'vastuu', 'johto', 'kohteet', 'ryhma', 'raportti', 'tagit']
  const VIEWS = {
    asiakas: ['asiakas'],
    opas: ['opas', 'kohteet', 'ryhma'],
    huolto: ['huolto', 'kohteet', 'ryhma'],
    ravintola: ['ravintola'],
    siivous: [],
    korjaaja: [],
    vastuu: ['asiakas', 'opas', 'huolto', 'ravintola', 'vastuu', 'kohteet', 'ryhma', 'raportti', 'tagit'],
    johto: ALL
  }
  const allowed = new Set((user ? user.roles : []).flatMap(r => VIEWS[r] || []))
  const HOME = ['johto', 'vastuu', 'opas', 'huolto', 'ravintola', 'asiakas'].find(v => allowed.has(v))
  function viewOf(hash) {
    const v = hash.replace(/^#/, '')
    if (v === '' || v === 'etusivu' || /^(mokki|poyta|seuranta)-/i.test(v)) return null // public
    if (/^(kelkka|kohde)-/i.test(v)) return 'opas'
    if (/^ryhma-/i.test(v)) return 'ryhma'
    if (v === 'tilanne') return 'johto'
    return ALL.includes(v) ? v : 'opas'
  }
  const FIELD = user && !HOME ? (user.roles.includes('siivous') ? '/vaihto' : user.roles.includes('korjaaja') ? '/korjaus' : null) : null
  function guard() {
    if (FIELD && (viewOf(location.hash) !== null || !location.hash)) { location.replace(FIELD); return false }
    const view = viewOf(location.hash)
    if (!view) return true
    if (!user) { location.replace('/kirjaudu?next=' + encodeURIComponent(location.hash)); return false }
    if (allowed.has(view)) return true
    // Guides may open sled and item tags even without the full guide view.
    if ((/^#(kelkka|kohde)-/i.test(location.hash)) && (allowed.has('huolto') || allowed.has('opas'))) return true
    location.replace('/#' + (HOME || 'etusivu'))
    return false
  }
  addEventListener('hashchange', guard)
  guard()

  /* ---------- the app keeps the signed-in name and a cache in localStorage ---------- */
  try {
    if (user) localStorage.setItem('aq_name', JSON.stringify(user.name))
    else { localStorage.removeItem('aq_name'); localStorage.removeItem('aq_cache') }
    if (user && localStorage.getItem('pq_user') !== user.username) { localStorage.removeItem('aq_cache'); localStorage.setItem('pq_user', user.username) }
  } catch (e) {}

  /* ---------- header: role-filtered menu and account button ---------- */
  const css = document.createElement('style')
  css.textContent = ALL.filter(v => !allowed.has(v)).map(v => '#nav-' + v).join(',') + (user ? '' : ',.top .seg,#syncbtn') + `{display:none!important}
.pq-acct{position:relative}
.pq-acct>button,.pq-acct>a{min-height:40px;display:inline-flex;align-items:center;gap:8px;padding:0 14px;border-radius:999px;border:1px solid var(--line,#283348);background:#141b29cc;color:var(--ink,#eef3fb);font-weight:600;font-size:14px;text-decoration:none}
.pq-acct>button i{width:26px;height:26px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(120deg,#48f1cb,#32bfda);color:#071725;font-style:normal;font-weight:800;font-size:12px}
.pq-menu{position:absolute;right:0;top:calc(100% + 8px);min-width:240px;padding:8px;border-radius:16px;border:1px solid var(--line,#283348);background:#121a28f7;box-shadow:0 20px 50px #000a;z-index:40;display:flex;flex-direction:column}
.pq-menu[hidden]{display:none}
.pq-menu .who{padding:8px 10px 10px;border-bottom:1px solid var(--line,#283348);margin-bottom:6px}
.pq-menu .who small{display:block;color:var(--mute,#a6b1c6)}
.pq-menu a{padding:10px;border-radius:10px;color:var(--ink,#eef3fb);text-decoration:none;font-weight:600}
.pq-menu a:hover{background:#1c2537}
.pq-agents{min-height:40px;display:inline-flex;align-items:center;gap:6px;padding:0 14px;margin-right:8px;border-radius:999px;border:1px solid #33e5c455;background:#10263acc;color:var(--acc,#33e5c4);font-weight:700;font-size:14px;text-decoration:none;white-space:nowrap}
.pq-agents b{min-width:22px;height:22px;padding:0 6px;border-radius:999px;background:var(--gold,#ffca72);color:#1a1200;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
.pq-mon.alarm{border-color:#ff8a8a;background:#3a1f22;color:#ffd5d5;animation:pqpulse 1.6s infinite}
.pq-mon.alarm b{background:#ff6b6b;color:#fff}
@keyframes pqpulse{50%{box-shadow:0 0 0 6px #ff6b6b33}}
.pq-alarm{position:fixed;left:50%;top:76px;transform:translateX(-50%);z-index:61;display:flex;flex-direction:column;gap:2px;padding:14px 22px;border-radius:16px;background:#5a1f24;border:1px solid #ff8a8a;color:#fff;text-decoration:none;box-shadow:0 18px 50px #000b;text-align:center}
.pq-alarm span{color:#ffd5d5;font-size:14px}
.pq-net{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:60;padding:12px 18px;border-radius:14px;background:#3a1f22;border:1px solid #ff8a8a66;color:#ffd5d5;font-weight:600;box-shadow:0 14px 40px #0009}
.pq-net a{color:#fff}
body.guest .pq-acct{display:none}`
  document.head.appendChild(css)
  const ROLE_NAMES = { asiakas: 'Asiakas', opas: 'Opas', huolto: 'Huolto', siivous: 'Siivous ja vaihto', korjaaja: 'Korjaaja', ravintola: 'Ravintola', vastuu: 'Vastuuhenkilö', johto: 'Johto' }
  const AGENTS = !!user && user.roles.some(r => r === 'johto' || r === 'vastuu')
  const MONITOR = !!user && user.roles.some(r => ['johto', 'vastuu', 'huolto', 'korjaaja'].includes(r))
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  function addAccount() {
    const top = document.querySelector('header.top')
    if (!top || top.querySelector('.pq-acct')) return
    const box = document.createElement('div')
    box.className = 'pq-acct'
    if (!user) box.innerHTML = '<a href="/kirjaudu">Kirjaudu</a>'
    else {
      const ini = user.name.split(/\s+/).map(s => s[0] || '').join('').slice(0, 2).toUpperCase()
      box.innerHTML = `<button type="button" aria-expanded="false" aria-haspopup="true"><i aria-hidden="true">${esc(ini)}</i><span>${esc(user.name.split(' ')[0])}</span></button>
<div class="pq-menu" hidden><div class="who"><b>${esc(user.name)}</b><small>${esc(user.roles.map(r => ROLE_NAMES[r] || r).join(' · '))}</small></div>
${HOME ? `<a href="/#${HOME}">Oma näkymä</a>` : ''}${MONITOR ? '<a href="/valvonta">Mökkien valvonta</a>' : ''}${AGENTS ? '<a href="/agentit">Agentit</a><a href="/arviot">Vieraiden arviot</a>' : ''}${user.roles.some(r => ['johto', 'vastuu', 'huolto', 'ravintola'].includes(r)) ? '<a href="/vieraat">Vieraat ja varaukset</a>' : ''}${user.roles.some(r => ['siivous', 'huolto', 'vastuu', 'johto'].includes(r)) ? '<a href="/vaihto">Vaihtopäivä</a>' : ''}${user.roles.some(r => ['korjaaja', 'huolto', 'vastuu', 'johto'].includes(r)) ? '<a href="/korjaus">Korjaukset ja määräaikaiset</a>' : ''}${user.roles.includes('johto') ? '<a href="/kayttajat">Käyttäjät ja roolit</a>' : ''}<a href="/ulos">Kirjaudu ulos</a></div>`
      const b = box.querySelector('button'), menu = box.querySelector('.pq-menu')
      b.addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; b.setAttribute('aria-expanded', String(!menu.hidden)) })
      document.addEventListener('click', e => { if (!box.contains(e.target)) { menu.hidden = true; b.setAttribute('aria-expanded', 'false') } })
      document.addEventListener('keydown', e => { if (e.key === 'Escape') { menu.hidden = true; b.setAttribute('aria-expanded', 'false') } })
    }
    if (AGENTS) {
      const a = document.createElement('a')
      a.className = 'pq-agents'; a.href = '/agentit'; a.innerHTML = '<span aria-hidden="true">✦</span> Agentit'
      top.appendChild(a)
      const poll = () => fetch('/api/agents', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json()).then(j => {
        a.innerHTML = '<span aria-hidden="true">✦</span> Agentit' + (j.pending ? ` <b title="Odottaa kuittausta">${j.pending}</b>` : '')
        a.setAttribute('aria-label', 'Agentit' + (j.pending ? `, ${j.pending} odottaa kuittausta` : ''))
      }).catch(() => {})
      poll(); setInterval(poll, 120000)
    }
    if (MONITOR) {
      const a = document.createElement('a')
      a.className = 'pq-agents pq-mon'; a.href = '/valvonta'
      let seen = -1
      const poll = () => fetch('/api/valvonta', { credentials: 'same-origin', cache: 'no-store' }).then(r => r.json()).then(j => {
        a.classList.toggle('alarm', j.open > 0)
        a.innerHTML = '<span aria-hidden="true">🔔</span> Valvonta' + (j.open ? ` <b title="Kuittaamattomia hälytyksiä">${j.open}</b>` : '')
        a.setAttribute('aria-label', 'Mökkien valvonta' + (j.open ? `, ${j.open} hälytystä` : ''))
        if (seen >= 0 && j.open > seen) alarmNote()
        seen = j.open
      }).catch(() => {})
      poll(); setInterval(poll, 30000)
      top.insertBefore(a, top.querySelector('.pq-agents'))
    }
    top.appendChild(box)
  }
  function alarmNote() {
    let n = document.querySelector('.pq-alarm')
    if (!n) { n = document.createElement('a'); n.className = 'pq-alarm'; n.href = '/valvonta'; n.setAttribute('role', 'alert'); document.body.appendChild(n) }
    n.innerHTML = '<b>🔔 Uusi hälytys mökistä</b><span>Avaa valvonta</span>'
    try { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; o.connect(g); g.connect(c.destination); g.gain.setValueAtTime(.2, c.currentTime); o.start(); o.stop(c.currentTime + .6) } catch (e) {}
    try { navigator.vibrate && navigator.vibrate([300, 120, 300]) } catch (e) {}
  }
  function netNote(html) {
    let n = document.querySelector('.pq-net')
    if (!html) { n && n.remove(); return }
    if (!n) { n = document.createElement('div'); n.className = 'pq-net'; n.setAttribute('role', 'status'); document.body.appendChild(n) }
    n.innerHTML = html
  }
  document.addEventListener('DOMContentLoaded', addAccount)

  /* ---------- database ---------- */
  const store = {}      // col -> id -> data
  const subs = []       // { col, field, dir, lim, cb }
  let loaded = false
  const docsOf = s => {
    let rows = Object.entries(store[s.col] || {})
    if (s.field) rows.sort((a, b) => { const x = a[1][s.field], y = b[1][s.field]; const c = x < y ? -1 : x > y ? 1 : 0; return s.dir === 'desc' ? -c : c })
    if (s.lim) rows = rows.slice(0, s.lim)
    return rows.map(([id, d]) => ({ id, data: () => d }))
  }
  const emit = col => subs.filter(s => s.col === col).forEach(s => { try { s.cb({ docs: docsOf(s), metadata: { fromCache: false } }) } catch (e) { console.error(e) } })
  async function loadSnapshot() {
    for (let wait = 1000; ; wait = Math.min(wait * 2, 30000)) {
      try {
        const r = await fetch('/api/snapshot', { credentials: 'same-origin', cache: 'no-store' })
        if (!r.ok) throw new Error(r.status)
        const j = await r.json()
        for (const c of Object.keys(j.docs)) store[c] = j.docs[c]
        if (user && !j.user) netNote('Kirjautumisesi on vanhentunut. <a href="/kirjaudu?next=' + encodeURIComponent(location.hash) + '">Kirjaudu uudelleen</a>')
        loaded = true
        Object.keys(store).forEach(emit)
        return
      } catch (e) { await new Promise(r => setTimeout(r, wait)) }
    }
  }
  let es = null
  function stream() {
    if (es) return
    es = new EventSource('/api/stream')
    let first = true
    es.onopen = () => { if (!first) loadSnapshot(); first = false }
    es.onmessage = e => {
      try {
        const { col, id, data } = JSON.parse(e.data)
        store[col] = store[col] || {}
        if (data === null) delete store[col][id]; else store[col][id] = data
        if (loaded) emit(col)
      } catch (err) {}
    }
  }
  let started = null
  function start() { if (!started) { started = loadSnapshot(); stream() } return started }

  function query(col, field, dir, lim) {
    return {
      orderBy: (f, d) => query(col, f, d || 'asc', lim),
      limit: n => query(col, field, dir, n),
      onSnapshot(cb) {
        const s = { col, field, dir, lim, cb }
        subs.push(s)
        if (loaded) setTimeout(() => cb({ docs: docsOf(s), metadata: { fromCache: false } }), 0)
        return () => { const i = subs.indexOf(s); if (i >= 0) subs.splice(i, 1) }
      }
    }
  }
  async function write(path, data) {
    const [col, id] = path.split('/')
    let r
    try {
      r = await fetch('/api/doc/' + encodeURIComponent(col) + '/' + encodeURIComponent(id), {
        method: data ? 'PUT' : 'DELETE', credentials: 'same-origin',
        headers: data ? { 'Content-Type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined
      })
    } catch (e) { throw { code: 'unavailable' } }
    if (r.ok) {
      store[col] = store[col] || {}
      if (data) store[col][id] = data; else delete store[col][id]
      return
    }
    if (r.status === 403 && user) {
      netNote('Kirjautumisesi on vanhentunut. Tallentamattomat kirjaukset odottavat. <a href="/kirjaudu?next=' + encodeURIComponent(location.hash) + '">Kirjaudu uudelleen</a>')
      throw { code: 'unauthenticated' }
    }
    if (r.status === 429 || r.status >= 500) throw { code: 'unavailable' }
    // A write the server will never accept must not block the queue behind it.
    console.warn('PolarQ: palvelin hylkäsi kirjauksen', path, r.status)
  }
  const dbApi = {
    collection: col => query(col, null, null, null),
    doc: path => ({ set: d => write(path, d), delete: () => write(path, null) })
  }

  /* ---------- photos ---------- */
  const assetsApi = {
    async upload(blob) {
      const r = await fetch('/api/blob', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob })
      if (!r.ok) throw { code: r.status === 429 ? 'unavailable' : 'invalid_argument' }
      return await r.json()
    }
  }

  /* ---------- downloads ---------- */
  const downloadsApi = {
    async save({ filename, data, mimeType }) {
      const type = mimeType || (/\.csv$/i.test(filename) ? 'text/csv;charset=utf-8' : /\.html?$/i.test(filename) ? 'text/html;charset=utf-8' : 'application/octet-stream')
      const blob = data instanceof Blob ? data : new Blob([/\.csv$/i.test(filename) ? '\ufeff' + data : data], { type })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob); a.download = filename
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(a.href), 4000)
      return { ok: true }
    }
  }

  /* ---------- AI (only if the server has a key) ---------- */
  const sampleApi = PQ.ai ? async (prompt) => {
    const r = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) })
    if (!r.ok) throw { code: 'unavailable' }
    return await r.json()
  } : null

  /* ---------- dictation with the browser's own speech recognition ---------- */
  function dictationApi() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR || !user) return null
    const fin = [], part = [], state = []
    let rec = null
    const set = s => state.forEach(f => f({ state: s }))
    return {
      onFinal: f => fin.push(f), onPartial: f => part.push(f), onState: f => state.push(f),
      start() {
        return new Promise((resolve, reject) => {
          rec = new SR(); rec.lang = 'fi-FI'; rec.continuous = true; rec.interimResults = true
          rec.onstart = () => { set('listening'); resolve() }
          rec.onresult = e => {
            let interim = ''
            for (let i = e.resultIndex; i < e.results.length; i++) {
              const t = e.results[i][0].transcript
              if (e.results[i].isFinal) fin.forEach(f => f({ text: t.trim() })); else interim += t
            }
            part.forEach(f => f({ text: interim }))
          }
          rec.onerror = e => { set('idle'); reject({ code: e.error === 'not-allowed' ? 'not_granted' : 'unavailable' }) }
          rec.onend = () => set('idle')
          try { rec.start() } catch (e) { reject({ code: 'unavailable' }) }
        })
      },
      async stop() { try { rec && rec.stop() } catch (e) {} }
    }
  }

  window.claude = {
    async use(name) {
      if (name === 'db') { start(); return dbApi }
      if (name === 'assets') return assetsApi
      if (name === 'downloads') return downloadsApi
      if (name === 'sample') return sampleApi
      if (name === 'dictation') return dictationApi()
      return null
    }
  }

  /* ---------- installable app, opens offline from cache ---------- */
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
})()
