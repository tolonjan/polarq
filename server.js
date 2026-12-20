// PolarQ server: one Node process, no dependencies.
// Serves the app, keeps data in SQLite, handles staff sign-in and roles,
// lets guests send fault reports and restaurant requests without signing in.
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data')
mkdirSync(DATA_DIR, { recursive: true })
const PORT = Number(process.env.PORT || 8080)
const HOST = process.env.HOST || '0.0.0.0'
const SECURE = process.env.NODE_ENV === 'production' || process.env.SECURE_COOKIE === '1'
const AI_KEY = process.env.ANTHROPIC_API_KEY || ''
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5'

/* ---------- roles ---------- */
export const ROLES = {
  asiakas: 'Asiakas', opas: 'Opas', huolto: 'Huolto', ravintola: 'Ravintola', vastuu: 'Vastuuhenkilö', johto: 'Johto'
}
const COLS = ['fleet', 'checks', 'faults', 'incidents', 'acks', 'settings', 'cabins', 'turns', 'types', 'assets', 'logs', 'tasks', 'tables', 'rreq', 'groups', 'aiq']
const canWrite = u => !!u && u.roles.some(r => r !== 'asiakas')
const isAdmin = u => !!u && u.roles.includes('johto')

/* ---------- database ---------- */
const db = new DatabaseSync(join(DATA_DIR, 'polarq.db'))
// Keep a strong reference: older Node 22 releases close an unreferenced database and finalize its statements.
globalThis.__polarqDb = db
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, dev TEXT, updated INTEGER NOT NULL, PRIMARY KEY (col, id));
  CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, roles TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);
`)
const q = {
  allDocs: db.prepare('SELECT col, id, data, dev FROM docs'),
  getDoc: db.prepare('SELECT data, dev FROM docs WHERE col = ? AND id = ?'),
  putDoc: db.prepare('INSERT INTO docs (col, id, data, dev, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
  delDoc: db.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
  countDocs: db.prepare('SELECT COUNT(*) AS n FROM docs'),
  putBlob: db.prepare('INSERT INTO blobs (id, type, data, created) VALUES (?, ?, ?, ?)'),
  getBlob: db.prepare('SELECT type, data FROM blobs WHERE id = ?'),
  users: db.prepare('SELECT username, name, roles, created FROM users ORDER BY name'),
  user: db.prepare('SELECT * FROM users WHERE username = ?'),
  countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
  addUser: db.prepare('INSERT INTO users (username, name, hash, roles, created) VALUES (?, ?, ?, ?, ?)'),
  setUser: db.prepare('UPDATE users SET name = ?, roles = ? WHERE username = ?'),
  setPass: db.prepare('UPDATE users SET hash = ? WHERE username = ?'),
  delUser: db.prepare('DELETE FROM users WHERE username = ?'),
  addSession: db.prepare('INSERT INTO sessions (token, username, expires) VALUES (?, ?, ?)'),
  session: db.prepare('SELECT s.username, s.expires, u.name, u.roles FROM sessions s JOIN users u ON u.username = s.username WHERE s.token = ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  delUserSessions: db.prepare('DELETE FROM sessions WHERE username = ?'),
  oldSessions: db.prepare('DELETE FROM sessions WHERE expires < ?')
}

// Example data on first start, moved forward so that "today" in the sample is today.
if (q.countDocs.get().n === 0 && process.env.SEED !== '0') {
  const seedFile = join(ROOT, 'data', 'seed.json')
  if (existsSync(seedFile)) {
    const seed = JSON.parse(readFileSync(seedFile, 'utf8'))
    const DAY = 86400000
    const seedDay = Date.UTC(2026, 11, 20)
    const shift = Math.max(0, Math.floor((Date.now() - seedDay) / DAY)) * DAY
    const move = v => typeof v === 'number' && v > 1.7e12 && v < 1.9e12 ? v + shift
      : Array.isArray(v) ? v.map(move) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, move(x)])) : v
    db.exec('BEGIN')
    for (const [path, data] of Object.entries(seed)) {
      const [col, id] = path.split('/')
      if (COLS.includes(col) && data) q.putDoc.run(col, id, JSON.stringify(move(data)), null, Date.now())
    }
    db.exec('COMMIT')
    console.log('Esimerkkidata ladattu:', Object.keys(seed).length, 'dokumenttia')
  }
}

/* ---------- passwords and sessions ---------- */
const hashPass = p => { const salt = randomBytes(16); return salt.toString('hex') + ':' + scryptSync(p, salt, 32).toString('hex') }
const checkPass = (p, stored) => {
  const [salt, h] = String(stored).split(':')
  if (!salt || !h) return false
  const a = scryptSync(p, Buffer.from(salt, 'hex'), 32), b = Buffer.from(h, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}
const tokenHash = t => createHash('sha256').update(t).digest('hex')
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(/; */).filter(c => c.includes('=')).map(c => { const i = c.indexOf('='); let v = c.slice(i + 1); try { v = decodeURIComponent(v) } catch {} return [c.slice(0, i).trim(), v] }))
const SESSION_DAYS = 30
function currentUser(req) {
  const t = cookies(req).pq_s
  if (!t || !/^[a-f0-9]{64}$/.test(t)) return null
  const s = q.session.get(tokenHash(t))
  if (!s || s.expires < Date.now()) return null
  return { username: s.username, name: s.name, roles: JSON.parse(s.roles) }
}
function startSession(res, username) {
  const t = randomBytes(32).toString('hex')
  q.oldSessions.run(Date.now())
  q.addSession.run(tokenHash(t), username, Date.now() + SESSION_DAYS * 86400000)
  return 'pq_s=' + t + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_DAYS * 86400 + (SECURE ? '; Secure' : '')
}
// Guests get an anonymous device id, so they can follow their own reports.
function guestDevice(req, res) {
  let d = cookies(req).pq_d
  if (!d || !/^[a-f0-9]{32}$/.test(d)) {
    d = randomBytes(16).toString('hex')
    res.appendHeader?.('Set-Cookie', 'pq_d=' + d + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000' + (SECURE ? '; Secure' : ''))
  }
  return d
}

/* ---------- small rate limiter for public writes and sign-in ---------- */
const buckets = new Map()
function limited(key, max, windowMs) {
  const now = Date.now(), b = buckets.get(key) || { n: 0, t: now }
  if (now - b.t > windowMs) { b.n = 0; b.t = now }
  b.n++; buckets.set(key, b)
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.t > windowMs) buckets.delete(k)
  return b.n > max
}
const ip = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim()

/* ---------- what a guest may see and do ---------- */
const PUBLIC_SETTINGS = ['company', 'stay', 'restaurant']
function publicView(col, id, data, dev, myDev) {
  if (col === 'cabins') { if (data.guest) { const { name, phone, email, ...g } = data.guest; data = { ...data, guest: { ...g, name: String(name || '').split(' ')[0] } } } return data }
  if (col === 'tables' || col === 'types') return data
  if (col === 'settings') return PUBLIC_SETTINGS.includes(id) ? data : undefined
  if ((col === 'faults' || col === 'rreq' || col === 'aiq') && dev && dev === myDev) return data
  return undefined
}
function guestWriteOk(col, id, data, existing, myDev) {
  if (existing && existing.dev !== myDev) return false
  if (col === 'faults') return /^g[a-z0-9]{6,30}$/.test(id) && data.fromGuest === true && data.kind === 'cabin'
  if (col === 'rreq') return /^[a-z0-9]{6,30}$/i.test(id) && ['waiter', 'bill', 'allergy', 'question', 'reception'].includes(data.kind) && data.status === 'open'
  if (col === 'aiq') return /^[a-z0-9]{4,30}$/i.test(id) && ['cabin', 'menu'].includes(data.kind)
  return false
}

/* ---------- live updates (server-sent events) ---------- */
const streams = new Set()
function broadcast(col, id, data, dev) {
  for (const s of streams) {
    const d = data === null ? null : s.staff ? data : publicView(col, id, data, dev, s.dev)
    if (d === undefined) continue
    s.res.write('data: ' + JSON.stringify({ col, id, data: d }) + '\n\n')
  }
}
setInterval(() => { for (const s of streams) s.res.write(': ping\n\n') }, 25000)

/* ---------- helpers ---------- */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
}
const send = (res, status, type, body, extra = {}) => { res.writeHead(status, { 'Content-Type': type, ...SEC, ...extra }); res.end(body) }
const json = (res, status, obj, extra) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj), { 'Cache-Control': 'no-store', ...extra })
const redirect = (res, to, extra = {}) => { res.writeHead(303, { Location: to, ...extra }); res.end() }
async function readBody(req, max) {
  const chunks = []; let n = 0
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(new Error('too large'), { status: 413 }); chunks.push(c) }
  return Buffer.concat(chunks)
}
const form = async req => new URLSearchParams((await readBody(req, 100000)).toString('utf8'))
function sameOrigin(req) {
  const o = req.headers.origin
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  if (!o) return true
  try { return new URL(o).host === req.headers.host } catch { return false }
}

/* ---------- static files ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }
const PUB = join(ROOT, 'public')
const STATIC = new Map()
function file(name) {
  if (!STATIC.has(name) || process.env.NODE_ENV !== 'production') STATIC.set(name, readFileSync(join(PUB, name)))
  return STATIC.get(name)
}
const APP_VERSION = createHash('sha1').update(readFileSync(join(PUB, 'app.html'))).update(readFileSync(join(PUB, 'pq.js'))).digest('hex').slice(0, 10)

/* ---------- server-rendered pages (sign-in, users) ---------- */
function shell(title, body) {
  return `<!doctype html><html lang="fi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · PolarQ</title><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#090d17">
<link rel="icon" href="/icons/polarq-app-icon-32.png"><link rel="stylesheet" href="/pages.css"></head>
<body><header class="top"><a class="brand" href="/"><img src="/icons/polarq-symbol-dark.svg" alt="" width="30" height="30"><span>Polar<b>Q</b></span></a></header>
<main>${body}</main></body></html>`
}
const ROLE_HELP = {
  asiakas: 'Näkee mökit ja pöydät asiakkaan silmin',
  opas: 'Lähtötarkastukset, viat ja poikkeamat',
  huolto: 'Huollon tehtävälista ja korjaukset',
  ravintola: 'Pöytien pyynnöt, keittiö ja ruokalista',
  vastuu: 'Kaikki yksityiskohdat, kohteet, tagit ja raportit',
  johto: 'Tilannekuva, raportit ja käyttäjien hallinta'
}
function loginPage(msg = '', next = '', setup = false) {
  const n = `<input type="hidden" name="next" value="${esc(next)}">`
  if (setup) return shell('Aloitus', `<div class="card narrow"><h1>Tervetuloa PolarQ:hun</h1>
<p class="muted">Luo ensin johdon tunnus. Sillä voit lisätä muut käyttäjät.</p>${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}
<form method="post" action="/aloitus">
<label>Nimesi<input name="name" required maxlength="60" autocomplete="name"></label>
<label>Käyttäjätunnus<input name="username" required maxlength="40" autocapitalize="none" autocomplete="username" pattern="[A-Za-z0-9._-]{2,40}"></label>
<label>Salasana (vähintään 10 merkkiä)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
<label>Aloituskoodi<input name="code" required autocomplete="off"><small>Koodi on palvelimen asetuksissa (POLARQ_SETUP_CODE).</small></label>
<button>Luo tunnus ja kirjaudu</button></form></div>`)
  return shell('Kirjaudu', `<div class="card narrow"><h1>Kirjaudu</h1><p class="muted">Henkilökunnan kirjautuminen. Vieraat avaavat oman sivunsa mökin tai pöydän tagista.</p>
${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}
<form method="post" action="/kirjaudu">${n}
<label>Käyttäjätunnus<input name="username" required autocapitalize="none" autocomplete="username" autofocus></label>
<label>Salasana<input name="password" type="password" required autocomplete="current-password"></label>
<button>Kirjaudu</button></form></div>`)
}
function usersPage(me, msg = '', err = '') {
  const users = q.users.all().map(u => ({ ...u, roles: JSON.parse(u.roles) }))
  const boxes = (sel, name = 'roles') => Object.entries(ROLES).map(([k, v]) => `<label class="chk"><input type="checkbox" name="${name}" value="${k}" ${sel.includes(k) ? 'checked' : ''}><span><b>${v}</b><small>${ROLE_HELP[k]}</small></span></label>`).join('')
  return shell('Käyttäjät', `<p><a href="/#johto">← Takaisin sovellukseen</a></p><h1>Käyttäjät</h1>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
<div class="card"><h2>Lisää käyttäjä</h2><form method="post" action="/kayttajat">
<input type="hidden" name="op" value="add">
<div class="row"><label>Nimi<input name="name" required maxlength="60"></label>
<label>Käyttäjätunnus<input name="username" required maxlength="40" autocapitalize="none" pattern="[A-Za-z0-9._-]{2,40}"></label>
<label>Salasana (väh. 10 merkkiä)<input name="password" type="text" required minlength="10" autocomplete="off" value="${esc(randomBytes(6).toString('base64url'))}-${esc(randomBytes(3).toString('hex'))}"></label></div>
<fieldset><legend>Roolit</legend><div class="roles">${boxes(['opas'])}</div></fieldset>
<button>Lisää käyttäjä</button><p class="muted">Anna salasana käyttäjälle itse, esimerkiksi tekstiviestillä. Hän kirjautuu osoitteessa <b>/kirjaudu</b>.</p></form></div>
<h2 style="margin-top:28px">Kaikki käyttäjät (${users.length})</h2>
${users.map(u => `<details class="card user"><summary><span><b>${esc(u.name)}</b> <small>${esc(u.username)}</small></span><span class="tags">${u.roles.map(r => `<i>${esc(ROLES[r] || r)}</i>`).join('')}</span></summary>
<form method="post" action="/kayttajat"><input type="hidden" name="op" value="edit"><input type="hidden" name="username" value="${esc(u.username)}">
<label>Nimi<input name="name" required maxlength="60" value="${esc(u.name)}"></label>
<fieldset><legend>Roolit</legend><div class="roles">${boxes(u.roles)}</div></fieldset><button>Tallenna</button></form>
<form method="post" action="/kayttajat" class="row"><input type="hidden" name="op" value="pass"><input type="hidden" name="username" value="${esc(u.username)}">
<label>Uusi salasana<input name="password" type="text" minlength="10" required autocomplete="off"></label><button class="sec">Vaihda salasana</button></form>
${u.username !== me.username ? `<form method="post" action="/kayttajat"><input type="hidden" name="op" value="del"><input type="hidden" name="username" value="${esc(u.username)}"><button class="danger">Poista käyttäjä</button></form>` : '<p class="muted">Tämä olet sinä.</p>'}
</details>`).join('')}`)
}
const pickRoles = f => [...new Set(f.getAll('roles'))].filter(r => ROLES[r])

/* ---------- AI (optional, needs ANTHROPIC_API_KEY) ---------- */
async function askAI(prompt) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: 1200, messages: [{ role: 'user', content: String(prompt).slice(0, 60000) }] })
  })
  if (!r.ok) throw Object.assign(new Error('ai ' + r.status), { status: 502 })
  const d = await r.json()
  return (d.content || []).filter(c => c.type === 'text').map(c => c.text).join('')
}

/* ---------- request handling ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    const p = url.pathname, m = req.method
    if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(req)) return json(res, 403, { error: 'cross-site' })

    if (p === '/healthz') return send(res, 200, 'text/plain', 'ok')

    // Static assets
    const st = { '/pq.js': 'pq.js', '/sw.js': 'sw.js', '/pages.css': 'pages.css', '/manifest.webmanifest': 'manifest.webmanifest' }[p] || (/^\/icons\/[a-z0-9-]+\.(png|svg)$/.test(p) ? p.slice(1) : null)
    if (st && m === 'GET') {
      const extra = { 'Cache-Control': st.startsWith('icons/') ? 'public, max-age=604800' : 'no-cache' }
      if (st === 'sw.js') extra['Service-Worker-Allowed'] = '/'
      let body = file(st)
      if (st === 'sw.js') body = body.toString().replace('__VERSION__', APP_VERSION)
      return send(res, 200, TYPES[extname(st)], body, extra)
    }

    const user = currentUser(req)

    // The app itself
    if ((p === '/' || p === '/index.html' || p === '/app') && m === 'GET') {
      const dev = user ? null : guestDevice(req, res)
      const info = { user: user ? { name: user.name, username: user.username, roles: user.roles } : null, ai: !!AI_KEY, version: APP_VERSION, setup: q.countUsers.get().n === 0 }
      const html = file('app.html').toString().replace('<!--PQ_USER-->', `<script>window.PQ=${JSON.stringify(info).replace(/</g, '\\u003c')}</script>`)
      return send(res, 200, 'text/html; charset=utf-8', html, { 'Cache-Control': 'no-cache', ...(dev ? {} : {}) })
    }
    // Short tag addresses: /m/M-01, /k/K-01, /p/T-01, /o/MK-01
    const tag = p.match(/^\/(m|k|p|o)\/([A-Za-z0-9_-]{1,40})$/)
    if (tag && m === 'GET') return redirect(res, '/#' + { m: 'mokki-', k: 'kelkka-', p: 'poyta-', o: 'kohde-' }[tag[1]] + tag[2])

    // Sign-in
    if (p === '/kirjaudu') {
      if (q.countUsers.get().n === 0) return send(res, 200, 'text/html; charset=utf-8', loginPage('', '', true))
      const next = (m === 'GET' ? url.searchParams.get('next') : null) || ''
      if (m === 'GET') return send(res, 200, 'text/html; charset=utf-8', loginPage('', next), { 'Cache-Control': 'no-store' })
      const f = await form(req)
      const safeNext = /^#[A-Za-z0-9_-]{1,60}$/.test(f.get('next') || '') ? f.get('next') : ''
      if (limited('login:' + ip(req), 20, 15 * 60000)) return send(res, 429, 'text/html; charset=utf-8', loginPage('Liian monta yritystä. Odota vartti.', safeNext))
      const u = q.user.get(String(f.get('username') || '').trim().toLowerCase())
      if (!u || !checkPass(String(f.get('password') || ''), u.hash)) return send(res, 401, 'text/html; charset=utf-8', loginPage('Käyttäjätunnus tai salasana oli väärä.', safeNext))
      const roles = JSON.parse(u.roles)
      const home = safeNext || '#' + (roles.includes('johto') ? 'johto' : roles.includes('vastuu') ? 'vastuu' : roles.includes('opas') ? 'opas' : roles.includes('huolto') ? 'huolto' : roles.includes('ravintola') ? 'ravintola' : 'asiakas')
      return redirect(res, '/' + home, { 'Set-Cookie': startSession(res, u.username) })
    }
    if (p === '/aloitus' && m === 'POST') {
      if (q.countUsers.get().n !== 0) return redirect(res, '/kirjaudu')
      const f = await form(req)
      if (limited('setup:' + ip(req), 10, 15 * 60000)) return send(res, 429, 'text/plain', 'Odota hetki.')
      if (!SETUP_CODE || String(f.get('code') || '').trim() !== SETUP_CODE) return send(res, 403, 'text/html; charset=utf-8', loginPage('Aloituskoodi oli väärä.', '', true))
      const username = String(f.get('username') || '').trim().toLowerCase(), name = String(f.get('name') || '').trim(), pass = String(f.get('password') || '')
      if (!/^[a-z0-9._-]{2,40}$/.test(username) || !name || pass.length < 10) return send(res, 400, 'text/html; charset=utf-8', loginPage('Tarkista tiedot. Salasanassa vähintään 10 merkkiä.', '', true))
      q.addUser.run(username, name.slice(0, 60), hashPass(pass), JSON.stringify(['johto', 'vastuu']), Date.now())
      return redirect(res, '/#johto', { 'Set-Cookie': startSession(res, username) })
    }
    if (p === '/ulos') {
      const t = cookies(req).pq_s
      if (t) q.delSession.run(tokenHash(t))
      return send(res, 200, 'text/html; charset=utf-8', shell('Kirjauduttu ulos', `<div class="card narrow"><h1>Kirjauduit ulos</h1><p><a class="btn" href="/kirjaudu">Kirjaudu uudelleen</a></p></div><script src="/pq.js" data-logout></script>`),
        { 'Set-Cookie': 'pq_s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (SECURE ? '; Secure' : ''), 'Cache-Control': 'no-store' })
    }

    // User management (Johto)
    if (p === '/kayttajat') {
      if (!user) return redirect(res, '/kirjaudu')
      if (!isAdmin(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p>Käyttäjiä hallitsee johto.</p><p><a href="/">Takaisin</a></p></div>'))
      if (m === 'GET') return send(res, 200, 'text/html; charset=utf-8', usersPage(user), { 'Cache-Control': 'no-store' })
      const f = await form(req), op = f.get('op'), un = String(f.get('username') || '').trim().toLowerCase()
      const page = (msg, err) => send(res, err ? 400 : 200, 'text/html; charset=utf-8', usersPage(user, msg, err), { 'Cache-Control': 'no-store' })
      if (op === 'add') {
        const roles = pickRoles(f), name = String(f.get('name') || '').trim(), pass = String(f.get('password') || '')
        if (!/^[a-z0-9._-]{2,40}$/.test(un)) return page('', 'Käyttäjätunnuksessa saa olla kirjaimia a–z, numeroita, piste, viiva ja alaviiva.')
        if (q.user.get(un)) return page('', 'Tunnus on jo käytössä.')
        if (!name || pass.length < 10 || !roles.length) return page('', 'Anna nimi, vähintään 10 merkin salasana ja vähintään yksi rooli.')
        q.addUser.run(un, name.slice(0, 60), hashPass(pass), JSON.stringify(roles), Date.now())
        return page(`Lisätty ${name}. Tunnus: ${un}, salasana: ${pass}`)
      }
      const target = q.user.get(un)
      if (!target) return page('', 'Käyttäjää ei löytynyt.')
      if (op === 'edit') {
        let roles = pickRoles(f); const name = String(f.get('name') || '').trim()
        if (!name || !roles.length) return page('', 'Anna nimi ja vähintään yksi rooli.')
        if (un === user.username && !roles.includes('johto')) roles = [...roles, 'johto']
        q.setUser.run(name.slice(0, 60), JSON.stringify(roles), un)
        return page('Tallennettu: ' + name)
      }
      if (op === 'pass') {
        const pass = String(f.get('password') || '')
        if (pass.length < 10) return page('', 'Salasanassa pitää olla vähintään 10 merkkiä.')
        q.setPass.run(hashPass(pass), un); q.delUserSessions.run(un)
        return page(`Salasana vaihdettu käyttäjälle ${target.name}.`)
      }
      if (op === 'del' && un !== user.username) { q.delUser.run(un); q.delUserSessions.run(un); return page('Poistettu: ' + target.name) }
      return page('', 'Tuntematon toiminto.')
    }

    /* ---------- data API ---------- */
    if (p === '/api/snapshot' && m === 'GET') {
      const dev = user ? null : guestDevice(req, res)
      const staff = !!user
      const out = Object.fromEntries(COLS.map(c => [c, {}]))
      for (const r of q.allDocs.iterate()) {
        const d = JSON.parse(r.data)
        const v = staff ? d : publicView(r.col, r.id, d, r.dev, dev)
        if (v !== undefined && out[r.col]) out[r.col][r.id] = v
      }
      return json(res, 200, { docs: out, user: user ? { name: user.name, roles: user.roles } : null })
    }
    if (p === '/api/stream' && m === 'GET') {
      const dev = user ? null : guestDevice(req, res)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' })
      res.write('retry: 3000\n\n')
      const s = { res, staff: !!user, dev }
      streams.add(s)
      req.on('close', () => streams.delete(s))
      return
    }
    const dm = p.match(/^\/api\/doc\/([a-z]+)\/([A-Za-z0-9_.-]{1,80})$/)
    if (dm && (m === 'PUT' || m === 'DELETE')) {
      const [, col, id] = dm
      if (!COLS.includes(col)) return json(res, 404, { code: 'not_found' })
      const existing = q.getDoc.get(col, id)
      if (m === 'DELETE') {
        if (!canWrite(user)) return json(res, 403, { code: 'permission_denied' })
        q.delDoc.run(col, id); broadcast(col, id, null, existing?.dev)
        return json(res, 200, { ok: true })
      }
      let data
      try { data = JSON.parse((await readBody(req, 600000)).toString('utf8')) } catch (e) { return json(res, e.status || 400, { code: 'invalid_argument' }) }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return json(res, 400, { code: 'invalid_argument' })
      let dev = existing?.dev || null
      if (!canWrite(user)) {
        const myDev = guestDevice(req, res)
        if (limited('w:' + ip(req), 40, 10 * 60000)) return json(res, 429, { code: 'resource_exhausted' })
        if (!guestWriteOk(col, id, data, existing, myDev)) return json(res, 403, { code: 'permission_denied' })
        dev = myDev
        if (col === 'faults') data = { ...data, by: 'Vieras', status: existing ? JSON.parse(existing.data).status : 'open' }
      }
      q.putDoc.run(col, id, JSON.stringify(data), dev, Date.now())
      broadcast(col, id, data, dev)
      return json(res, 200, { ok: true })
    }
    if (p === '/api/blob' && m === 'POST') {
      const type = String(req.headers['content-type'] || '').split(';')[0]
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return json(res, 415, { code: 'invalid_argument' })
      if (!user && limited('b:' + ip(req), 15, 10 * 60000)) return json(res, 429, { code: 'resource_exhausted' })
      const body = await readBody(req, 3 * 1024 * 1024)
      const id = randomBytes(12).toString('hex')
      q.putBlob.run(id, type, body, Date.now())
      return json(res, 200, { id })
    }
    const bm = p.match(/^\/_blob\/([a-f0-9]{24})$/)
    if (bm && m === 'GET') {
      if (!user) return send(res, 403, 'text/plain', 'Kirjaudu')
      const b = q.getBlob.get(bm[1])
      if (!b) return send(res, 404, 'text/plain', 'Ei löytynyt')
      return send(res, 200, b.type, Buffer.from(b.data), { 'Cache-Control': 'private, max-age=31536000, immutable' })
    }
    if (p === '/api/ai' && m === 'POST') {
      if (!AI_KEY) return json(res, 503, { code: 'unavailable' })
      if (limited('ai:' + (user ? user.username : ip(req)), user ? 120 : 20, 60 * 60000)) return json(res, 429, { code: 'resource_exhausted' })
      const { prompt } = JSON.parse((await readBody(req, 200000)).toString('utf8'))
      return json(res, 200, { text: await askAI(prompt) })
    }
    if (p === '/api/me') return json(res, 200, { user })

    return send(res, 404, 'text/html; charset=utf-8', shell('Ei löytynyt', '<div class="card narrow"><h1>Sivua ei löytynyt</h1><p><a href="/">Etusivulle</a></p></div>'))
  } catch (e) {
    console.error(e)
    if (!res.headersSent) json(res, e.status || 500, { code: e.status === 413 ? 'invalid_argument' : 'internal', detail: String(e && e.message || e).slice(0, 200) })
    else res.end()
  }
})

const SETUP_CODE = process.env.POLARQ_SETUP_CODE || (q.countUsers.get().n === 0 ? randomBytes(4).toString('hex') : '')
server.listen(PORT, HOST, () => {
  console.log(`PolarQ käynnissä: http://${HOST}:${PORT}`)
  if (q.countUsers.get().n === 0) console.log('Ei vielä käyttäjiä. Avaa /kirjaudu ja käytä aloituskoodia: ' + SETUP_CODE)
})
