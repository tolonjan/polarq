// Yale smart locks through Seam (connect.getseam.com), which supports Yale Home locks
// such as Doorman L3 and Linus L2 with a Connect Wi-Fi bridge.
// PolarQ makes a time-bound door code for each guest stay, removes it when the stay ends,
// shows whether the door is locked (and raises the "Mökki lukitsematta" alarm) and lets staff lock or open the door.
import { randomInt } from 'node:crypto'

const TZ = 'Europe/Helsinki'
const HOUR = 3600000
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const dmhm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(t)
const iso = t => new Date(t).toISOString()
// "2026-12-24T15:00" typed in Finnish time -> timestamp
export function localTime(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/); if (!m) return NaN
  const guess = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])
  const off = (Date.parse(new Date(guess).toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T') + 'Z') - guess)
  return guess - off
}
const newCode = () => String(randomInt(100000, 1000000))

export function setupLocks({ getDoc, putDoc, colList, monitor, upcoming = () => null, apiKey = process.env.SEAM_API_KEY || '', base = process.env.SEAM_URL || 'https://connect.getseam.com' }) {
  const on = !!apiKey
  async function seam(path, body = {}) {
    const r = await fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error((j.error && (j.error.message || j.error.type)) || 'Seam ' + r.status), { status: r.status })
    return j
  }
  const lockSensors = () => colList('sensors').filter(s => s.kind === 'lock' && s.seam)
  const cache = () => getDoc('settings', 'yale') || { devices: [] }

  async function connectUrl(origin) {
    const j = await seam('/connect_webviews/create', { accepted_providers: ['yale'], custom_redirect_url: origin + '/valvonta?yale=1', custom_redirect_failure_url: origin + '/valvonta?yale=0' })
    return j.connect_webview.url
  }

  async function createCode(s, { name, from, to }) {
    const code = newCode()
    const j = await seam('/access_codes/create', { device_id: s.seam, name: String(name).slice(0, 40), code, starts_at: iso(Math.max(from, Date.now() + 60000)), ends_at: iso(to) })
    return { id: j.access_code.access_code_id, code: j.access_code.code || code, name, from, to, at: Date.now() }
  }
  async function deleteCode(id) { try { await seam('/access_codes/delete', { access_code_id: id }) } catch (e) { if (e.status !== 404) throw e } }

  // Keep guest codes in step with the stays, refresh lock states.
  let running = null
  async function sync() {
    if (!on) return
    if (running) return running
    running = (async () => {
      const now = Date.now()
      const j = await seam('/locks/list', {})
      const devices = (j.devices || j.locks || []).map(d => ({ id: d.device_id, name: d.display_name || (d.properties && d.properties.name) || d.device_type, online: !!(d.properties && d.properties.online), locked: d.properties ? d.properties.locked : undefined, type: d.device_type }))
      putDoc('settings', 'yale', { devices, at: now })
      for (const s0 of lockSensors()) {
        const d = devices.find(x => x.id === s0.seam)
        if (d && typeof d.locked === 'boolean') monitor.reading(s0._id, { lock: d.locked })
        let s = getDoc('sensors', s0._id); if (!s) continue
        // The guest in the cabin now, or the next booked guest (the code is ready before they arrive)
        const cab = getDoc('cabins', s.cabin) || {}, g = cab.guest && cab.guest.to > now ? cab.guest : upcoming(s.cabin, now)
        const key = g ? `${g.from}-${g.to}-${g.name}` : ''
        const upd = {}
        try {
          if (s.guestCode && s.guestCode.key !== key) { if (s.guestCode.id) await deleteCode(s.guestCode.id); upd.guestCode = null }
          if (g && (!s.guestCode || s.guestCode.key !== key)) upd.guestCode = { ...(await createCode(s, { name: 'Vieras ' + String(g.name || '').split(' ')[0], from: g.from || now, to: g.to + HOUR })), key, guest: String(g.name || '').split(' ')[0] }
          const keep = []
          for (const c of s.codes || []) { if (c.to < now) await deleteCode(c.id); else keep.push(c) }
          if (keep.length !== (s.codes || []).length) upd.codes = keep
          upd.codeErr = ''
        } catch (e) { upd.codeErr = e.message; console.error('yale', e.message) }
        s = getDoc('sensors', s0._id)
        const next = { ...s, ...upd }; if (next.guestCode === null) delete next.guestCode
        putDoc('sensors', s0._id, next)
      }
    })().finally(() => { running = null })
    return running
  }

  async function link(deviceId, cabin, name) {
    const id = monitor.addSensor({ cabin, kind: 'lock', name: name || 'Ovi (Yale)' })
    putDoc('sensors', id, { ...getDoc('sensors', id), seam: deviceId })
    await sync()
    return id
  }
  async function setLocked(sensorId, lock) {
    const s = getDoc('sensors', sensorId); if (!s || !s.seam) throw new Error('Lukkoa ei löytynyt')
    await seam(lock ? '/locks/lock_door' : '/locks/unlock_door', { device_id: s.seam })
    monitor.reading(sensorId, { lock })
  }
  async function addCode(sensorId, { name, from, to }) {
    const s = getDoc('sensors', sensorId); if (!s || !s.seam) throw new Error('Lukkoa ei löytynyt')
    const c = await createCode(s, { name, from, to })
    putDoc('sensors', sensorId, { ...getDoc('sensors', sensorId), codes: [...(s.codes || []), c] })
    return c
  }
  async function removeCode(sensorId, codeId) {
    const s = getDoc('sensors', sensorId); if (!s) return
    await deleteCode(codeId)
    const next = { ...s, codes: (s.codes || []).filter(c => c.id !== codeId) }
    if (s.guestCode && s.guestCode.id === codeId) next.guestCode = { ...s.guestCode, removed: true, key: s.guestCode.key, id: '' }
    putDoc('sensors', sensorId, next)
  }

  /* ---------- section on /valvonta ---------- */
  function section({ canAdmin, cabins }) {
    if (!on) return canAdmin ? `<details class="card"><summary><b>🔒 Yale-älylukot ja vieraiden ovikoodit</b></summary>
<p>PolarQ voi tehdä jokaiselle vieraalle oman ovikoodin, joka toimii vain oleskelun ajan, ja näyttää, onko ovi lukossa. Yale-lukot liitetään Seam-palvelun kautta.</p>
<ol><li>Lukoissa pitää olla Yale Home -sovellus ja Yale Connect Wi-Fi -silta (esim. Doorman L3 tai Linus L2).</li>
<li>Luo tili osoitteessa <a href="https://console.seam.co" target="_blank" rel="noopener">console.seam.co</a> ja tee API-avain.</li>
<li>Lisää avain Renderissä palvelun polarq asetuksiin (Environment) nimellä <code>SEAM_API_KEY</code>.</li>
<li>Palaa tälle sivulle ja paina "Yhdistä Yale-tili".</li></ol></details>` : ''
    const C = cabins, linked = lockSensors(), y = cache(), free = y.devices.filter(d => !linked.some(s => s.seam === d.id))
    const cname = id => C[id] && C[id].name ? `${C[id].name} (${id})` : id
    const codeBox = (s, c, guest) => {
      const text = `Hei${guest ? ' ' + guest : ''}! Mökin ${cname(s.cabin)} ovikoodi on ${c.code}. Näppäile koodi lukon näppäimistöön. Koodi toimii ${dmhm(c.from)} – ${dmhm(c.to)}.`
      return `<div class="lcode"><div><small>${esc(c.name)} · ${dmhm(c.from)} – ${dmhm(c.to)}</small><b>${esc(c.code)}</b></div><div class="sendrow"><a class="btn wa small" target="_blank" rel="noopener" href="${esc('https://wa.me/?text=' + encodeURIComponent(text))}">Lähetä WhatsAppilla</a>${canAdmin ? `<form method="post" action="/valvonta"><input type="hidden" name="op" value="yale-delcode"><input type="hidden" name="id" value="${esc(s._id)}"><input type="hidden" name="code" value="${esc(c.id)}"><button class="sec small">Poista koodi</button></form>` : ''}</div></div>`
    }
    const rows = linked.sort((a, b) => a.cabin.localeCompare(b.cabin)).map(s => {
      const d = y.devices.find(x => x.id === s.seam) || {}
      const st = typeof s.lock === 'boolean' ? (s.lock ? '🔒 Lukossa' : '🔓 Lukitsematta') : 'Tila ei tiedossa'
      return `<div class="card lockc"><div class="cabh"><b>${esc(cname(s.cabin))}</b><small>${esc(d.name || s.name)} · ${st}${d.online === false ? ' · ⚠️ ei yhteyttä' : ''}</small></div>
${s.guestCode && s.guestCode.id ? codeBox(s, s.guestCode, s.guestCode.guest) : '<p class="muted">Ei vierasta nyt. Koodi syntyy itsestään, kun mökkiin merkitään vieras.</p>'}
${(s.codes || []).map(c => codeBox(s, c, '')).join('')}${s.codeErr ? `<p class="err">Koodin teko ei onnistunut: ${esc(s.codeErr)}</p>` : ''}
<div class="sendrow">${['lock', 'unlock'].map(k => `<form method="post" action="/valvonta"${k === 'unlock' ? ` onsubmit="return confirm('Avataanko mökin ${esc(cname(s.cabin))} ovi?')"` : ''}><input type="hidden" name="op" value="yale-${k}"><input type="hidden" name="id" value="${esc(s._id)}"><button class="${k === 'lock' ? '' : 'sec '}small">${k === 'lock' ? 'Lukitse' : 'Avaa ovi'}</button></form>`).join('')}</div>
${canAdmin ? `<details><summary>Tee koodi esim. siivoojalle tai huoltomiehelle</summary><form method="post" action="/valvonta"><input type="hidden" name="op" value="yale-code"><input type="hidden" name="id" value="${esc(s._id)}"><div class="row"><label>Kenelle<input name="name" required maxlength="40" placeholder="Esim. Siivous"></label><label>Alkaa<input name="from" type="datetime-local" required></label><label>Päättyy<input name="to" type="datetime-local" required></label></div><button class="sec small">Tee koodi</button></form></details>` : ''}</div>`
    }).join('')
    return `<h2 style="margin-top:26px">🔒 Ovet ja ovikoodit</h2><p class="muted">Jokainen vieras saa oman koodin, joka toimii vain oleskelun ajan ja poistuu itsestään.${y.at ? ` Päivitetty klo ${dmhm(y.at).split(' ').pop()}.` : ''}</p>${rows || ''}
${canAdmin ? `<details class="card"${linked.length ? '' : ' open'}><summary><b>Yale-lukkojen liittäminen</b></summary>
${free.length ? free.map(d => `<form method="post" action="/valvonta" class="row"><input type="hidden" name="op" value="yale-link"><input type="hidden" name="device" value="${esc(d.id)}"><label>${esc(d.name)}${d.online ? '' : ' (ei yhteyttä)'}<select name="cabin">${Object.keys(C).sort().map(id => `<option value="${esc(id)}">${esc(cname(id))}</option>`).join('')}</select></label><button class="small">Liitä mökkiin</button></form>`).join('') : '<p class="muted">Ei liittämättömiä lukkoja.</p>'}
<div class="sendrow"><form method="post" action="/valvonta"><input type="hidden" name="op" value="yale-connect"><button class="sec">Yhdistä Yale-tili</button></form><form method="post" action="/valvonta"><input type="hidden" name="op" value="yale-sync"><button class="sec">Päivitä lukot</button></form></div></details>` : ''}`
  }

  return { on, sync, connectUrl, link, setLocked, addCode, removeCode, section }
}
