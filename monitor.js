// PolarQ remote monitoring: cabin sensors send readings to a secret address,
// PolarQ raises an alarm (cold cabin, water leak, door left open, power cut, smoke, carbon monoxide,
// sauna left on, heating fault, unlocked door, hot tub water, damp, snow load, running water, noise)
// and pushes the alarm to the phones of the people on duty.
// Alarms that need a repair also become cabin faults, so the Mökkien huolto agent
// offers them to the right person with a ready WhatsApp message.
import { randomBytes, createECDH, createHmac, createCipheriv, generateKeyPairSync, createPrivateKey, sign } from 'node:crypto'

const TZ = 'Europe/Helsinki'
const MIN = 60000, HOUR = 3600000
const hm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(t)
const dmhm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(t)
const hourNow = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(t))
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const b64u = b => Buffer.from(b).toString('base64url')
const fmt = (n, d = 1) => String(Number(n).toFixed(d)).replace('.', ',')
const mins = ms => { const m = Math.round(ms / MIN); return m < 90 ? m + ' min' : fmt(m / 60, 1) + ' h' }

/* ---------- what can be measured ---------- */
// Each reading field: aliases in the sensor message and its type.
const FIELDS = {
  temp: { num: true, keys: ['temp', 'temperature', 'tc', 't', 'lampo', 'lämpö'] },
  hum: { num: true, keys: ['hum', 'humidity', 'rh', 'kosteus'] },
  leak: { keys: ['leak', 'flood', 'water', 'vuoto', 'wet'] },
  door: { keys: ['door', 'open', 'ovi'] },
  power: { keys: ['power', 'mains', 'sahko', 'sähkö', 'online'] },
  smoke: { keys: ['smoke', 'fire', 'savu', 'palo'] },
  co: { num: true, bool: true, keys: ['co', 'ppm', 'haka', 'häkä'] },
  sauna: { keys: ['sauna', 'kiuas', 'heater'] },
  heat: { keys: ['heat', 'heating', 'lammitys', 'lämmitys', 'pump'] },
  lock: { keys: ['lock', 'locked', 'lukko', 'lukittu'] },
  ph: { num: true, keys: ['ph'] },
  cl: { num: true, keys: ['cl', 'chlorine', 'kloori'] },
  snow: { num: true, keys: ['snow', 'load', 'lumi', 'lumikuorma'] },
  flow: { num: true, keys: ['flow', 'lpm', 'virtaus'] },
  kwh: { num: true, keys: ['kwh', 'energy', 'total'] },
  watts: { num: true, keys: ['watts', 'w', 'apower', 'teho'] },
  presence: { keys: ['presence', 'occupancy', 'motion', 'liike', 'paikalla'] },
  noise: { num: true, keys: ['noise', 'db', 'dba', 'melu'] },
  battery: { num: true, keys: ['battery', 'bat', 'batt', 'akku'] }
}
export const KINDS = {
  temp: { icon: '🌡️', name: 'Lämpö ja kosteus', help: 'Mökki liian kylmä, liian kosteaa', main: 'temp', ex: '?temp=${ev.tC}&hum=${ev.rh}', dev: 'Shelly H&T' },
  leak: { icon: '💧', name: 'Vesivuoto', help: 'Vettä lattialla', main: 'leak', ex: '?leak=1 (vuoto) ja ?leak=0', dev: 'Shelly Flood' },
  door: { icon: '🚪', name: 'Ovi', help: 'Ovi jäi auki', main: 'door', ex: '?door=open ja ?door=closed', dev: 'Shelly Door/Window' },
  power: { icon: '⚡', name: 'Sähkökatko', help: 'Sähköt poikki: hälytys heti', main: 'power', ex: '?power=1 kerran 5 minuutissa, katkolla ?power=0', dev: 'Shelly Plus Plug tai mikä tahansa verkkovirralla toimiva laite' },
  smoke: { icon: '🔥', name: 'Palovaroitin', help: 'Savu: hälytys heti', main: 'smoke', ex: '?smoke=1 ja ?smoke=0', dev: 'Shelly Smoke tai yhdistettävä palovaroitin' },
  co: { icon: '☁️', name: 'Häkävaroitin', help: 'Häkää ilmassa: hälytys heti', main: 'co', ex: '?co=35 (ppm) tai ?co=alarm', dev: 'Wi-Fi-häkävaroitin' },
  sauna: { icon: '♨️', name: 'Sauna', help: 'Kiuas jäi päälle', main: 'sauna', ex: '?sauna=on ja ?sauna=off, tai lauteiden lämpö ?temp=72', dev: 'Kiukaan ohjain tai Shelly Pro 3EM' },
  heat: { icon: '🔆', name: 'Lämmitys', help: 'Lämpöpumppu tai patterit eivät käy', main: 'heat', ex: '?heat=on, ?heat=off tai ?heat=fault', dev: 'Lämpöpumpun Wi-Fi-ohjain tai Shelly-rele' },
  lock: { icon: '🔒', name: 'Älylukko', help: 'Tyhjä mökki lukitsematta', main: 'lock', ex: '?lock=locked ja ?lock=unlocked', dev: 'Nuki, Yale tai igloohome' },
  hottub: { icon: '🛁', name: 'Poreamme', help: 'Veden lämpö, pH ja kloori', main: 'temp', ex: '?temp=38&ph=7.4&cl=1.5', dev: 'Altaan Wi-Fi-vesimittari' },
  snow: { icon: '❄️', name: 'Lumikuorma', help: 'Katolla liikaa lunta', main: 'snow', ex: '?snow=120 (kg/m²)', dev: 'Kattovaaka tai lumikuorma-anturi' },
  water: { icon: '🚰', name: 'Vesimittari', help: 'Vesi virtaa jatkuvasti: piilovuoto tai auki jäänyt hana', main: 'flow', ex: '?flow=3.5 (l/min)', dev: 'Vesimittarin pulssilukija' },
  energy: { icon: '🔌', name: 'Sähkönkulutus', help: 'Kulutus mökeittäin', main: 'kwh', ex: '?kwh=1234.5&watts=2300', dev: 'Shelly Pro 3EM tai sähkömittarin lukija' },
  presence: { icon: '👤', name: 'Läsnäolo', help: 'Onko mökissä joku', main: 'presence', ex: '?presence=1 ja ?presence=0', dev: 'Shelly Motion tai läsnäoloanturi' },
  noise: { icon: '🔊', name: 'Melu', help: 'Desibelit hiljaisena aikana, ei äänitallennetta', main: 'noise', ex: '?noise=72 (dB)', dev: 'Desibelimittari, esim. Minut' }
}
const ALARM = {
  palo: { icon: '🔥', name: 'PALOVAROITIN', level: 3 },
  haka: { icon: '☁️', name: 'HÄKÄVAROITIN', level: 3 },
  vuoto: { icon: '💧', name: 'Vesivuoto', fault: 'Vesivuoto', level: 2 },
  sahko: { icon: '⚡', name: 'Sähkökatko', fault: 'Sähkökatko', level: 2 },
  kylma: { icon: '🥶', name: 'Mökki on liian kylmä', fault: 'Lämmitys', level: 2 },
  lammitys: { icon: '🔆', name: 'Lämmitys ei käy', fault: 'Lämmitys ei käy', level: 2 },
  sauna: { icon: '♨️', name: 'Sauna jäi päälle', level: 2 },
  virtaus: { icon: '🚰', name: 'Vesi virtaa jatkuvasti', fault: 'Vesivuoto tai vuotava hana', level: 2 },
  ovi: { icon: '🚪', name: 'Ovi jäi auki', level: 1 },
  lukko: { icon: '🔓', name: 'Mökki lukitsematta', level: 1 },
  poreamme: { icon: '🛁', name: 'Poreammeen vesi', fault: 'Poreammeen vedenlaatu', level: 1 },
  kosteus: { icon: '💦', name: 'Liian kosteaa', level: 1 },
  lumi: { icon: '❄️', name: 'Lumikuorma katolla', fault: 'Lumenpudotus katolta', level: 1 },
  melu: { icon: '🔊', name: 'Melua hiljaisena aikana', level: 1 },
  hiljaa: { icon: '📵', name: 'Anturi ei vastaa', level: 1 }
}
export const DEFAULTS = {
  emptyMin: 8, guestMin: 18, doorMin: 10, silentHours: 12, repeatMin: 30, powerSilentMin: 15, coMax: 50, saunaMaxMin: 180, saunaOnTemp: 50,
  heatOffMin: 180, lockMin: 15, tubMax: 40, phMin: 7.0, phMax: 7.8, clMin: 0.5, clMax: 3, humMax: 80, humMin: 120, snowMax: 150, flowMaxMin: 60, noiseMax: 80, noiseMin: 10, quietFrom: 22, quietTo: 7
}
// Alarm limits on the page: [key, label, help]
const LIMITS = [
  ['emptyMin', 'Tyhjä mökki alle (°C)', 'Putkien jäätymisvaara'], ['guestMin', 'Vieras paikalla, alle (°C)'], ['doorMin', 'Ovi auki yli (min)'],
  ['powerSilentMin', 'Sähkökatko: laite hiljaa yli (min)'], ['coMax', 'Häkä yli (ppm)'], ['saunaMaxMin', 'Sauna päällä yli (min)'], ['heatOffMin', 'Lämmitys pysähdyksissä yli (min)'],
  ['lockMin', 'Tyhjä mökki lukitsematta yli (min)'], ['tubMax', 'Poreamme kuumempi kuin (°C)'], ['phMin', 'Poreamme pH vähintään'], ['phMax', 'Poreamme pH enintään'],
  ['clMin', 'Kloori vähintään (mg/l)'], ['clMax', 'Kloori enintään (mg/l)'], ['humMax', 'Kosteus yli (%)'], ['snowMax', 'Lumikuorma yli (kg/m²)'],
  ['flowMaxMin', 'Vesi virtaa yhtäjaksoisesti yli (min)'], ['noiseMax', 'Melu yli (dB) klo 22–7']
]
export const MONITOR_COLS = ['sensors', 'alarms']

/* ---------- reading a sensor message ---------- */
// Works with plain URLs (Shelly actions: ?leak=1, ?door=open, ?temp=${ev.tC}), form posts and JSON.
const truthy = v => v === true || /^(1|true|on|yes|kylla|kyllä|open|opened|auki|wet|flood|alarm|detected|locked|lukossa|lukittu|running|fault|error|vika|smoke|fire|present|occupied)$/i.test(String(v).trim())
const falsy = v => v === false || /^(0|false|off|no|ei|close|closed|kiinni|dry|kuiva|ok|normal|gone|clear|unlocked|auki-lukko|stopped|none|absent|empty|tyhjä)$/i.test(String(v).trim())
export function parseReading(kind, params) {
  const p = {}
  for (const [k, v] of Object.entries(params || {})) if (v !== null && v !== undefined && typeof v !== 'object') p[String(k).toLowerCase()] = v
  const main = (KINDS[kind] || {}).main
  const out = {}
  for (const [f, def] of Object.entries(FIELDS)) {
    const keys = f === main ? [...def.keys, 'value', 'v', 'state', 'event'] : def.keys
    let raw; for (const k of keys) if (p[k] !== undefined && p[k] !== '') { raw = p[k]; break }
    if (raw === undefined) continue
    const n = Number(String(raw).replace(',', '.'))
    if (def.num && Number.isFinite(n) && String(raw).trim() !== '') out[f] = Math.round(n * 100) / 100
    else if ((!def.num || def.bool) && (truthy(raw) || falsy(raw))) {
      // "lock=unlocked" is false, "lock=locked" is true; "heat=fault" marks a fault
      if (f === 'lock') out.lock = /^(1|true|on|yes|locked|lukossa|lukittu)$/i.test(String(raw).trim())
      else if (f === 'heat' && /^(fault|error|vika)$/i.test(String(raw).trim())) { out.heat = false; out.heatErr = true }
      else out[f] = truthy(raw)
      if (f === 'heat' && out.heatErr === undefined) out.heatErr = false
    }
  }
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
  // Staff phones only: guests (username "v:<stay>") get their own messages through pushTo.
  const pushAll = msg => pushSubs(subAll.all().filter(r => !r.username.startsWith('v:')), msg)
  const pushTo = (username, msg) => pushSubs(subAll.all().filter(r => r.username === username), msg)
  async function pushSubs(rows, msg) {
    const body = JSON.stringify(msg)
    const subject = process.env.VAPID_SUBJECT || (kvGet.get('origin')?.v) || 'https://polarq.onrender.com'
    let sent = 0
    await Promise.all(rows.map(async r => {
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
  const strip = d => { const { _id, ...x } = d; return x }
  const openAlarm = (sensorId, kind) => colList('alarms').find(a => a.sensor === sensorId && a.kind === kind && (a.status === 'open' || !a.clearedAt))
  function raise(s, kind, detail, value) {
    if (openAlarm(s._id, kind)) return null
    const C = cabins(), now = Date.now(), id = 'a' + now.toString(36) + randomBytes(3).toString('hex'), A = ALARM[kind]
    const a = { cabin: s.cabin, sensor: s._id, kind, level: A.level, title: `${A.name}: ${cabinName(s.cabin, C)}`, detail, value, at: now, status: 'open', pushes: 1, guest: occupied(C[s.cabin], now), ...(s.sample ? { sample: true } : {}) }
    if (A.fault) {
      const fid = 'fs' + randomBytes(7).toString('hex')
      putDoc('faults', fid, { sled: s.cabin, kind: 'cabin', at: now, by: 'Anturi · ' + (s.name || KINDS[s.kind].name), items: [A.fault], sev: A.level >= 2 ? 'high' : 'mid', note: detail, status: 'open', fromSensor: true })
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

  function evaluate(s, now = Date.now()) {
    const c = cfg(), C = cabins(), guest = occupied(C[s.cabin], now)
    const who = guest ? ' Mökissä on vieras.' : ' Mökki on tyhjä.'
    const nm = s.name || KINDS[s.kind]?.name || 'Anturi'
    const fresh = s.lastAt && now - s.lastAt <= c.silentHours * HOUR
    const rule = (kind, bad, ok, detail, value) => bad ? raise(s, kind, detail(), value) : ok ? clear(s, kind) : null
    switch (s.kind) {
      case 'temp': {
        const limit = guest ? c.guestMin : c.emptyMin
        if (typeof s.temp === 'number') rule('kylma', s.temp < limit, s.temp >= limit + 1, () => `Sisälämpö ${fmt(s.temp)} °C, raja ${limit} °C.${guest ? ' Mökissä on vieras.' : ' Mökki on tyhjä: putket voivat jäätyä.'}`, s.temp)
        break
      }
      case 'leak': if (typeof s.leak === 'boolean') rule('vuoto', s.leak, !s.leak, () => `${nm} havaitsi vettä klo ${hm(s.leakAt || now)}. Sulje vesi pääsulusta ja tarkista heti.${guest ? ' Mökissä on vieras.' : ''}`, true); break
      case 'door': if (typeof s.door === 'boolean') rule('ovi', s.door && s.doorSince && now - s.doorSince >= c.doorMin * MIN, !s.door, () => `${nm} on ollut auki klo ${hm(s.doorSince)} lähtien (${mins(now - s.doorSince)}).${who}`, true); break
      case 'power': {
        const off = s.power === false, silent = !s.sample && s.lastAt && now - s.lastAt >= c.powerSilentMin * MIN
        rule('sahko', off || silent, s.power === true && !silent, () => off ? `Sähköt katkesivat klo ${hm(s.powerSince || now)}. Lämmitys ei toimi: tarkista sulakkeet ja verkkoyhtiön katkokartta.${who}` : `Mökin laite ei ole vastannut klo ${hm(s.lastAt)} jälkeen: sähkö tai netti on poikki. Tarkista heti, ettei mökki jäähdy.${who}`, false)
        break
      }
      case 'smoke': if (typeof s.smoke === 'boolean') rule('palo', s.smoke, !s.smoke, () => `${nm} hälyttää. Soita heti vieraalle ja tarvittaessa 112.${who}`, true); break
      case 'co': {
        const bad = s.co === true || (typeof s.co === 'number' && s.co >= c.coMax)
        rule('haka', bad, s.co === false || (typeof s.co === 'number' && s.co < c.coMax / 2), () => `Häkää ${typeof s.co === 'number' ? s.co + ' ppm' : 'havaittu'}. Ihmiset ulos ja tuuleta, sulje tulisijan pelti vasta kun tuli on sammunut. Tarvittaessa 112.${who}`, s.co)
        break
      }
      case 'sauna': {
        const on = s.sauna === true || (typeof s.temp === 'number' && s.temp >= c.saunaOnTemp)
        rule('sauna', on && s.saunaSince && now - s.saunaSince >= c.saunaMaxMin * MIN, !on, () => `Kiuas on ollut päällä klo ${hm(s.saunaSince)} lähtien (${mins(now - s.saunaSince)})${typeof s.temp === 'number' ? `, lauteilla ${Math.round(s.temp)} °C` : ''}. Paloriski: tarkista ja sammuta.${who}`, true)
        break
      }
      case 'heat': rule('lammitys', s.heatErr === true || (s.heat === false && s.heatSince && now - s.heatSince >= c.heatOffMin * MIN), s.heat === true, () => s.heatErr ? `Lämmityslaite ilmoittaa viasta klo ${hm(now)}.${who}` : `Lämmitys on ollut pysähdyksissä klo ${hm(s.heatSince)} lähtien (${mins(now - s.heatSince)}). Mökki alkaa jäähtyä.${who}`, false); break
      case 'lock': if (typeof s.lock === 'boolean') rule('lukko', !s.lock && !guest && s.lockSince && now - s.lockSince >= c.lockMin * MIN, s.lock || guest, () => `Tyhjä mökki on ollut lukitsematta klo ${hm(s.lockSince)} lähtien. Lukitse sovelluksesta tai käy paikalla.`, false); break
      case 'hottub': {
        const bad = []
        if (typeof s.temp === 'number' && s.temp > c.tubMax) bad.push(`vesi ${fmt(s.temp)} °C (yli ${c.tubMax})`)
        if (typeof s.ph === 'number' && (s.ph < c.phMin || s.ph > c.phMax)) bad.push(`pH ${fmt(s.ph)} (sallittu ${fmt(c.phMin)}–${fmt(c.phMax)})`)
        if (typeof s.cl === 'number' && (s.cl < c.clMin || s.cl > c.clMax)) bad.push(`kloori ${fmt(s.cl)} mg/l (sallittu ${fmt(c.clMin)}–${fmt(c.clMax)})`)
        rule('poreamme', bad.length > 0, bad.length === 0 && (typeof s.ph === 'number' || typeof s.cl === 'number' || typeof s.temp === 'number'), () => `Poreammeen vesi: ${bad.join(', ')}. Älä päästä vieraita altaaseen ennen korjausta.${who}`, null)
        break
      }
      case 'snow': if (typeof s.snow === 'number') rule('lumi', s.snow >= c.snowMax, s.snow < c.snowMax * 0.9, () => `Katolla lunta ${Math.round(s.snow)} kg/m² (raja ${c.snowMax}). Tilaa lumenpudotus.`, s.snow); break
      case 'water': if (typeof s.flow === 'number') rule('virtaus', s.flow > 0 && s.flowSince && now - s.flowSince >= c.flowMaxMin * MIN, s.flow === 0, () => `Vesi on virrannut yhtäjaksoisesti klo ${hm(s.flowSince)} lähtien (${mins(now - s.flowSince)}, nyt ${fmt(s.flow)} l/min). Piilovuoto tai auki jäänyt hana.${who}`, s.flow); break
      case 'noise': {
        const h = hourNow(now), quiet = c.quietFrom > c.quietTo ? (h >= c.quietFrom || h < c.quietTo) : (h >= c.quietFrom && h < c.quietTo)
        if (typeof s.noise === 'number') rule('melu', quiet && s.noise >= c.noiseMax && s.noiseSince && now - s.noiseSince >= c.noiseMin * MIN, s.noise < c.noiseMax - 5 || !quiet, () => `Melua ${Math.round(s.noise)} dB klo ${hm(s.noiseSince)} lähtien hiljaisena aikana. Ääntä ei tallenneta.${who}`, s.noise)
        break
      }
    }
    // Damp: any sensor that reports humidity (not the sauna)
    if (typeof s.hum === 'number' && s.kind !== 'sauna') rule('kosteus', s.hum >= c.humMax && s.humSince && now - s.humSince >= c.humMin * MIN, s.hum < c.humMax - 5, () => `Ilmankosteus ${Math.round(s.hum)} % klo ${hm(s.humSince)} lähtien. Home- tai vuotoriski: tuuleta ja tarkista.${who}`, s.hum)
    // Silent sensors that should report regularly
    if (['temp', 'hottub', 'energy'].includes(s.kind) && !s.sample && s.lastAt) rule('hiljaa', !fresh, fresh, () => `${nm} ei ole lähettänyt lukemaa klo ${dmhm(s.lastAt)} jälkeen. Tarkista paristo ja verkkoyhteys.`, null)
  }

  // Fields that start a timer when they turn "on": door open, sauna on, heating stopped, unlocked, water flowing, loud, damp
  const TIMERS = {
    doorSince: s => s.door === true, saunaSince: s => s.sauna === true || (s.kind === 'sauna' && typeof s.temp === 'number' && s.temp >= cfg().saunaOnTemp),
    heatSince: s => s.heat === false, lockSince: s => s.lock === false, flowSince: s => typeof s.flow === 'number' && s.flow > 0,
    noiseSince: s => typeof s.noise === 'number' && s.noise >= cfg().noiseMax, humSince: s => typeof s.hum === 'number' && s.hum >= cfg().humMax,
    powerSince: s => s.power === false, leakAt: s => s.leak === true
  }
  // A reading from a sensor (or a test button). `ago` (minutes) backdates timers that start now, for tests.
  function reading(id, values, now = Date.now()) {
    const s0 = getDoc('sensors', id); if (!s0) return null
    const { ago = 0, ...vals } = values
    const s = { ...s0, ...vals, lastAt: now }
    for (const [k, on] of Object.entries(TIMERS)) {
      if (on(s) && (!on(s0) || !s0[k] || ago)) s[k] = now - ago * MIN
      else if (!on(s)) delete s[k]
    }
    if (typeof vals.kwh === 'number') { // energy today: remember the meter at the start of the day
      const day = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(now)
      if (s.kwhDay !== day) { s.kwhDay = day; s.kwhStart = typeof s0.kwh === 'number' ? s0.kwh : vals.kwh }
    }
    s.hist = [...(s0.hist || []), { at: now, ...vals }].slice(-48)
    if (typeof vals.temp === 'number' && s.kind === 'temp') { const cab = getDoc('cabins', s.cabin); if (cab) putDoc('cabins', s.cabin, { ...cab, temp: vals.temp, tempAt: now }) }
    putDoc('sensors', id, s)
    evaluate({ _id: id, ...s }, now)
    return s
  }
  function byToken(token) { return colList('sensors').find(s => s.token === token) || null }

  // Every minute: timers (door, sauna, water, noise...), silent sensors, alarms nobody has acknowledged.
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
  function ackCleared(user) {
    const list = colList('alarms').filter(a => a.status === 'open' && a.clearedAt)
    for (const a of list) putDoc('alarms', a._id, { ...strip(a), status: 'ack', ackBy: user.name, ackAt: Date.now() })
    return `Kuitattu ${list.length} palautunutta hälytystä.`
  }
  const openCount = () => colList('alarms').filter(a => a.status === 'open').length

  function addSensor({ cabin, kind, name }) {
    const id = 's' + randomBytes(5).toString('hex')
    putDoc('sensors', id, { cabin, kind, name: name || KINDS[kind].name, token: randomBytes(16).toString('hex'), created: Date.now() })
    return id
  }
  function saveCfg(get) {
    const c = cfg(), out = {}
    for (const [k] of LIMITS) { const x = Number(String(get(k) ?? '').replace(',', '.')); out[k] = Number.isFinite(x) && String(get(k) ?? '').trim() !== '' ? x : c[k] }
    for (const k of ['doorMin', 'powerSilentMin', 'saunaMaxMin', 'heatOffMin', 'lockMin', 'flowMaxMin']) out[k] = Math.max(1, out[k])
    putDoc('settings', 'monitor', { ...(getDoc('settings', 'monitor') || {}), ...out })
  }

  // Example sensors for the sample company, so the page has something to show.
  function seedSample() {
    const co = getDoc('settings', 'company')
    if (!co || !co.sample) return
    const now = Date.now(), tok = () => randomBytes(16).toString('hex')
    const put = (id, d) => { if (!getDoc('sensors', id)) putDoc('sensors', id, { token: tok(), created: now, sample: true, battery: 80, ...d }) }
    const cabs = colList('cabins').sort((a, b) => a._id.localeCompare(b._id))
    if (!getDoc('settings', 'monitorsample')) {
      for (const c of cabs) {
        const n = c._id.replace(/\D/g, '')
        put('smp-t' + n, { cabin: c._id, kind: 'temp', name: 'Olohuone', temp: typeof c.temp === 'number' ? c.temp : 20, lastAt: now - 9 * MIN })
        put('smp-l' + n, { cabin: c._id, kind: 'leak', name: 'Kylpyhuoneen lattia', leak: false, lastAt: now - 3 * HOUR })
        put('smp-d' + n, { cabin: c._id, kind: 'door', name: 'Ulko-ovi', door: false, lastAt: now - 50 * MIN })
      }
      putDoc('settings', 'monitorsample', { at: now, sample: true })
    }
    if (!getDoc('settings', 'monitorsample2')) {
      cabs.forEach((c, i) => {
        const n = c._id.replace(/\D/g, '')
        const t = getDoc('sensors', 'smp-t' + n); if (t && typeof t.hum !== 'number') putDoc('sensors', 'smp-t' + n, { ...t, hum: 38 + i * 3 })
        put('smp-p' + n, { cabin: c._id, kind: 'power', name: 'Sähkökeskus', power: true, lastAt: now - 2 * MIN })
        put('smp-s' + n, { cabin: c._id, kind: 'smoke', name: 'Palovaroitin', smoke: false, lastAt: now - 6 * HOUR })
        put('smp-k' + n, { cabin: c._id, kind: 'lock', name: 'Ulko-oven lukko', lock: true, lastAt: now - 40 * MIN })
        put('smp-e' + n, { cabin: c._id, kind: 'energy', name: 'Sähkömittari', kwh: 4210 + i * 530, kwhStart: 4210 + i * 530 - (18 + i * 4), kwhDay: new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(now), watts: 900 + i * 350, lastAt: now - 4 * MIN })
        if (i < 3) put('smp-sa' + n, { cabin: c._id, kind: 'sauna', name: 'Kiuas', sauna: false, temp: 24, lastAt: now - 25 * MIN })
        if (i < 2) put('smp-co' + n, { cabin: c._id, kind: 'co', name: 'Takkahuone', co: 0, lastAt: now - 30 * MIN })
        if (i < 2) put('smp-h' + n, { cabin: c._id, kind: 'heat', name: 'Ilmalämpöpumppu', heat: true, heatErr: false, lastAt: now - 12 * MIN })
      })
      const [a, b, d] = cabs
      if (a) put('smp-pa', { cabin: a._id, kind: 'hottub', name: 'Poreamme', temp: 37.5, ph: 7.4, cl: 1.4, lastAt: now - 15 * MIN })
      if (b) put('smp-w', { cabin: b._id, kind: 'water', name: 'Vesimittari', flow: 0, lastAt: now - 20 * MIN })
      if (b) put('smp-n', { cabin: b._id, kind: 'noise', name: 'Olohuone', noise: 41, lastAt: now - 5 * MIN })
      if (a) put('smp-pr', { cabin: a._id, kind: 'presence', name: 'Olohuone', presence: true, lastAt: now - 7 * MIN })
      if (d) put('smp-sn', { cabin: d._id, kind: 'snow', name: 'Katto', snow: 85, lastAt: now - HOUR })
      putDoc('settings', 'monitorsample2', { at: now, sample: true })
    }
  }

  /* ---------- page ---------- */
  function show(s, C) {
    const c = cfg(), guest = occupied(C[s.cabin]), now = Date.now()
    const B = (val, bad, plain) => ({ val, bad: !!bad, plain })
    switch (s.kind) {
      case 'temp': return typeof s.temp === 'number' ? B(`Lämpö ${fmt(s.temp)} °C${typeof s.hum === 'number' ? ` · kosteus ${Math.round(s.hum)} %` : ''}`, s.temp < (guest ? c.guestMin : c.emptyMin) || (s.hum || 0) >= c.humMax) : null
      case 'leak': return typeof s.leak === 'boolean' ? B(s.leak ? 'VESIVUOTO!' : 'Ei vesivuotoa', s.leak) : null
      case 'door': return typeof s.door === 'boolean' ? B(s.door ? 'Ovi AUKI' : 'Ovi kiinni', s.door) : null
      case 'power': return typeof s.power === 'boolean' ? B(s.power ? 'Sähköt päällä' : 'SÄHKÖKATKO', !s.power) : null
      case 'smoke': return typeof s.smoke === 'boolean' ? B(s.smoke ? 'SAVUA!' : 'Ei savua', s.smoke) : null
      case 'co': return s.co === undefined ? null : B(s.co === true ? 'HÄKÄÄ!' : s.co === false ? 'Ei häkää' : `${s.co >= c.coMax ? 'HÄKÄÄ' : 'Häkä'} ${s.co} ppm`, s.co === true || s.co >= c.coMax)
      case 'sauna': { const on = s.sauna === true || (typeof s.temp === 'number' && s.temp >= c.saunaOnTemp); return B((on ? 'Sauna päällä' + (s.saunaSince ? ' ' + mins(now - s.saunaSince) : '') : 'Sauna pois päältä') + (typeof s.temp === 'number' ? ` · ${Math.round(s.temp)} °C` : ''), on && s.saunaSince && now - s.saunaSince >= c.saunaMaxMin * MIN) }
      case 'heat': return s.heat === undefined ? null : B(s.heatErr ? 'Lämmitys: VIKA' : s.heat ? 'Lämmitys käy' : 'Lämmitys pysähdyksissä', s.heatErr || !s.heat)
      case 'lock': return typeof s.lock === 'boolean' ? B(s.lock ? 'Ovi lukossa' : 'Ovi lukitsematta', !s.lock && !guest) : null
      case 'hottub': { const p = []; if (typeof s.temp === 'number') p.push(fmt(s.temp) + ' °C'); if (typeof s.ph === 'number') p.push('pH ' + fmt(s.ph)); if (typeof s.cl === 'number') p.push('kloori ' + fmt(s.cl)); return p.length ? B('Poreamme ' + p.join(' · '), (s.temp > c.tubMax) || (typeof s.ph === 'number' && (s.ph < c.phMin || s.ph > c.phMax)) || (typeof s.cl === 'number' && (s.cl < c.clMin || s.cl > c.clMax))) : null }
      case 'snow': return typeof s.snow === 'number' ? B(`Lunta katolla ${Math.round(s.snow)} kg/m²`, s.snow >= c.snowMax) : null
      case 'water': return typeof s.flow === 'number' ? B(s.flow > 0 ? `Vesi virtaa ${fmt(s.flow)} l/min${s.flowSince ? ' · ' + mins(now - s.flowSince) : ''}` : 'Vesi ei virtaa', s.flow > 0 && s.flowSince && now - s.flowSince >= c.flowMaxMin * MIN) : null
      case 'energy': return typeof s.kwh === 'number' || typeof s.watts === 'number' ? B('Sähkö ' + [typeof s.watts === 'number' ? fmt(s.watts / 1000) + ' kW nyt' : '', typeof s.kwh === 'number' && typeof s.kwhStart === 'number' ? fmt(s.kwh - s.kwhStart) + ' kWh tänään' : typeof s.kwh === 'number' ? fmt(s.kwh, 0) + ' kWh' : ''].filter(Boolean).join(' · '), false, true) : null
      case 'presence': return typeof s.presence === 'boolean' ? B(s.presence ? 'Mökissä on joku' : 'Mökki on tyhjä', false, true) : null
      case 'noise': return typeof s.noise === 'number' ? B(`Melu ${Math.round(s.noise)} dB`, s.noise >= c.noiseMax) : null
    }
    return null
  }
  const tile = (s, C) => {
    const k = KINDS[s.kind] || {}, v = show(s, C) || { val: (k.name || 'Anturi') + ': ei vielä lukemia', bad: false, plain: true }
    return `<div class="sens${v.bad ? ' bad' : ''}"><span aria-hidden="true">${k.icon || ''}</span><div><b>${esc(v.val)}${v.bad ? ' ⚠️' : v.plain ? '' : ' <span class="okt">✓ OK</span>'}</b><small>${esc(s.name || k.name)}${s.lastAt ? ' · mitattu ' + hm(s.lastAt) : ''}${typeof s.battery === 'number' && s.battery < 20 ? ' · 🔋 ' + s.battery + ' %' : ''}</small></div></div>`
  }

  const ORDER = Object.keys(KINDS)
  function alarmCard(a, C, canAdmin) {
    const k = ALARM[a.kind] || {}, cab = C[a.cabin] || {}
    const phone = cab.guest && cab.guest.phone ? String(cab.guest.phone).replace(/[^0-9+]/g, '') : ''
    const state = a.status === 'ack' ? `<p class="ok">✓ ${esc(a.ackBy)} hoitaa (kuitattu klo ${hm(a.ackAt)})${a.clearedAt ? ` · tilanne normaali klo ${hm(a.clearedAt)}` : ''}</p>` : a.clearedAt ? `<p class="ok">Tilanne palautui normaaliksi klo ${hm(a.clearedAt)}. Kuittaa, kun olet tarkistanut.</p>` : ''
    return `<article class="card alarm${a.status === 'open' && !a.clearedAt ? ' live' : ''}${(ALARM[a.kind]?.level || 1) >= 3 ? ' crit' : ''}"><div class="dh"><span class="ai" aria-hidden="true">${k.icon || '⚠️'}</span><div><small>${dmhm(a.at)}</small><h3>${esc(a.title)}</h3></div></div>
<p>${esc(a.detail)}</p>${a.fault ? '<p class="muted">Vika on kirjattu huoltoon. Mökkien huolto -agentti ehdottaa tekijää ja valmiin WhatsApp-viestin.</p>' : ''}${state}
<div class="sendrow">${a.status === 'open' ? `<form method="post" action="/valvonta"><input type="hidden" name="op" value="ack"><input type="hidden" name="id" value="${esc(a._id)}"><button>Kuittaa: hoidan tämän</button></form>` : ''}${phone ? `<a class="btn sec" href="tel:${esc(phone)}">Soita vieraalle</a>` : ''}${a.fault && canAdmin ? '<a class="btn sec" href="/agentit">Anna tekijälle</a>' : ''}</div></article>`
  }

  function page({ user, shell, canAdmin, msg = '', err = '', origin = '', show = '', extra = () => '' }) {
    const C = cabins(), sensors = colList('sensors'), c = cfg(), now = Date.now()
    const alarms = colList('alarms').sort((a, b) => b.at - a.at)
    const live = alarms.filter(a => a.status === 'open' || (a.status === 'ack' && !a.clearedAt)).sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || (ALARM[b.kind]?.level || 1) - (ALARM[a.kind]?.level || 1) || b.at - a.at)
    const past = alarms.filter(a => !live.includes(a)).slice(0, 12)
    const mine = subMine.get(user.username).n
    const cabIds = [...new Set([...Object.keys(C), ...sensors.map(s => s.cabin)])].sort()
    const grid = cabIds.filter(id => sensors.some(s => s.cabin === id)).map(id => {
      const ss = sensors.filter(s => s.cabin === id).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
      const bad = live.some(a => a.cabin === id && a.status === 'open')
      return `<div class="card mcab${bad ? ' bad' : ''}"><div class="cabh"><b>${esc(C[id]?.name || id)}</b><small>${esc(id)} · ${occupied(C[id], now) ? 'vieras paikalla' : 'tyhjä'}</small></div><div class="sgrid">${ss.map(s => tile(s, C)).join('')}</div></div>`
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
<div class="row">${LIMITS.map(([k, l, h]) => `<label>${esc(l)}<input name="${k}" type="number" step="any" value="${c[k]}">${h ? `<small>${esc(h)}</small>` : ''}</label>`).join('')}</div><button class="sec">Tallenna rajat</button></form></details>` : ''
    return shell('Valvonta', `<p><a href="/#${canAdmin ? (user.roles.includes('johto') ? 'johto' : 'vastuu') : 'huolto'}">← Takaisin</a></p><h1>Mökkien valvonta</h1>
<p class="muted">Anturit kertovat heti sähkökatkosta, savusta, häästä, vesivuodosta, kylmästä mökistä, päälle jääneestä saunasta ja auki jääneestä ovesta.</p>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
<div class="card push" id="push" data-key="${esc(vapid.pub)}" data-on="${mine ? 1 : 0}"><b>🔔 Hälytykset puhelimeen</b><p class="muted" data-msg>${mine ? 'Hälytykset tulevat ainakin yhteen laitteeseesi.' : 'Ota käyttöön, niin puhelin hälyttää heti, vaikka sovellus olisi kiinni.'}</p><div class="sendrow"><button type="button" data-push-on>Ota hälytykset käyttöön tässä puhelimessa</button>${mine ? '<button type="button" class="sec" data-push-test>Lähetä testihälytys</button>' : ''}</div></div>
${live.length ? `<h2>Hälytykset nyt (${live.length})</h2>${live.filter(a => a.status === 'open' && a.clearedAt).length > 1 ? `<form method="post" action="/valvonta"><input type="hidden" name="op" value="ackcleared"><button class="sec">Kuittaa kaikki normaaliksi palautuneet (${live.filter(a => a.status === 'open' && a.clearedAt).length})</button></form>` : ''}${live.map(a => alarmCard(a, C, canAdmin)).join('')}` : '<div class="card allok"><h2>✓ Kaikki kunnossa</h2><p class="muted">Ei hälytyksiä. Tarkistus kerran minuutissa.</p></div>'}
${grid ? `<h2 style="margin-top:26px">Mökit</h2><div class="cabs">${grid}</div>` : `<div class="card"><h2>Ei vielä antureita</h2><p class="muted">${canAdmin ? 'Lisää ensimmäinen anturi alta.' : 'Vastuuhenkilö lisää anturit.'}</p></div>`}
${extra({ canAdmin, cabins: C })}
${setup}
${past.length ? `<details class="card"><summary><b>Aiemmat hälytykset</b></summary>${past.map(a => `<p>${ALARM[a.kind]?.icon || ''} ${dmhm(a.at)} ${esc(a.title)}${a.ackBy ? ` · ${esc(a.ackBy)}` : ''}</p>`).join('')}</details>` : ''}
<script src="/valvonta.js"></script>`)
  }
  const TESTS = {
    temp: [[{ temp: 4 }, 'Mökki kylmä (4 °C)'], [{ hum: 88, ago: 180 }, 'Kosteaa (88 %)'], [{ temp: 21, hum: 40 }, 'Normaali']],
    leak: [[{ leak: 1 }, 'Vettä lattialla'], [{ leak: 0 }, 'Kuiva']],
    door: [[{ door: 'open', ago: 60 }, 'Ovi jäänyt auki'], [{ door: 'closed' }, 'Ovi kiinni']],
    power: [[{ power: 0 }, 'Sähkökatko'], [{ power: 1 }, 'Sähköt palasivat']],
    smoke: [[{ smoke: 1 }, 'Savua'], [{ smoke: 0 }, 'Ei savua']],
    co: [[{ co: 120 }, 'Häkää 120 ppm'], [{ co: 0 }, 'Ei häkää']],
    sauna: [[{ sauna: 'on', temp: 85, ago: 240 }, 'Kiuas päällä 4 h'], [{ sauna: 'off', temp: 30 }, 'Kiuas pois']],
    heat: [[{ heat: 'fault' }, 'Lämmityksen vika'], [{ heat: 'on' }, 'Lämmitys käy']],
    lock: [[{ lock: 'unlocked', ago: 60 }, 'Lukitsematta'], [{ lock: 'locked' }, 'Lukossa']],
    hottub: [[{ temp: 38, ph: 8.2, cl: 0.2 }, 'Huono vesi'], [{ temp: 37.5, ph: 7.4, cl: 1.5 }, 'Hyvä vesi']],
    snow: [[{ snow: 190 }, 'Lunta 190 kg/m²'], [{ snow: 60 }, 'Lunta 60 kg/m²']],
    water: [[{ flow: 4, ago: 120 }, 'Vesi virrannut 2 h'], [{ flow: 0 }, 'Ei virtausta']],
    energy: [[{ kwh: 5000, watts: 3200 }, 'Lukema']],
    presence: [[{ presence: 1 }, 'Joku paikalla'], [{ presence: 0 }, 'Tyhjä']],
    noise: [[{ noise: 92, ago: 20 }, 'Melua 92 dB'], [{ noise: 40 }, 'Hiljaista']]
  }
  function testButtons(s) {
    const b = (vals, label) => `<form method="post" action="/valvonta"><input type="hidden" name="op" value="test"><input type="hidden" name="id" value="${esc(s._id)}">${Object.entries(vals).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}<button class="sec small">${esc(label)}</button></form>`
    return (TESTS[s.kind] || []).map(([v, l]) => b(v, l)).join('')
  }
  function howTo(kind, url) {
    const k = KINDS[kind] || {}
    const ex = String(k.ex || '').split(/ (?:ja|tai) |, /).map(x => x.match(/\?[^ ]+/)).filter(Boolean).map(m => `<code>${esc(url + m[0])}</code>`).join(' · ')
    return `<details class="how"><summary>Näin liität anturin</summary><ol>
<li>Sopiva laite: ${esc(k.dev || 'mikä tahansa anturi, joka osaa kutsua osoitetta')}. Liitä se mökin WLANiin valmistajan sovelluksella.</li>
<li>Lisää laitteen asetuksiin (Actions, Webhooks tai HTTP-kutsu) osoite: ${ex}</li>
<li>Viesti voi olla GET, lomake tai JSON, esim. <code>${esc(k.ex || '')}</code>.</li>
<li>Kokeile: lukema näkyy tällä sivulla heti.</li></ol></details>`
  }

  return { reading, byToken, tick, ack, addSensor, seedSample, page, openCount, pushAll, pushTo, hasSub: username => subMine.get(username).n > 0, vapidPublic: vapid.pub, cfg, evaluate, saveCfg, ackCleared,
    subscribe: (username, sub, origin) => { subAdd.run(sub.endpoint, username, JSON.stringify(sub), Date.now()); if (origin && /^https:/.test(origin)) kvSet.run('origin', origin) },
    unsubscribe: endpoint => subDel.run(endpoint), parse: parseReading }
}
