// PolarQ remote monitoring: cabin sensors send readings to a secret address,
// PolarQ raises an alarm when a cabin is too cold, water is leaking or a door is left open,
// and pushes the alarm to the phones of the people on duty.
// A leak or a cold cabin also becomes a cabin fault, so the Mökkien huolto agent
// offers it to the right person with a ready WhatsApp message.
import { randomBytes, createECDH, createHmac, createCipheriv, generateKeyPairSync, createPrivateKey, sign } from 'node:crypto'

const TZ = 'Europe/Helsinki'
const MIN = 60000, HOUR = 3600000
const hm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(t)
const dmhm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(t)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const b64u = b => Buffer.from(b).toString('base64url')

export const KINDS = {
  temp: { icon: '🌡️', name: 'Lämpötila-anturi', help: 'Hälyttää, kun mökki on liian kylmä' },
  leak: { icon: '💧', name: 'Vesivuotoanturi', help: 'Hälyttää heti, kun lattialla on vettä' },
  door: { icon: '🚪', name: 'Ovianturi', help: 'Hälyttää, kun ovi jää auki' }
}
const ALARM = {
  kylma: { icon: '🥶', name: 'Mökki on liian kylmä', fault: 'Lämmitys' },
  vuoto: { icon: '💧', name: 'Vesivuoto', fault: 'Vesivuoto' },
  ovi: { icon: '🚪', name: 'Ovi jäi auki' },
  hiljaa: { icon: '📵', name: 'Anturi ei vastaa' }
}
export const DEFAULTS = { emptyMin: 8, guestMin: 18, doorMin: 10, silentHours: 12, repeatMin: 30 }
export const MONITOR_COLS = ['sensors', 'alarms']

/* ---------- reading a sensor message ---------- */
// Works with plain URLs (Shelly actions: ?leak=1, ?door=open, ?temp=${ev.tC}),
// form posts and JSON. Returns { temp, leak, door, battery } with only the values present.
const truthy = v => /^(1|true|on|yes|kylla|kyllä|open|opened|auki|wet|flood|alarm|detected)$/i.test(String(v).trim())
const falsy = v => /^(0|false|off|no|ei|close|closed|kiinni|dry|kuiva|ok|normal|gone|clear)$/i.test(String(v).trim())
export function parseReading(kind, params) {
  const p = {}
  for (const [k, v] of Object.entries(params || {})) if (v !== null && v !== undefined && typeof v !== 'object') p[String(k).toLowerCase()] = v
  const first = (...ks) => { for (const k of ks) if (p[k] !== undefined && p[k] !== '') return p[k] }
  const out = {}
  const t = first('temp', 'temperature', 'tc', 't', 'lampo', 'lämpö', ...(kind === 'temp' ? ['value', 'v'] : []))
  if (t !== undefined && Number.isFinite(Number(String(t).replace(',', '.')))) out.temp = Math.round(Number(String(t).replace(',', '.')) * 10) / 10
  const l = first('leak', 'flood', 'water', 'vuoto', 'wet', ...(kind === 'leak' ? ['value', 'v', 'state', 'event'] : []))
  if (l !== undefined && (truthy(l) || falsy(l))) out.leak = truthy(l)
  const d = first('door', 'open', 'ovi', ...(kind === 'door' ? ['value', 'v', 'state', 'event'] : []))
  if (d !== undefined && (truthy(d) || falsy(d))) out.door = truthy(d)
  const b = first('battery', 'bat', 'batt', 'akku')
  if (b !== undefined && Number.isFinite(Number(b))) out.battery = Math.round(Number(b))
  return out
}

/* ---------- Web Push (RFC 8291 payload encryption + RFC 8292 VAPID), no dependencies ---------- */
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()
export function encryptPush(payload, sub, { salt = randomBytes(16), ecdh = null } = {}) {
  const uaPublic = Buffer.from(sub.keys.p256dh, 'base64url'), auth = Buffer.from(sub.keys.auth, 'base64url')
  const as = ecdh || createECDH('prime256v1'); if (!ecdh) as.generateKeys()
  const asPublic = as.getPublicKey()
  const shared = as.computeSecret(uaPublic)
  const ikm = hmac(hmac(auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]))
  const prk = hmac(salt, ikm)
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16)
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12)
  const c = createCipheriv('aes-128-gcm', cek, nonce)
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()])
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPublic.length
  return Buffer.concat([head, asPublic, body])
}
export function vapidHeader(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin
  const unsigned = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }))
  const sig = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey({ key: keys.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.pub}`
}

export function setupMonitor({ db, putDoc, getDoc, colList, publicUrl, onFault }) {
  db.exec(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, username TEXT NOT NULL, sub TEXT NOT NULL, created INTEGER NOT NULL);`)
  const kvGet = db.prepare('SELECT v FROM kv WHERE k = ?'), kvSet = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v')
  const subAdd = db.prepare('INSERT INTO push_subs (endpoint, username, sub, created) VALUES (?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET username = excluded.username, sub = excluded.sub')
  const subDel = db.prepare('DELETE FROM push_subs WHERE endpoint = ?'), subAll = db.prepare('SELECT endpoint, username, sub FROM push_subs')
  const subMine = db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE username = ?')

  let vapid = kvGet.get('vapid')?.v
  if (!vapid) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const j = publicKey.export({ format: 'jwk' })
    vapid = JSON.stringify({ jwk: privateKey.export({ format: 'jwk' }), pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')])) })
    kvSet.run('vapid', vapid)
  }
  vapid = JSON.parse(vapid)

  const cfg = () => ({ ...DEFAULTS, ...(getDoc('settings', 'monitor') || {}) })
  const cabins = () => Object.fromEntries(colList('cabins').map(c => [c._id, c]))
  const cabinName = (id, C = cabins()) => { const c = C[id] || {}; return c.name ? `${c.name} (${id})` : id }
  const occupied = (c, now = Date.now()) => !!(c && c.guest && (!c.guest.to || c.guest.to > now) && (!c.guest.from || c.guest.from < now + 6 * HOUR))

  /* ---------- push ---------- */
  async function pushAll(msg) {
    const body = JSON.stringify(msg)
    const subject = process.env.VAPID_SUBJECT || (kvGet.get('origin')?.v) || 'https://polarq.onrender.com'
    let sent = 0
    await Promise.all(subAll.all().map(async r => {
      try {
        const sub = JSON.parse(r.sub)
        const res = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: vapidHeader(sub.endpoint, vapid, subject), TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' }, body: encryptPush(body, sub), signal: AbortSignal.timeout(10000) })
        if (res.status === 404 || res.status === 410) subDel.run(r.endpoint)
        else if (res.ok) sent++
        else console.error('push', res.status, (await res.text()).slice(0, 200))
      } catch (e) { console.error('push', e.message) }
    }))
    return sent
  }
  const alarmPush = a => pushAll({ title: `${ALARM[a.kind].icon} ${a.title}`, body: a.detail, tag: a._id, url: '/valvonta' })

  /* ---------- alarms ---------- */
  const openAlarm = (sensorId, kind) => colList('alarms').find(a => a.sensor === sensorId && a.kind === kind && (a.status === 'open' || !a.clearedAt))
  function raise(s, kind, detail, value) {
    if (openAlarm(s._id, kind)) return null
    const C = cabins(), now = Date.now(), id = 'a' + now.toString(36) + randomBytes(3).toString('hex')
    const a = { cabin: s.cabin, sensor: s._id, kind, title: `${ALARM[kind].name}: ${cabinName(s.cabin, C)}`, detail, value, at: now, status: 'open', pushes: 1, guest: occupied(C[s.cabin], now), ...(s.sample ? { sample: true } : {}) }
    if (ALARM[kind].fault) {
      const fid = 'fs' + randomBytes(7).toString('hex')
      putDoc('faults', fid, { sled: s.cabin, kind: 'cabin', at: now, by: 'Anturi · ' + (s.name || KINDS[s.kind].name), items: [ALARM[kind].fault], sev: 'high', note: detail, status: 'open', fromSensor: true })
      a.fault = fid
    }
    putDoc('alarms', id, a)
    alarmPush({ _id: id, ...a }).catch(() => {})
    if (a.fault && onFault) onFault()
    return id
  }
  function clear(s, kind) {
    const a = openAlarm(s._id, kind)
    if (a && !a.clearedAt) putDoc('alarms', a._id, { ...strip(a), clearedAt: Date.now() })
  }
  const strip = d => { const { _id, ...x } = d; return x }

  function evaluate(s, now = Date.now()) {
    const c = cfg(), C = cabins(), cab = C[s.cabin], guest = occupied(cab, now)
    if (s.kind === 'temp' && typeof s.temp === 'number') {
      const limit = guest ? c.guestMin : c.emptyMin
      if (s.temp < limit) raise(s, 'kylma', `Sisälämpö ${String(s.temp).replace('.', ',')} °C, raja ${limit} °C. ${guest ? 'Mökissä on vieras.' : 'Mökki on tyhjä: putket voivat jäätyä.'}`, s.temp)
      else if (s.temp >= limit + 1) clear(s, 'kylma')
    }
    if (s.kind === 'leak' && typeof s.leak === 'boolean') {
      if (s.leak) raise(s, 'vuoto', `${s.name || 'Vesivuotoanturi'} havaitsi vettä klo ${hm(s.leakAt || now)}. Sulje vesi pääsulusta ja tarkista heti.${guest ? ' Mökissä on vieras.' : ''}`, true)
      else clear(s, 'vuoto')
    }
    if (s.kind === 'door' && typeof s.door === 'boolean') {
      if (s.door && s.openSince && now - s.openSince >= c.doorMin * MIN) raise(s, 'ovi', `${s.name || 'Ovi'} on ollut auki klo ${hm(s.openSince)} lähtien (${Math.round((now - s.openSince) / MIN)} min).${guest ? ' Mökissä on vieras.' : ' Mökki on tyhjä.'}`, true)
      else if (!s.door) clear(s, 'ovi')
    }
    if (s.kind === 'temp' && !s.sample && s.lastAt && now - s.lastAt > c.silentHours * HOUR) raise(s, 'hiljaa', `${s.name || KINDS[s.kind].name} ei ole lähettänyt lukemaa klo ${dmhm(s.lastAt)} jälkeen. Tarkista paristo ja verkkoyhteys.`, null)
    else if (s.lastAt && now - s.lastAt <= c.silentHours * HOUR) clear(s, 'hiljaa')
  }

  // A reading from a sensor (or a test button). Returns the stored sensor.
  function reading(id, values, now = Date.now()) {
    const s0 = getDoc('sensors', id); if (!s0) return null
    const s = { ...s0, lastAt: now }
    if (values.battery !== undefined) s.battery = values.battery
    if (values.temp !== undefined) { s.temp = values.temp; const cab = getDoc('cabins', s.cabin); if (cab) putDoc('cabins', s.cabin, { ...cab, temp: values.temp, tempAt: now }) }
    if (values.leak !== undefined) { if (values.leak && !s.leak) s.leakAt = now; s.leak = values.leak }
    if (values.door !== undefined) { if (values.door && (!s.door || values.openFor)) s.openSince = now - (values.openFor || 0) * MIN; if (!values.door) delete s.openSince; s.door = values.door }
    putDoc('sensors', id, s)
    evaluate({ _id: id, ...s }, now)
    return s
  }
  function byToken(token) { return colList('sensors').find(s => s.token === token) || null }

  // Every minute: doors left open, silent sensors, alarms nobody has acknowledged.
  function tick() {
    const now = Date.now(), c = cfg()
    for (const s of colList('sensors')) evaluate(s, now)
    for (const a of colList('alarms').filter(a => a.status === 'open' && !a.clearedAt && (a.pushes || 1) < 4 && now - (a.lastPush || a.at) >= c.repeatMin * MIN)) {
      putDoc('alarms', a._id, { ...strip(a), pushes: (a.pushes || 1) + 1, lastPush: now })
      pushAll({ title: `⚠️ Kuittaamatta: ${a.title}`, body: a.detail, tag: a._id, url: '/valvonta' }).catch(() => {})
    }
  }

  function ack(id, user) {
    const a = getDoc('alarms', id); if (!a || a.status !== 'open') return 'Hälytys on jo kuitattu.'
    putDoc('alarms', id, { ...a, status: 'ack', ackBy: user.name, ackAt: Date.now() })
    return `Kuitattu: ${a.title}. Muut näkevät, että ${user.name.split(' ')[0]} hoitaa tämän.`
  }
  const openCount = () => colList('alarms').filter(a => a.status === 'open').length

  function addSensor({ cabin, kind, name }) {
    const id = 's' + randomBytes(5).toString('hex')
    putDoc('sensors', id, { cabin, kind, name: name || KINDS[kind].name, token: randomBytes(16).toString('hex'), created: Date.now() })
    return id
  }

  // Example sensors for the sample company, so the page has something to show.
  function seedSample() {
    const co = getDoc('settings', 'company')
    if (!co || !co.sample || getDoc('settings', 'monitorsample')) return
    const now = Date.now()
    for (const c of colList('cabins')) {
      const n = c._id.replace(/\D/g, '')
      putDoc('sensors', 'smp-t' + n, { cabin: c._id, kind: 'temp', name: 'Olohuone', token: randomBytes(16).toString('hex'), temp: typeof c.temp === 'number' ? c.temp : 20, lastAt: now - 9 * MIN, battery: 90 - Number(n) * 7, created: now, sample: true })
      putDoc('sensors', 'smp-l' + n, { cabin: c._id, kind: 'leak', name: 'Kylpyhuoneen lattia', token: randomBytes(16).toString('hex'), leak: false, lastAt: now - 3 * HOUR, battery: 80, created: now, sample: true })
      putDoc('sensors', 'smp-d' + n, { cabin: c._id, kind: 'door', name: 'Ulko-ovi', token: randomBytes(16).toString('hex'), door: false, lastAt: now - 50 * MIN, battery: 75, created: now, sample: true })
    }
    putDoc('settings', 'monitorsample', { at: now, sample: true })
  }

  /* ---------- page ---------- */
  const tile = (s, C) => {
    const k = KINDS[s.kind] || {}, old = s.lastAt ? `${hm(s.lastAt)}` : 'ei vielä lukemia'
    let val = '–', bad = false
    if (s.kind === 'temp' && typeof s.temp === 'number') { val = String(s.temp.toFixed(1)).replace('.', ',') + ' °C'; bad = s.temp < (occupied(C[s.cabin]) ? cfg().guestMin : cfg().emptyMin) }
    if (s.kind === 'leak' && typeof s.leak === 'boolean') { val = s.leak ? 'VETTÄ!' : 'Kuiva'; bad = s.leak }
    if (s.kind === 'door' && typeof s.door === 'boolean') { val = s.door ? 'AUKI' : 'Kiinni'; bad = s.door }
    return `<div class="sens${bad ? ' bad' : ''}"><span aria-hidden="true">${k.icon || ''}</span><div><b>${esc(val)}</b><small>${esc(s.name || k.name)} · ${esc(old)}${typeof s.battery === 'number' && s.battery < 20 ? ' · 🔋 ' + s.battery + ' %' : ''}</small></div></div>`
  }
  function alarmCard(a, C, canAdmin) {
    const k = ALARM[a.kind] || {}, cab = C[a.cabin] || {}
    const phone = cab.guest && cab.guest.phone ? String(cab.guest.phone).replace(/[^0-9+]/g, '') : ''
    const state = a.status === 'ack' ? `<p class="ok">✓ ${esc(a.ackBy)} hoitaa (kuitattu klo ${hm(a.ackAt)})${a.clearedAt ? ` · tilanne normaali klo ${hm(a.clearedAt)}` : ''}</p>` : a.clearedAt ? `<p class="ok">Tilanne palautui normaaliksi klo ${hm(a.clearedAt)}. Kuittaa, kun olet tarkistanut.</p>` : ''
    return `<article class="card alarm${a.status === 'open' && !a.clearedAt ? ' live' : ''}"><div class="dh"><span class="ai" aria-hidden="true">${k.icon || '⚠️'}</span><div><small>${dmhm(a.at)}</small><h3>${esc(a.title)}</h3></div></div>
<p>${esc(a.detail)}</p>${a.fault ? '<p class="muted">Vika on kirjattu huoltoon. Mökkien huolto -agentti ehdottaa tekijää ja valmiin WhatsApp-viestin.</p>' : ''}${state}
<div class="sendrow">${a.status === 'open' ? `<form method="post" action="/valvonta"><input type="hidden" name="op" value="ack"><input type="hidden" name="id" value="${esc(a._id)}"><button>Kuittaa: hoidan tämän</button></form>` : ''}${phone ? `<a class="btn sec" href="tel:${esc(phone)}">Soita vieraalle</a>` : ''}${a.fault && canAdmin ? '<a class="btn sec" href="/agentit">Anna tekijälle</a>' : ''}</div></article>`
  }

  function page({ user, shell, canAdmin, msg = '', err = '', origin = '', show = '' }) {
    const C = cabins(), sensors = colList('sensors'), c = cfg(), now = Date.now()
    const alarms = colList('alarms').sort((a, b) => b.at - a.at)
    const live = alarms.filter(a => a.status === 'open' || (a.status === 'ack' && !a.clearedAt))
    const past = alarms.filter(a => !live.includes(a)).slice(0, 12)
    const mine = subMine.get(user.username).n
    const cabIds = [...new Set([...Object.keys(C), ...sensors.map(s => s.cabin)])].sort()
    const grid = cabIds.filter(id => sensors.some(s => s.cabin === id)).map(id => {
      const ss = sensors.filter(s => s.cabin === id).sort((a, b) => 'tld'.indexOf(a.kind[0]) - 'tld'.indexOf(b.kind[0]))
      const bad = live.some(a => a.cabin === id && a.status === 'open')
      return `<div class="card mcab${bad ? ' bad' : ''}"><div class="cabh"><b>${esc(C[id]?.name || id)}</b><small>${esc(id)} · ${occupied(C[id], now) ? 'vieras paikalla' : 'tyhjä'}</small></div>${ss.map(s => tile(s, C)).join('')}</div>`
    }).join('')
    const newSensor = show ? sensors.find(s => s._id === show) : null
    const urlOf = s => origin + '/anturi/' + s.token
    const setup = canAdmin ? `<details class="card"${newSensor ? ' open' : ''}><summary><b>Anturit ja asetukset</b></summary>
${newSensor ? `<div class="invite card"><h2>Anturi lisätty: ${esc(newSensor.name)}</h2><p class="muted">Liitä tämä osoite anturin sovellukseen. Osoite on salainen, älä jaa sitä.</p><label>Anturin osoite<input readonly value="${esc(urlOf(newSensor))}" onclick="this.select()"></label>${howTo(newSensor.kind, urlOf(newSensor))}</div>` : ''}
<form method="post" action="/valvonta"><input type="hidden" name="op" value="add"><h2>Lisää anturi</h2>
<div class="row"><label>Mökki<select name="cabin" required>${Object.keys(C).sort().map(id => `<option value="${esc(id)}">${esc(cabinName(id, C))}</option>`).join('')}</select></label>
<label>Anturi<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v.icon} ${esc(v.name)}</option>`).join('')}</select></label>
<label>Paikka<input name="name" maxlength="40" placeholder="Esim. Kylpyhuoneen lattia"></label></div><button>Lisää anturi</button></form>
<h2 style="margin-top:22px">Kaikki anturit (${sensors.length})</h2>
${sensors.sort((a, b) => a.cabin.localeCompare(b.cabin)).map(s => `<details class="user"><summary><span><b>${KINDS[s.kind]?.icon || ''} ${esc(cabinName(s.cabin, C))}</b> <small>${esc(s.name)}</small></span><small>${s.lastAt ? 'viimeksi ' + dmhm(s.lastAt) : 'ei lukemia'}${s.sample ? ' · esimerkki' : ''}</small></summary>
<label>Anturin osoite<input readonly value="${esc(urlOf(s))}" onclick="this.select()"></label>${howTo(s.kind, urlOf(s))}
<p class="muted">Kokeile hälytystä:</p><div class="sendrow">${testButtons(s)}</div>
<form method="post" action="/valvonta"><input type="hidden" name="op" value="del"><input type="hidden" name="id" value="${esc(s._id)}"><button class="danger small">Poista anturi</button></form></details>`).join('')}
<form method="post" action="/valvonta"><input type="hidden" name="op" value="cfg"><h2 style="margin-top:22px">Hälytysrajat</h2>
<div class="row"><label>Tyhjä mökki alle (°C)<input name="emptyMin" type="number" step="1" value="${c.emptyMin}"><small>Putkien jäätymisvaara</small></label>
<label>Vieras paikalla, alle (°C)<input name="guestMin" type="number" step="1" value="${c.guestMin}"></label>
<label>Ovi auki yli (min)<input name="doorMin" type="number" min="1" step="1" value="${c.doorMin}"></label></div><button class="sec">Tallenna rajat</button></form></details>` : ''
    return shell('Valvonta', `<p><a href="/#${canAdmin ? (user.roles.includes('johto') ? 'johto' : 'vastuu') : 'huolto'}">← Takaisin sovellukseen</a></p><h1>Mökkien valvonta</h1>
<p class="muted">Anturit kertovat, jos mökki on liian kylmä, lattialla on vettä tai ovi jää auki.</p>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
<div class="card push" id="push" data-key="${esc(vapid.pub)}" data-on="${mine ? 1 : 0}"><b>🔔 Hälytykset puhelimeen</b><p class="muted" data-msg>${mine ? 'Hälytykset tulevat ainakin yhteen laitteeseesi.' : 'Ota käyttöön, niin puhelin hälyttää heti, vaikka sovellus olisi kiinni.'}</p><div class="sendrow"><button type="button" data-push-on>Ota hälytykset käyttöön tässä puhelimessa</button>${mine ? '<button type="button" class="sec" data-push-test>Lähetä testihälytys</button>' : ''}</div></div>
${live.length ? `<h2>Hälytykset nyt (${live.length})</h2>${live.map(a => alarmCard(a, C, canAdmin)).join('')}` : '<div class="card allok"><h2>✓ Kaikki kunnossa</h2><p class="muted">Ei hälytyksiä. Tarkistus kerran minuutissa.</p></div>'}
${grid ? `<h2 style="margin-top:26px">Mökit</h2><div class="cabs">${grid}</div>` : `<div class="card"><h2>Ei vielä antureita</h2><p class="muted">${canAdmin ? 'Lisää ensimmäinen anturi alta.' : 'Vastuuhenkilö lisää anturit.'}</p></div>`}
${setup}
${past.length ? `<details class="card"><summary><b>Aiemmat hälytykset</b></summary>${past.map(a => `<p>${ALARM[a.kind]?.icon || ''} ${dmhm(a.at)} ${esc(a.title)}${a.ackBy ? ` · ${esc(a.ackBy)}` : ''}</p>`).join('')}</details>` : ''}
<script src="/valvonta.js"></script>`)
  }
  function testButtons(s) {
    const b = (vals, label) => `<form method="post" action="/valvonta"><input type="hidden" name="op" value="test"><input type="hidden" name="id" value="${esc(s._id)}">${Object.entries(vals).map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`).join('')}<button class="sec small">${label}</button></form>`
    if (s.kind === 'temp') return b({ temp: 4 }, 'Mökki kylmä (4 °C)') + b({ temp: 21 }, 'Normaali (21 °C)')
    if (s.kind === 'leak') return b({ leak: 1 }, 'Vettä lattialla') + b({ leak: 0 }, 'Kuiva')
    return b({ door: 'open' }, 'Ovi jäänyt auki') + b({ door: 'closed' }, 'Ovi kiinni')
  }
  function howTo(kind, url) {
    const ex = kind === 'temp' ? `${url}?temp=\${ev.tC}` : kind === 'leak' ? `${url}?leak=1</code> (vuoto) ja <code>${url}?leak=0` : `${url}?door=open</code> (aukeaa) ja <code>${url}?door=closed`
    return `<details class="how"><summary>Näin liität anturin</summary><ol>
<li>Sopivat anturit: esimerkiksi Shelly H&amp;T (lämpö), Shelly Flood (vesivuoto) ja Shelly Door/Window (ovi). Ne liitetään mökin WLANiin Shelly-sovelluksella.</li>
<li>Avaa anturin asetuksista <b>Actions</b> tai <b>Webhooks</b> ja lisää osoite: <code>${ex}</code></li>
<li>Muut anturit: lähetä lukema tähän osoitteeseen (GET tai POST), esim. <code>?temp=21.5</code>, <code>?leak=1</code> tai <code>?door=open</code>. JSON käy myös: <code>{"temp": 21.5}</code>.</li>
<li>Kokeile: lukema näkyy tällä sivulla heti.</li></ol></details>`
  }

  return { reading, byToken, tick, ack, addSensor, seedSample, page, openCount, pushAll, vapidPublic: vapid.pub, cfg, evaluate,
    subscribe: (username, sub, origin) => { subAdd.run(sub.endpoint, username, JSON.stringify(sub), Date.now()); if (origin && /^https:/.test(origin)) kvSet.run('origin', origin) },
    unsubscribe: endpoint => subDel.run(endpoint), parse: parseReading }
}
