// PolarQ server: one Node process, no dependencies.
// Serves the app, keeps data in SQLite, handles staff sign-in and roles,
// lets guests send fault reports and restaurant requests without signing in.
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setupAgents } from './agents.js'
import { setupMonitor, KINDS } from './monitor.js'
import { setupLocks, localTime } from './locks.js'
import { setupReviews, WIDGET } from './reviews.js'
import { setupCabinOps, TRADES } from './cabinops.js'
import { setupStays } from './stay.js'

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
  asiakas: 'Asiakas', opas: 'Opas', huolto: 'Huolto', siivous: 'Siivous ja vaihto', korjaaja: 'Korjaaja', ravintola: 'Ravintola', vastuu: 'Vastuuhenkilö', johto: 'Johto'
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
  CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);
`)
for (const col of ['email', 'phone', 'trades']) { try { db.exec(`ALTER TABLE users ADD COLUMN ${col} TEXT`) } catch (e) { /* already there */ } }
const q = {
  allDocs: db.prepare('SELECT col, id, data, dev FROM docs'),
  getDoc: db.prepare('SELECT data, dev FROM docs WHERE col = ? AND id = ?'),
  putDoc: db.prepare('INSERT INTO docs (col, id, data, dev, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
  delDoc: db.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
  countDocs: db.prepare('SELECT COUNT(*) AS n FROM docs'),
  putBlob: db.prepare('INSERT INTO blobs (id, type, data, created) VALUES (?, ?, ?, ?)'),
  getBlob: db.prepare('SELECT type, data FROM blobs WHERE id = ?'),
  users: db.prepare('SELECT username, name, roles, created, email, phone, trades FROM users ORDER BY name'),
  setTrades: db.prepare('UPDATE users SET trades = ? WHERE username = ?'),
  setContact: db.prepare('UPDATE users SET email = ?, phone = ? WHERE username = ?'),
  addInvite: db.prepare('INSERT INTO invites (token, username, expires) VALUES (?, ?, ?)'),
  invite: db.prepare('SELECT i.username, i.expires, u.name FROM invites i JOIN users u ON u.username = i.username WHERE i.token = ?'),
  delInvites: db.prepare('DELETE FROM invites WHERE username = ?'),
  oldInvites: db.prepare('DELETE FROM invites WHERE expires < ?'),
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
  siivous: 'Mökkien vaihtopäivä: siivous, liinavaatteet, minibaari, sauna ja takka, vahingot kuvineen',
  korjaaja: 'Mökkien viat, talven työt ja määräaikaiset tarkastukset ammatin mukaan',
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
const INVITE_DAYS = 7
function newInvite(username) {
  const t = randomBytes(24).toString('hex')
  q.oldInvites.run(Date.now()); q.delInvites.run(username)
  q.addInvite.run(tokenHash(t), username, Date.now() + INVITE_DAYS * 86400000)
  return t
}
const baseUrl = req => (process.env.PUBLIC_URL || ((req.headers['x-forwarded-proto'] || (SECURE ? 'https' : 'http')) + '://' + req.headers.host)).replace(/\/$/, '')
function inviteBox(req, u, token) {
  const link = baseUrl(req) + '/kutsu/' + token
  const first = String(u.name).split(' ')[0]
  const text = `Hei ${first}! Sinut on lisätty PolarQ-sovellukseen. Avaa linkki ja valitse oma salasanasi: ${link}\nKäyttäjätunnuksesi on ${u.username}. Linkki on voimassa ${INVITE_DAYS} päivää.`
  const phone = String(u.phone || '').replace(/[^0-9]/g, '').replace(/^0/, '358')
  const wa = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text)
  const mail = 'mailto:' + encodeURIComponent(u.email || '') + '?subject=' + encodeURIComponent('Kutsu PolarQ-sovellukseen') + '&body=' + encodeURIComponent(text)
  return `<div class="card invite" id="kutsu"><h2>Lähetä kutsu: ${esc(u.name)}</h2>
<p class="muted">${esc(first)} avaa linkin ja valitsee itse salasanansa. Linkki toimii kerran ja on voimassa ${INVITE_DAYS} päivää.</p>
<div class="sendrow"><a class="btn wa" href="${esc(wa)}" target="_blank" rel="noopener">Lähetä WhatsAppilla</a><a class="btn sec" href="${esc(mail)}">Lähetä sähköpostilla</a></div>
<label>Tai kopioi linkki<input readonly value="${esc(link)}" onclick="this.select()"></label></div>`
}
function usersPage(req, me, msg = '', err = '', invite = null) {
  const users = q.users.all().map(u => ({ ...u, roles: JSON.parse(u.roles) }))
  const tradeBoxes = sel => `<fieldset><legend>Korjaajan ammatit</legend><small class="muted">Koskee Korjaaja-roolia. Agentti ohjaa viat näiden mukaan.</small><div class="roles">${Object.entries(TRADES).map(([k, v]) => `<label class="chk"><input type="checkbox" name="trades" value="${k}" ${sel.includes(k) ? 'checked' : ''}><span><b>${v}</b></span></label>`).join('')}</div></fieldset>`
  const boxes = (sel, name = 'roles') => Object.entries(ROLES).map(([k, v]) => `<label class="chk"><input type="checkbox" name="${name}" value="${k}" ${sel.includes(k) ? 'checked' : ''}><span><b>${v}</b><small>${ROLE_HELP[k]}</small></span></label>`).join('')
  return shell('Käyttäjät', `<p><a href="/#johto">← Takaisin</a></p><h1>Käyttäjät</h1>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
${invite ? inviteBox(req, invite.user, invite.token) : ''}
<div class="card"><h2>Kutsu uusi käyttäjä</h2><form method="post" action="/kayttajat">
<input type="hidden" name="op" value="add">
<div class="row"><label>Nimi<input name="name" required maxlength="60" placeholder="Esim. Aino Korhonen"></label>
<label>Käyttäjätunnus<input name="username" required maxlength="40" autocapitalize="none" pattern="[A-Za-z0-9._-]{2,40}" placeholder="Esim. aino"></label></div>
<div class="row"><label>Puhelin (WhatsApp)<input name="phone" type="tel" maxlength="30" placeholder="040 123 4567"><small>Valinnainen</small></label>
<label>Sähköposti<input name="email" type="email" maxlength="120" placeholder="aino@yritys.fi"><small>Valinnainen</small></label></div>
<fieldset><legend>Roolit</legend><div class="roles">${boxes(['opas'])}</div></fieldset>${tradeBoxes([])}
<button>Luo käyttäjä ja kutsu</button><p class="muted">Seuraavaksi voit lähettää kutsun WhatsAppilla tai sähköpostilla. Käyttäjä valitsee salasanansa itse.</p></form></div>
<h2 style="margin-top:28px">Kaikki käyttäjät (${users.length})</h2>
${users.map(u => `<details class="card user"><summary><span><b>${esc(u.name)}</b> <small>${esc(u.username)}</small></span><span class="tags">${u.roles.map(r => `<i>${esc(ROLES[r] || r)}</i>`).join('')}</span></summary>
<form method="post" action="/kayttajat"><input type="hidden" name="op" value="invite"><input type="hidden" name="username" value="${esc(u.username)}"><button>Lähetä kutsu (WhatsApp tai sähköposti)</button></form>
<form method="post" action="/kayttajat"><input type="hidden" name="op" value="edit"><input type="hidden" name="username" value="${esc(u.username)}">
<div class="row"><label>Nimi<input name="name" required maxlength="60" value="${esc(u.name)}"></label>
<label>Puhelin (WhatsApp)<input name="phone" type="tel" maxlength="30" value="${esc(u.phone || '')}"></label>
<label>Sähköposti<input name="email" type="email" maxlength="120" value="${esc(u.email || '')}"></label></div>
<fieldset><legend>Roolit</legend><div class="roles">${boxes(u.roles)}</div></fieldset>${tradeBoxes(JSON.parse(u.trades || '[]'))}<button class="sec">Tallenna muutokset</button></form>
${u.username !== me.username ? `<form method="post" action="/kayttajat"><input type="hidden" name="op" value="del"><input type="hidden" name="username" value="${esc(u.username)}"><button class="danger">Poista käyttäjä</button></form>` : '<p class="muted">Tämä olet sinä.</p>'}
</details>`).join('')}`)
}
function invitePage(name, username, msg = '') {
  return shell('Tervetuloa', `<div class="card narrow"><h1>Tervetuloa, ${esc(String(name).split(' ')[0])}!</h1>
<p class="muted">Valitse salasana PolarQ-sovellukseen. Käyttäjätunnuksesi on <b>${esc(username)}</b>.</p>${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}
<form method="post"><input type="text" name="username" value="${esc(username)}" autocomplete="username" hidden>
<label>Uusi salasana (vähintään 10 merkkiä)<input name="password" type="password" required minlength="10" autocomplete="new-password" autofocus></label>
<label>Salasana uudelleen<input name="password2" type="password" required minlength="10" autocomplete="new-password"></label>
<button>Tallenna ja kirjaudu</button></form></div>`)
}
const homeFor = roles => { const r = ['johto', 'vastuu', 'opas', 'huolto', 'ravintola', 'siivous', 'korjaaja'].find(r => roles.includes(r)); return r === 'siivous' ? '/vaihto' : r === 'korjaaja' ? '/korjaus' : '/#' + (r || 'asiakas') }
const pickTrades = f => [...new Set(f.getAll('trades'))].filter(t => TRADES[t])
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

/* ---------- cabin field work and agents ---------- */
const putAny = (col, id, data) => { q.putDoc.run(col, id, JSON.stringify(data), null, Date.now()); if (COLS.includes(col)) broadcast(col, id, data, null) }
const listUsers = () => q.users.all().map(u => ({ ...u, roles: JSON.parse(u.roles), trades: JSON.parse(u.trades || '[]') }))
const cabinOps = setupCabinOps({ db, putDoc: putAny, users: listUsers })
try { cabinOps.seedSample() } catch (e) { console.error('cabin sample', e) }
const agents = setupAgents({
  db, aiOn: !!AI_KEY, askAI, cabinOps,
  putDoc: (col, id, data) => { q.putDoc.run(col, id, JSON.stringify(data), null, Date.now()); if (COLS.includes(col)) broadcast(col, id, data, null) }
})
try { agents.seedSample() } catch (e) { console.error('agent sample', e) }
const runAgents = () => agents.runAll().catch(e => console.error('agents', e))
setTimeout(runAgents, 3000)
setInterval(runAgents, 30 * 60000)
const canAgents = u => !!u && u.roles.some(r => r === 'johto' || r === 'vastuu')

/* ---------- remote monitoring: cabin sensors and alarms ---------- */
const monitor = setupMonitor({
  db, putDoc: (col, id, data) => { q.putDoc.run(col, id, JSON.stringify(data), null, Date.now()); if (COLS.includes(col)) broadcast(col, id, data, null) },
  getDoc: agents.get, colList: agents.colList,
  onFault: () => setTimeout(() => agents.runAll('mokit').catch(e => console.error('agents', e)), 500)
})
try { monitor.seedSample() } catch (e) { console.error('monitor sample', e) }
setInterval(() => { try { monitor.tick() } catch (e) { console.error('monitor', e) } }, 60000)
/* ---------- guest services: the guest's own page /v/<token> and /vieraat for staff ---------- */
const stays = setupStays({ getDoc: agents.get, putDoc: putAny, colList: agents.colList, monitor, askAI: AI_KEY ? askAI : null })
try { stays.seedSample() } catch (e) { console.error('stay sample', e) }
setInterval(() => stays.tick().catch(e => console.error('stays', e)), 60000)
const canGuests = u => !!u && u.roles.some(r => ['johto', 'vastuu', 'huolto', 'ravintola'].includes(r))
const locks = setupLocks({ getDoc: agents.get, putDoc: putAny, colList: agents.colList, monitor, upcoming: stays.upcoming })
const syncLocks = () => locks.sync().catch(e => console.error('yale', e.message))
if (locks.on) { setTimeout(syncLocks, 5000); setInterval(syncLocks, 5 * 60000) }
const reviews = setupReviews({ getDoc: agents.get, putDoc: agents.putDoc, colList: agents.colList, onWeak: () => setTimeout(() => agents.runAll('vieraat').catch(e => console.error('agents', e)), 300) })
try { reviews.seedSample() } catch (e) { console.error('reviews sample', e) }
const canMonitor = u => !!u && u.roles.some(r => ['johto', 'vastuu', 'huolto', 'korjaaja'].includes(r))
const origin = req => (SECURE ? 'https://' : 'http://') + req.headers.host

/* ---------- request handling ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    const p = url.pathname, m = req.method
    if (m !== 'GET' && m !== 'HEAD' && !sameOrigin(req)) return json(res, 403, { error: 'cross-site' })

    if (p === '/healthz') return send(res, 200, 'text/plain', 'ok')

    // Static assets
    const st = { '/vieras.js': 'vieras.js', '/kentta.js': 'kentta.js', '/valvonta.js': 'valvonta.js', '/agentit.js': 'agentit.js', '/pq.js': 'pq.js', '/sw.js': 'sw.js', '/pages.css': 'pages.css', '/manifest.webmanifest': 'manifest.webmanifest' }[p] || (/^\/icons\/[a-z0-9-]+\.(png|svg)$/.test(p) ? p.slice(1) : null)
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
    if (tag && m === 'GET' && tag[1] === 'm') { // the guest's own page, if this phone has opened their link
      const sv = stays.byToken(cookies(req).pq_v), now = Date.now()
      if (sv && sv.cabin.toUpperCase() === tag[2].toUpperCase() && now > sv.from - 2 * 86400000 && now < sv.to + 86400000) return redirect(res, '/v/' + sv.token)
    }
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
      const home = safeNext ? '/' + safeNext : homeFor(roles)
      return redirect(res, home, { 'Set-Cookie': startSession(res, u.username) })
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

    // Invite link: the user picks their own password
    const im = p.match(/^\/kutsu\/([a-f0-9]{48})$/)
    if (im) {
      const inv = q.invite.get(tokenHash(im[1]))
      if (!inv || inv.expires < Date.now()) return send(res, 410, 'text/html; charset=utf-8', shell('Kutsu vanhentunut', '<div class="card narrow"><h1>Kutsu ei ole enää voimassa</h1><p class="muted">Pyydä esihenkilöltäsi uusi kutsu.</p><p><a class="btn" href="/kirjaudu">Kirjautumiseen</a></p></div>'), { 'Cache-Control': 'no-store' })
      if (m === 'GET') return send(res, 200, 'text/html; charset=utf-8', invitePage(inv.name, inv.username), { 'Cache-Control': 'no-store' })
      const f = await form(req), pass = String(f.get('password') || '')
      if (pass.length < 10) return send(res, 400, 'text/html; charset=utf-8', invitePage(inv.name, inv.username, 'Salasanassa pitää olla vähintään 10 merkkiä.'))
      if (pass !== String(f.get('password2') || '')) return send(res, 400, 'text/html; charset=utf-8', invitePage(inv.name, inv.username, 'Salasanat eivät olleet samat.'))
      q.setPass.run(hashPass(pass), inv.username); q.delInvites.run(inv.username); q.delUserSessions.run(inv.username)
      return redirect(res, homeFor(JSON.parse(q.user.get(inv.username).roles)), { 'Set-Cookie': startSession(res, inv.username) })
    }

    // User management (Johto)
    if (p === '/kayttajat') {
      if (!user) return redirect(res, '/kirjaudu')
      if (!isAdmin(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p>Käyttäjiä hallitsee johto.</p><p><a href="/">Takaisin</a></p></div>'))
      if (m === 'GET') return send(res, 200, 'text/html; charset=utf-8', usersPage(req, user), { 'Cache-Control': 'no-store' })
      const f = await form(req), op = f.get('op'), un = String(f.get('username') || '').trim().toLowerCase()
      const page = (msg, err, invite) => send(res, err ? 400 : 200, 'text/html; charset=utf-8', usersPage(req, user, msg, err, invite), { 'Cache-Control': 'no-store' })
      const contact = () => [String(f.get('email') || '').trim().slice(0, 120) || null, String(f.get('phone') || '').trim().slice(0, 30) || null]
      if (op === 'add') {
        const roles = pickRoles(f), name = String(f.get('name') || '').trim()
        if (!/^[a-z0-9._-]{2,40}$/.test(un)) return page('', 'Käyttäjätunnuksessa saa olla kirjaimia a–z, numeroita, piste, viiva ja alaviiva.')
        if (q.user.get(un)) return page('', 'Tunnus on jo käytössä.')
        if (!name || !roles.length) return page('', 'Anna nimi ja vähintään yksi rooli.')
        q.addUser.run(un, name.slice(0, 60), hashPass(randomBytes(24).toString('hex')), JSON.stringify(roles), Date.now())
        q.setContact.run(...contact(), un)
        q.setTrades.run(JSON.stringify(pickTrades(f)), un)
        return page(`Käyttäjä ${name} luotu. Lähetä hänelle kutsu alta.`, '', { user: q.user.get(un), token: newInvite(un) })
      }
      const target = q.user.get(un)
      if (!target) return page('', 'Käyttäjää ei löytynyt.')
      if (op === 'invite') return page('', '', { user: target, token: newInvite(un) })
      if (op === 'edit') {
        let roles = pickRoles(f); const name = String(f.get('name') || '').trim()
        if (!name || !roles.length) return page('', 'Anna nimi ja vähintään yksi rooli.')
        if (un === user.username && !roles.includes('johto')) roles = [...roles, 'johto']
        q.setUser.run(name.slice(0, 60), JSON.stringify(roles), un)
        q.setContact.run(...contact(), un)
        q.setTrades.run(JSON.stringify(pickTrades(f)), un)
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

    // Field pages: changeover day (Siivous ja vaihto) and cabin repairs (Korjaaja)
    if (p === '/vaihto' || p.startsWith('/vaihto/') || p === '/korjaus' || p.startsWith('/korjaus/')) {
      if (!user) return redirect(res, '/kirjaudu')
      const turnRole = p.startsWith('/vaihto'), H = { 'Cache-Control': 'no-store' }
      const ok = user.roles.some(r => (turnRole ? ['siivous', 'huolto', 'vastuu', 'johto'] : ['korjaaja', 'huolto', 'vastuu', 'johto']).includes(r))
      if (!ok) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p><a href="/">Takaisin</a></p></div>'))
      const html = (t, b, st = 200) => send(res, st, 'text/html; charset=utf-8', shell(t, b), H)
      if (p === '/vaihto') return html('Vaihtopäivä', cabinOps.turnList(user))
      const vm = p.match(/^\/vaihto\/([A-Za-z0-9_-]{1,40})$/)
      if (vm) {
        if (m === 'GET') { const b = cabinOps.turnForm(user, vm[1]); return b ? html('Vaihto', b) : html('Ei löytynyt', '<p>Mökkiä ei löytynyt.</p>', 404) }
        const r = cabinOps.saveTurn(user, vm[1], await form(req))
        return r.err ? html('Vaihto', cabinOps.turnForm(user, vm[1], '', r.err), 400) : html('Vaihtopäivä', cabinOps.turnList(user, r.msg))
      }
      if (p === '/korjaus/raportti' && m === 'GET') return send(res, 200, 'text/html; charset=utf-8', cabinOps.report(), H)
      if (p === '/korjaus') {
        if (m === 'GET') return html('Korjaukset', cabinOps.fixList(user))
        const f = await form(req), r = cabinOps.faultOp(user, f.get('op'), String(f.get('id') || ''), f)
        return html('Korjaukset', cabinOps.fixList(user, r.msg, r.err), r.err ? 400 : 200)
      }
      const km = p.match(/^\/korjaus\/tyo\/([a-z]{2,20})\/([A-Za-z0-9_-]{1,40})$/)
      if (km) {
        if (m === 'GET') { const b = cabinOps.routineForm(user, km[1], km[2]); return b ? html('Työ', b) : html('Ei löytynyt', '<p>Työtä ei löytynyt.</p>', 404) }
        const r = cabinOps.saveRoutine(user, km[1], km[2], await form(req))
        return r.err ? html('Työ', cabinOps.routineForm(user, km[1], km[2], '', r.err), 400) : html('Korjaukset', cabinOps.fixList(user, r.msg))
      }
      return html('Ei löytynyt', '<p>Sivua ei löytynyt.</p>', 404)
    }

    // Agents (Johto and Vastuuhenkilö)
    if (p === '/agentit' || p.startsWith('/agentit/')) {
      if (!user) return redirect(res, '/kirjaudu')
      if (!canAgents(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p>Agentit näkyvät johdolle ja vastuuhenkilölle.</p><p><a href="/">Takaisin</a></p></div>'))
      const H = { 'Cache-Control': 'no-store' }
      const dmatch = p.match(/^\/agentit\/doc\/([A-Za-z0-9_.-]{1,120})$/)
      if (dmatch && m === 'GET') {
        const d = agents.get('agent', dmatch[1])
        return d ? send(res, 200, 'text/html; charset=utf-8', agents.docPage(d), H) : send(res, 404, 'text/plain', 'Ei löytynyt')
      }
      if (p !== '/agentit') return send(res, 404, 'text/plain', 'Ei löytynyt')
      const tab = url.searchParams.get('t') || ''
      const view = o => send(res, o.err ? 400 : 200, 'text/html; charset=utf-8', agents.page({ user, shell, origin: origin(req), tab, ...o }), H)
      if (m === 'GET') return view({ tab: ['agentit', 'tiedot', 'historia'].includes(tab) ? tab : '' })
      const f = await form(req), op = f.get('op'), id = String(f.get('id') || '')
      const num = (k, d = 0) => { const n = Number(f.get(k)); return Number.isFinite(n) ? n : d }
      if (op === 'ok' || op === 'skip') { const r = agents.decide(id, op === 'ok', user); return view({ tab: '', msg: r.msg, err: r.err }) }
      if (op === 'ask') {
        const question = String(f.get('q') || '').trim().slice(0, 300)
        if (!question) return view({ tab: '' })
        if (limited('ask:' + user.username, 60, 60 * 60000)) return view({ tab: '', err: 'Liian monta kysymystä tunnin sisällä.' })
        try { return view({ tab: '', question, answer: await agents.ask(question) }) } catch (e) { return view({ tab: '', question, err: 'Tekoäly ei vastannut. Yritä hetken päästä.' }) }
      }
      const cfg = () => agents.get('settings', 'agents') || {}
      if (op === 'run') { await agents.runAll(String(f.get('agent') || '')); return view({ tab: 'agentit', msg: 'Agentti ajettu.' }) }
      if (op === 'toggle') {
        const a = String(f.get('agent') || ''), c = cfg(), off = new Set(c.off || [])
        off.has(a) ? off.delete(a) : off.add(a)
        agents.putDoc('settings', 'agents', { ...c, off: [...off] }); return view({ tab: 'agentit', msg: 'Tallennettu.' })
      }
      if (op === 'cfg') {
        agents.putDoc('settings', 'agents', { ...cfg(), place: String(f.get('place') || '').trim().slice(0, 60), coldLimit: num('coldLimit', -30), windLimit: num('windLimit', 15), pricePerDay: num('pricePerDay', 250), deductible: num('deductible', 800) })
        await agents.runAll(); return view({ tab: 'agentit', msg: 'Asetukset tallennettu ja agentit ajettu.' })
      }
      if (op === 'wx') {
        agents.putDoc('settings', 'agents', { ...cfg(), weather: { day: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(Date.now()), min: num('min'), wind: num('wind'), by: user.name } })
        await agents.runAll(); return view({ tab: 'agentit', msg: 'Sää kirjattu ja agentit ajettu.' })
      }
      if (op === 'stock') {
        const s = agents.get('stock', id); if (!s) return view({ tab: 'tiedot', err: 'Tuotetta ei löytynyt.' })
        let qty = num('qty', s.qty); const upd = { ...s, qty }
        if (f.get('recv')) { upd.qty = qty + (s.orderedQty || 0); delete upd.orderedAt; delete upd.orderedQty }
        agents.putDoc('stock', id, upd); await agents.runAll('varasto'); return view({ tab: 'tiedot', msg: `${s.name}: saldo ${upd.qty} ${s.unit || ''}` })
      }
      if (op === 'addstock') {
        const name = String(f.get('name') || '').trim().slice(0, 80); if (!name) return view({ tab: 'tiedot', err: 'Anna nimi.' })
        agents.putDoc('stock', 's' + randomBytes(5).toString('hex'), { name, supplier: String(f.get('supplier') || '').trim().slice(0, 80), email: String(f.get('email') || '').trim().slice(0, 120), qty: num('qty'), min: num('min'), max: num('max') || num('min') * 3, unit: String(f.get('unit') || 'kpl').slice(0, 20) })
        await agents.runAll('varasto'); return view({ tab: 'tiedot', msg: 'Lisätty: ' + name })
      }
      if (op === 'cert') {
        const s = agents.get('staff', id), cert = String(f.get('cert') || '').trim().slice(0, 80), until = String(f.get('until') || '')
        if (!s || !cert || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return view({ tab: 'tiedot', err: 'Tarkista kortti ja päivämäärä.' })
        const certs = (s.certs || []).filter(c => c.name !== cert).concat({ name: cert, until })
        agents.putDoc('staff', id, { ...s, certs })
        await agents.runAll('kortit'); return view({ tab: 'tiedot', msg: `${s.name}: ${cert} voimassa ${until.split('-').reverse().join('.')} asti` })
      }
      if (op === 'addstaff') {
        const name = String(f.get('name') || '').trim().slice(0, 60); if (!name) return view({ tab: 'tiedot', err: 'Anna nimi.' })
        agents.putDoc('staff', 'p' + randomBytes(5).toString('hex'), { name, role: String(f.get('role') || 'opas').trim().slice(0, 30), start: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(Date.now()), certs: [], ...(f.get('new') ? { onboarded: false } : {}) })
        await agents.runAll('kortit'); return view({ tab: 'tiedot', msg: 'Lisätty: ' + name })
      }
      return view({ tab: '', err: 'Tuntematon toiminto.' })
    }
    // Sensor readings: secret address per sensor, no sign-in (Shelly actions, webhooks, JSON)
    const am = p.match(/^\/anturi\/([a-f0-9]{32})$/)
    if (am) {
      if (limited('anturi:' + am[1], 120, 10 * 60000)) return json(res, 429, { ok: false })
      const s = monitor.byToken(am[1])
      if (!s) return json(res, 404, { ok: false, error: 'Tuntematon anturi' })
      const params = Object.fromEntries(url.searchParams)
      if (m === 'POST' || m === 'PUT') {
        const raw = (await readBody(req, 10000)).toString('utf8').trim()
        if (raw.startsWith('{')) { try { Object.assign(params, JSON.parse(raw)) } catch {} } else if (raw.includes('=')) Object.assign(params, Object.fromEntries(new URLSearchParams(raw)))
        else if (raw) params.value = raw
      }
      const v = monitor.parse(s.kind, params)
      if (!Object.keys(v).length) return json(res, 400, { ok: false, error: 'Lukemaa ei tunnistettu. Esim. ?temp=21.5, ?leak=1 tai ?door=open' })
      monitor.reading(s._id, v)
      return json(res, 200, { ok: true, ...v })
    }
    // Monitoring page (Huolto, Vastuuhenkilö, Johto)
    if (p === '/valvonta') {
      if (!user) return redirect(res, '/kirjaudu')
      if (!canMonitor(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p>Valvonta näkyy huollolle, korjaajille, vastuuhenkilölle ja johdolle.</p><p><a href="/">Takaisin</a></p></div>'))
      const canAdmin = canAgents(user)
      const view = o => send(res, o.err ? 400 : 200, 'text/html; charset=utf-8', monitor.page({ user, shell, canAdmin, origin: baseUrl(req), extra: locks.section, ...o }), { 'Cache-Control': 'no-store' })
      if (m === 'GET') {
        const y = url.searchParams.get('yale')
        if (y && locks.on) { try { await locks.sync() } catch (e) { return view({ err: 'Yale-lukkoja ei saatu haettua: ' + e.message }) } }
        return view(y === '1' ? { msg: 'Yale-tili yhdistetty. Liitä lukot mökkeihin alla.' } : y === '0' ? { err: 'Yale-tilin yhdistäminen ei onnistunut.' } : {})
      }
      const f = await form(req), op = f.get('op'), id = String(f.get('id') || '')
      if (op === 'ack') return view({ msg: monitor.ack(id, user) })
      if (op && op.startsWith('yale-')) {
        if (!locks.on) return view({ err: 'Yale-lukot eivät ole käytössä (SEAM_API_KEY puuttuu).' })
        try {
          if (op === 'yale-lock' || op === 'yale-unlock') { await locks.setLocked(id, op === 'yale-lock'); return view({ msg: op === 'yale-lock' ? 'Ovi lukittu.' : 'Ovi avattu.' }) }
          if (!canAdmin) return view({ err: 'Tämän tekee vastuuhenkilö tai johto.' })
          if (op === 'yale-connect') return redirect(res, await locks.connectUrl(baseUrl(req)))
          if (op === 'yale-sync') { await locks.sync(); return view({ msg: 'Lukot päivitetty.' }) }
          if (op === 'yale-link') {
            const cabin = String(f.get('cabin') || ''); if (!agents.get('cabins', cabin)) return view({ err: 'Valitse mökki.' })
            await locks.link(String(f.get('device') || ''), cabin); return view({ msg: 'Lukko liitetty. Vieraan koodi syntyy itsestään.' })
          }
          if (op === 'yale-code') {
            const from = localTime(f.get('from')), to = localTime(f.get('to')), name = String(f.get('name') || '').trim()
            if (!name || !(to > from) || to < Date.now()) return view({ err: 'Tarkista nimi ja ajat.' })
            const c = await locks.addCode(id, { name, from, to }); return view({ msg: `Koodi ${c.code} tehty: ${name}.` })
          }
          if (op === 'yale-delcode') { await locks.removeCode(id, String(f.get('code') || '')); return view({ msg: 'Koodi poistettu lukosta.' }) }
        } catch (e) { return view({ err: 'Yale-lukko ei vastannut: ' + e.message }) }
      }
      if (op === 'ackcleared') return view({ msg: monitor.ackCleared(user) })
      if (!canAdmin) return view({ err: 'Anturit ja rajat asettaa vastuuhenkilö tai johto.' })
      if (op === 'add') {
        const cabin = String(f.get('cabin') || ''), kind = String(f.get('kind') || '')
        if (!agents.get('cabins', cabin) || !KINDS[kind]) return view({ err: 'Valitse mökki ja anturi.' })
        const sid = monitor.addSensor({ cabin, kind, name: String(f.get('name') || '').trim().slice(0, 40) })
        return view({ msg: 'Anturi lisätty. Liitä sen osoite anturiin alla olevan ohjeen mukaan.', show: sid })
      }
      if (op === 'del') { if (agents.get('sensors', id)) { db.prepare('DELETE FROM docs WHERE col = ? AND id = ?').run('sensors', id) } return view({ msg: 'Anturi poistettu.' }) }
      if (op === 'test') {
        const s = agents.get('sensors', id); if (!s) return view({ err: 'Anturia ei löytynyt.' })
        const v = monitor.parse(s.kind, Object.fromEntries([...f].filter(([k]) => !['op', 'id', 'ago'].includes(k))))
        const ago = Number(f.get('ago')); if (ago > 0) v.ago = ago
        monitor.reading(id, v)
        return view({ msg: 'Testilukema lähetetty.' })
      }
      if (op === 'cfg') { monitor.saveCfg(k => f.get(k)); monitor.tick(); return view({ msg: 'Hälytysrajat tallennettu.' }) }
      return view({ err: 'Tuntematon toiminto.' })
    }
    if (p === '/api/valvonta' && m === 'GET') return json(res, 200, canMonitor(user) ? { open: monitor.openCount() } : { open: 0 })
    if (p === '/api/push' && m === 'POST') {
      if (!canMonitor(user)) return json(res, 403, { ok: false })
      let b; try { b = JSON.parse((await readBody(req, 10000)).toString('utf8')) } catch { return json(res, 400, { ok: false }) }
      if (b.op === 'test') return json(res, 200, { ok: true, sent: await monitor.pushAll({ title: '🔔 PolarQ testihälytys', body: 'Hälytykset toimivat tässä laitteessa.', tag: 'test', url: '/valvonta' }) })
      const sub = b.sub
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json(res, 400, { ok: false })
      if (b.op === 'off') { monitor.unsubscribe(sub.endpoint); return json(res, 200, { ok: true }) }
      monitor.subscribe(user.username, { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }, baseUrl(req))
      return json(res, 200, { ok: true })
    }
    if (p === '/api/agents' && m === 'GET') return json(res, 200, canAgents(user) ? { pending: agents.pendingCount() } : { pending: 0 })

    // Guest feedback (public, link from the Vieraiden palvelu agent)
    const fm = p.match(/^\/palaute\/([a-f0-9]{18})$/)
    if (fm) {
      const H = { 'Cache-Control': 'no-store' }
      if (m === 'GET') { const h = reviews.form(shell, fm[1]); return h ? send(res, 200, 'text/html; charset=utf-8', h, H) : send(res, 404, 'text/html; charset=utf-8', shell('Ei löytynyt', '<div class="card narrow"><h1>Linkki ei ole voimassa</h1></div>')) }
      if (!agents.get('fblink', fm[1])) return send(res, 404, 'text/plain', 'Ei löytynyt')
      if (limited('fb:' + ip(req), 10, 60 * 60000)) return send(res, 429, 'text/plain', 'Odota hetki.')
      const r = reviews.submit(fm[1], await form(req))
      if (r.err) return send(res, 400, 'text/html; charset=utf-8', reviews.form(shell, fm[1], r.err), H)
      return send(res, 200, 'text/html; charset=utf-8', reviews.thanks(shell, r.fb), H)
    }
    // Reviews for the company's own website (public, any origin may read)
    if (p === '/api/arviot' && m === 'GET') return json(res, 200, reviews.publicList(), { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' })
    if (p === '/arviot.js' && m === 'GET') return send(res, 200, 'text/javascript; charset=utf-8', WIDGET, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600', 'Cross-Origin-Resource-Policy': 'cross-origin' })
    if (p === '/arviot' || p === '/arviot/esikatselu') {
      if (!user) return redirect(res, '/kirjaudu')
      if (!canAgents(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p>Arviot näkyvät johdolle ja vastuuhenkilölle.</p><p><a href="/">Takaisin</a></p></div>'))
      const H = { 'Cache-Control': 'no-store' }
      if (p === '/arviot/esikatselu') return send(res, 200, 'text/html; charset=utf-8', `<!doctype html><html lang="fi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Esikatselu</title></head><body style="margin:0;background:#fff;color:#222;font-family:Georgia,serif"><div style="padding:40px 20px;text-align:center;background:#eef2f5">Esimerkki nettisivustasi. Arviolaatikko näkyy alla.</div><div id="polarq-arviot"></div><footer style="padding:30px 20px;background:#1d2733;color:#fff;text-align:center">Alatunniste</footer><script src="/arviot.js"></script></body></html>`, H)
      const view = o => send(res, o.err ? 400 : 200, 'text/html; charset=utf-8', reviews.page({ shell, origin: baseUrl(req), ...o }), H)
      if (m === 'GET') return view({})
      const f = await form(req)
      return view(reviews.post(String(f.get('op') || ''), f))
    }

    // The guest's own page (secret link sent before arrival)
    const vm2 = p.match(/^\/v\/([a-f0-9]{32})(\/manifest\.webmanifest|\/push)?$/)
    if (vm2) {
      const sv = stays.byToken(vm2[1]), H = { 'Cache-Control': 'no-store' }
      if (!sv) return send(res, 404, 'text/html; charset=utf-8', shell('Ei löytynyt', '<div class="card narrow"><h1>Linkki ei ole voimassa</h1><p class="muted">This link is no longer valid. Please contact your host.</p></div>'), H)
      if (vm2[2] === '/manifest.webmanifest') return send(res, 200, 'application/manifest+json', stays.manifest(sv), H)
      if (vm2[2] === '/push' && m === 'POST') {
        let b; try { b = JSON.parse((await readBody(req, 10000)).toString('utf8')) } catch { return json(res, 400, { ok: false }) }
        const sub = b.sub
        if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json(res, 400, { ok: false })
        if (b.op === 'off') { monitor.unsubscribe(sub.endpoint); putAny('stays', sv._id, { ...agents.get('stays', sv._id), aurora: false }); return json(res, 200, { ok: true }) }
        monitor.subscribe('v:' + sv._id, { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }, baseUrl(req))
        putAny('stays', sv._id, { ...agents.get('stays', sv._id), aurora: true })
        return json(res, 200, { ok: true })
      }
      if (vm2[2]) return send(res, 404, 'text/plain', 'Ei löytynyt')
      const keep = 'pq_v=' + sv.token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + 60 * 86400 + (SECURE ? '; Secure' : '')
      const lang = url.searchParams.get('l') || ''
      if (m === 'POST') {
        const f = await form(req)
        if (f.get('op') === 'ask' && limited('vask:' + sv._id, 20, 60 * 60000)) return redirect(res, '/v/' + sv.token + '#kysy')
        if (limited('v:' + ip(req), 60, 10 * 60000)) return send(res, 429, 'text/plain', 'Odota hetki · Please wait')
        const ok = await stays.post(sv, f)
        const back = '/v/' + sv.token + '?' + (lang ? 'l=' + encodeURIComponent(lang) + '&' : '') + 'ok=' + ok + '#' + ({ order: 'palvelut', heat: 'sauna', warm: 'lammin' }[ok] || ok || '')
        return redirect(res, back)
      }
      return send(res, 200, 'text/html; charset=utf-8', await stays.page(sv, { lang, ok: url.searchParams.get('ok') || '', vapid: monitor.vapidPublic }), { ...H, 'Set-Cookie': keep })
    }
    // Staff: bookings, guest requests and extra services
    if (p === '/vieraat') {
      if (!user) return redirect(res, '/kirjaudu')
      if (!canGuests(user)) return send(res, 403, 'text/html; charset=utf-8', shell('Ei oikeutta', '<div class="card narrow"><h1>Ei oikeutta</h1><p><a href="/">Takaisin</a></p></div>'))
      const view = o => send(res, o.err ? 400 : 200, 'text/html; charset=utf-8', stays.staffPage({ shell, origin: baseUrl(req), user, ...o }), { 'Cache-Control': 'no-store' })
      if (m === 'GET') return view({ show: url.searchParams.get('show') || '' })
      const f = await form(req), r = stays.staffPost(String(f.get('op') || ''), f, user)
      if (r.id && locks.on) setTimeout(syncLocks, 1000)
      return view({ ...r, show: r.id || '' })
    }
    if (p === '/api/vieraat' && m === 'GET') return json(res, 200, canGuests(user) ? { pending: stays.pendingCount() } : { pending: 0 })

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
      if (col === 'cabins' && locks.on) setTimeout(syncLocks, 1000)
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
