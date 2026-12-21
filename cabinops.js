// Cabin operations for two field roles:
//  - Siivous ja vaihto (/vaihto): changeover day checklist, minibar, sauna and fireplace, damage with photos
//  - Korjaaja (/korjaus): cabin faults routed by trade, winter routines, periodic and statutory work with proof
// Pages are server-rendered and phone-first, like /kayttajat.
import { randomBytes } from 'node:crypto'

const DAY = 86400000
const TZ = 'Europe/Helsinki'
const ymd = t => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
const dm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric' }).format(t)
const dmy = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric' }).format(t)
const hm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(t)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const id12 = () => randomBytes(6).toString('hex')

export const TRADES = { yleinen: 'Yleinen huolto', sahko: 'Sähkö ja lämmitys', putki: 'Putki ja vesi', tekniikka: 'WLAN ja TV', lukot: 'Lukot ja avainkoodit' }

// Which trade fixes which fault (fault categories from the guest form and staff reports)
export function tradeFor(text) {
  const t = String(text || '').toLowerCase()
  if (/vesi.*jääty|jäätyn|tukos|tukko|viemär|putki|vuoto|wc|vessa|suihku|water frozen|blocked/.test(t)) return 'putki'
  if (/lämmi|sähk|virta|sulake|valo|kiuas|lattialäm|heating|power/.test(t)) return 'sahko'
  if (/wlan|wifi|wi-fi|tv|televisio|netti|internet/.test(t)) return 'tekniikka'
  if (/lukko|avain|koodi|ovi|lock|key/.test(t)) return 'lukot'
  return 'yleinen'
}

const TURN_LIST = [
  ['clean', 'Siivous tehty', 'Lattiat, keittiö, kylpyhuone ja roskat'],
  ['linen', 'Liinavaatteet ja pyyhkeet vaihdettu', 'Sängyt pedattu puhtailla liinavaatteilla'],
  ['supplies', 'Tarvikkeet täydennetty', 'WC-paperi, saippua, kahvi, tee, sytykkeet'],
  ['minibar', 'Minibaari täydennetty', 'Kirjaa alle, mitä vieras käytti'],
  ['sauna', 'Sauna tarkistettu', 'Kiuas pois päältä, kiukaan päällä ei mitään, lauteet puhtaat'],
  ['fire', 'Takka tarkistettu', 'Tuhkat tyhjennetty kannelliseen astiaan, pelti toimii, polttopuut täynnä'],
  ['smoke', 'Palovaroitin testattu', 'Paina testinappia, varoitin hälyttää'],
  ['guide', 'Vierasohje ja tagi paikallaan', '']
]
const MINIBAR = [['Vesi', 3], ['Olut', 6], ['Limonadi', 4], ['Suklaa', 4], ['Sipsit', 4]]

// Routines. legal: true = required by law or regulation, 'cond' = required in some cases.
export const ROUTINES = [
  { id: 'lumityot', group: 'talvi', name: 'Lumityöt ja kulkuväylät', everyDays: 1, trade: 'yleinen', checklist: ['Kulkuväylät ja portaat aurattu', 'Liukkaat kohdat hiekoitettu', 'Pysäköintipaikka auki'] },
  { id: 'kattolumi', group: 'talvi', name: 'Katon lumikuorman tarkistus', everyDays: 7, trade: 'yleinen', checklist: ['Lumikuorma arvioitu', 'Lumiesteet ja räystäät tarkistettu', 'Lumi pudotettu tarvittaessa ja alue merkitty'] },
  { id: 'polttopuut', group: 'talvi', name: 'Polttopuiden täyttö', everyDays: 3, trade: 'yleinen', checklist: ['Puuteline täynnä', 'Sytykkeet ja tulitikut paikallaan'] },
  { id: 'ulkovalot', group: 'talvi', name: 'Ulkovalot', everyDays: 7, trade: 'sahko', checklist: ['Kaikki ulkovalot palavat', 'Ajastin tai hämäräkytkin toimii'] },
  { id: 'jaatyminen', group: 'talvi', name: 'Putkien jäätymisen esto (tyhjä mökki)', everyDays: 1, trade: 'putki', scope: 'empty', checklist: ['Peruslämpö vähintään +12 °C', 'Lämpökaapelit päällä tai vesi juoksutettu', 'Ei vuotoja eikä jäätä'] },
  { id: 'palovaroitin', group: 'maara', name: 'Palovaroittimien testaus', everyDays: 30, legal: true, trade: 'yleinen',
    law: 'Pelastuslaki 379/2011: rakennuksen haltija vastaa palovaroittimien toimintakunnosta. Kuukausittainen testaus on suositus.',
    checklist: ['Jokainen varoitin testattu testinapista', 'Paristot vaihdettu tarvittaessa', 'Varoittimet alle 10 vuotta vanhoja', 'Varoitin jokaisessa makuutilassa ja poistumisreitillä'] },
  { id: 'sammutin', group: 'maara', name: 'Alkusammuttimet ja sammutuspeite', everyDays: 365, legal: true, trade: 'yleinen',
    law: 'Käsisammuttimet huolletaan valtuutetussa huoltoliikkeessä. Huoltoväli: tarkista pelastuslaitokselta (vanha asetus 917/2005 kumoutui 2024).',
    checklist: ['Sammutin paikallaan ja näkyvissä', 'Painemittari vihreällä', 'Sinetti ehjä', 'Huoltomerkintä voimassa', 'Sammutuspeite paikallaan keittiössä'] },
  { id: 'nuohous', group: 'maara', name: 'Hormien nuohous', everyDays: 365, legal: true, trade: 'yleinen',
    law: 'SM:n asetus nuohouksesta 539/2015: vakituisessa käytössä olevat tulisijat vuosittain, vapaa-ajan asunnot vähintään kolmen vuoden välein. Liitä nuohoojan pöytäkirja kuvana.',
    checklist: ['Nuohous tehty (nuohoojan nimi havaintoihin)', 'Nuohoojan pöytäkirja kuvattu', 'Havaitut puutteet kirjattu', 'Pelti ja luukut toimivat'] },
  { id: 'ilmanvaihto', group: 'maara', name: 'Ilmanvaihdon suodattimet', everyDays: 180, trade: 'yleinen', checklist: ['Suodattimet vaihdettu', 'Venttiilit puhdistettu', 'Kone käy normaalisti'] },
  { id: 'poreamme', group: 'maara', name: 'Poreammeen vesi ja puhdistus', everyDays: 7, legal: 'cond', trade: 'putki', optional: true,
    law: 'Terveydensuojelulaki: vesi ei saa aiheuttaa terveyshaittaa. Vaihda vesi vähintään jokaisen vieraan välillä ja tarkista desinfiointi.',
    checklist: ['Vesi vaihdettu', 'Suodatin puhdistettu', 'Desinfiointi tai klooritaso tarkistettu', 'Kansi ehjä ja lukittu'] },
  { id: 'lampopumppu', group: 'maara', name: 'Lämpöpumpun huolto', everyDays: 365, legal: 'cond', trade: 'sahko', optional: true,
    law: 'F-kaasuasetus: kylmäaineen vuototarkastus on pakollinen, jos laitteessa on vähintään 5 t CO₂-ekv. kylmäainetta. Muuten vuosihuolto on suositus.',
    checklist: ['Sisäyksikön suodattimet puhdistettu', 'Ulkoyksikkö puhdas lumesta ja jäästä', 'Kondenssivesi poistuu', 'Vuototarkastus tehty (jos vaaditaan)'] }
]
const RT = Object.fromEntries(ROUTINES.map(r => [r.id, r]))
const isWinter = t => { const m = Number(ymd(t).slice(5, 7)); return m >= 10 || m <= 4 }

export function setupCabinOps({ db, putDoc, users }) {
  const qGet = db.prepare('SELECT data FROM docs WHERE col = ? AND id = ?')
  const qCol = db.prepare('SELECT id, data FROM docs WHERE col = ?')
  const get = (col, id) => { const r = qGet.get(col, id); return r ? JSON.parse(r.data) : null }
  const list = col => qCol.all(col).map(r => ({ _id: r.id, ...JSON.parse(r.data) }))
  const cabins = () => list('cabins').sort((a, b) => a._id.localeCompare(b._id))
  const cname = c => `${c.name || c._id} (${c._id})`

  /* ---------- routine status ---------- */
  function status(now = Date.now()) {
    const logs = list('rlog')
    const out = []
    for (const r of ROUTINES) {
      if (r.group === 'talvi' && !isWinter(now)) continue
      for (const c of cabins()) {
        const mine = logs.filter(l => l.routine === r.id && l.cabin === c._id).sort((a, b) => b.at - a.at)
        if (mine.some(l => l.na)) continue
        const empty = !(c.guest && c.guest.to > now) && c.state !== 'occupied'
        if (r.scope === 'empty' && !empty) continue
        const last = mine[0]
        const due = last ? (last.next || last.at + r.everyDays * DAY) : now
        out.push({ r, c, last, due, late: due <= now, soon: due <= now + Math.min(14, r.everyDays) * DAY })
      }
    }
    return out
  }

  /* ---------- who fixes: korjaaja users by trade, then the service list ---------- */
  function fixersFor(trade) {
    return users().filter(u => u.roles.includes('korjaaja') && (u.trades || []).includes(trade)).map(u => u.name)
  }
  function whoFixes(text) {
    const trade = tradeFor(text)
    const f = fixersFor(trade)
    if (f.length) return { who: f[0], trade }
    const gen = fixersFor('yleinen')
    const maint = (get('settings', 'staff') || {}).maint || []
    const kw = { sahko: /sähk/, putki: /putki|lvi/, tekniikka: /tekn|it|tv/, lukot: /lukko/ }[trade]
    const byName = kw && maint.find(n => kw.test(n.toLowerCase()))
    return { who: byName || gen[0] || maint[0] || 'Huolto', trade }
  }

  /* ---------- page parts ---------- */
  const photoInput = (name = 'photos', label = 'Ota kuva') => `<div class="photos" data-photos="${name}"><input type="hidden" name="${name}" value=""><label class="btn sec small camera">📷 ${esc(label)}<input type="file" accept="image/*" capture="environment" hidden></label><div class="thumbs"></div></div>`
  const head = (title, sub, back) => `<p class="navrow">${back ? `<a href="${back}">← Takaisin</a>` : '<span></span>'}<a href="/ulos">Kirjaudu ulos</a></p><h1>${esc(title)}</h1>${sub ? `<p class="muted">${esc(sub)}</p>` : ''}`
  const flash = (msg, err) => `${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}`
  const scripts = '<script src="/kentta.js"></script>'

  /* ---------- Siivous ja vaihto ---------- */
  function turnList(user, msg = '', err = '') {
    const now = Date.now(), today = ymd(now), tomorrow = ymd(now + DAY)
    const rows = cabins().map(c => {
      const leaving = c.guest && c.guest.to && ymd(c.guest.to) === today
      const tomorrowL = c.guest && c.guest.to && ymd(c.guest.to) === tomorrow
      const st = c.state === 'cleaning' ? ['Odottaa vaihtoa', 'lv-warn', 0] : leaving ? [`Vieras lähtee tänään klo ${(get('settings', 'stay') || {}).checkout || '11.00'}`, 'lv-warn', 1]
        : tomorrowL ? ['Vaihto huomenna', 'lv-info', 2] : c.state === 'occupied' || (c.guest && c.guest.to > now) ? [`Vieras ${c.guest && c.guest.to ? dm(c.guest.to) + ' asti' : ''}`, 'lv-info', 4] : ['Valmis vieraalle', 'lv-ok', 3]
      return { c, st }
    }).sort((a, b) => a.st[2] - b.st[2])
    const todo = rows.filter(r => r.st[2] <= 1)
    return head('Vaihtopäivä', `${todo.length ? todo.length + ' mökkiä odottaa vaihtoa' : 'Ei vaihtoja juuri nyt'} · ${user.name}`) + flash(msg, err) +
      rows.map(({ c, st }) => `<a class="card cab ${st[1]}" href="/vaihto/${encodeURIComponent(c._id)}"><div><b>${esc(cname(c))}</b><small>${esc(c.type || '')}${c.lastTurnAt ? ' · edellinen vaihto ' + dm(c.lastTurnAt) + ' ' + esc(c.lastTurnBy || '') : ''}</small></div><i class="lv">${esc(st[0])}</i></a>`).join('') + scripts
  }
  function turnForm(user, id, msg = '', err = '') {
    const c = get('cabins', id); if (!c) return null
    const open = list('faults').filter(f => f.sled === id && f.status !== 'done')
    return head(cname({ _id: id, ...c }), 'Käy lista läpi. Kirjaa vahingot ja puuttuvat tavarat kuvineen.', '/vaihto') + flash(msg, err) +
      (open.length ? `<div class="card lv-warn"><b>Avoimet viat</b><ul>${open.map(f => `<li>${esc((f.items || []).join(', '))}: ${esc(f.note || '')}${f.assignee ? ' · ' + esc(f.assignee) : ''}</li>`).join('')}</ul></div>` : '') +
      `<form method="post" action="/vaihto/${encodeURIComponent(id)}" class="turn"><input type="hidden" name="started" value="${Date.now()}">
<div class="card"><h2>Tarkistuslista</h2>${TURN_LIST.map(([k, t, s]) => `<label class="chk big"><input type="checkbox" name="done" value="${k}"><span><b>${esc(t)}</b>${s ? `<small>${esc(s)}</small>` : ''}</span></label>`).join('')}</div>
<div class="card"><h2>Minibaari</h2><p class="muted">Mitä vieras käytti? Summa laskutetaan vieraalta.</p>${MINIBAR.map(([n, p]) => `<label class="mb"><span>${esc(n)} <small>${p} €</small></span><input type="number" name="mb_${esc(n)}" min="0" max="50" value="0" inputmode="numeric"></label>`).join('')}</div>
<div class="card"><h2>Vahingot ja puuttuvat tavarat</h2><label class="chk big"><input type="checkbox" name="nodamage" value="1" checked><span><b>Ei vahinkoja, kaikki tavarat paikallaan</b></span></label>
<label>Mitä on rikki tai puuttuu?<textarea name="damage" rows="3" maxlength="800" placeholder="Esim. lasi rikki, yksi pyyhe puuttuu"></textarea></label>${photoInput('photos', 'Kuvaa vahinko')}</div>
<button class="wide">Vaihto valmis</button></form>` + scripts
  }
  function saveTurn(user, id, f) {
    const c = get('cabins', id); if (!c) return { err: 'Mökkiä ei löytynyt.' }
    const done = f.getAll('done'), damage = String(f.get('damage') || '').trim().slice(0, 800)
    const photos = String(f.get('photos') || '').split(',').filter(x => /^[a-f0-9]{24}$/.test(x)).slice(0, 6)
    const hasDamage = !!damage || (photos.length && !f.get('nodamage'))
    const missing = TURN_LIST.filter(([k]) => !done.includes(k)).map(([, t]) => t)
    const now = Date.now(), started = Number(f.get('started')) || now
    const guestName = c.guest ? String(c.guest.name || '').split(' ').slice(-1)[0] : ''
    const items = MINIBAR.map(([n, p]) => ({ n, p, q: Math.max(0, Math.min(50, Number(f.get('mb_' + n)) || 0)) })).filter(x => x.q)
    if (items.length) putDoc('logs', 'mb' + id12(), { asset: id, col: 'cabins', type: 'mokki', unit: '', kind: 'minibar', items, total: items.reduce((s, x) => s + x.p * x.q, 0), guest: guestName, at: now, by: user.name })
    let faultId = null
    if (hasDamage) {
      faultId = 'f' + id12()
      putDoc('faults', faultId, { sled: id, kind: 'cabin', at: now, by: user.name, items: ['Vahinko tai puuttuva tavara'], sev: 'low', note: damage || 'Katso kuva', status: 'open', damage: true, photoId: photos[0] || undefined, photos, guest: guestName })
    }
    putDoc('turns', 't' + id12(), { at: now, by: user.name, cabin: id, missing, result: missing.length || hasDamage ? 'issues' : 'ok', secs: Math.round((now - started) / 1000), done, photos, damage: hasDamage ? damage || 'kuva' : '', minibar: items })
    putDoc('cabins', id, { ...c, state: missing.length ? 'cleaning' : 'ready', lastTurnAt: now, lastTurnBy: user.name, guest: c.guest && c.guest.to && c.guest.to < now + DAY ? null : c.guest })
    const mbTotal = items.reduce((s, x) => s + x.p * x.q, 0)
    return { msg: `${cname({ _id: id, ...c })}: vaihto kirjattu${missing.length ? `, puuttuu ${missing.length} kohtaa (mökki jää odottamaan)` : ', mökki valmis vieraalle'}${mbTotal ? `. Minibaari ${mbTotal} € laskutukseen` : ''}${hasDamage ? '. Vahinko ilmoitettu korjaajalle' : ''}.` }
  }

  /* ---------- Korjaaja ---------- */
  function fixList(user, msg = '', err = '') {
    const now = Date.now(), me = user.name
    const meU = users().find(u => u.username === user.username) || {}
    const trades = meU.trades && meU.trades.length ? meU.trades : Object.keys(TRADES)
    const lead = user.roles.some(r => ['johto', 'vastuu', 'huolto'].includes(r))
    const faults = list('faults').filter(f => f.kind === 'cabin' && f.status !== 'done')
    const mine = faults.filter(f => f.assignee === me)
    const free = faults.filter(f => !f.assignee && (lead || trades.includes(tradeFor((f.items || []).join(' ') + ' ' + f.note))))
    const others = lead ? faults.filter(f => f.assignee && f.assignee !== me) : []
    const tasks = list('tasks').filter(t => t.status !== 'done' && t.assignee === me && /^M-/.test(t.unit || ''))
    const st = status(now).filter(s => lead || trades.includes(s.r.trade) || s.r.trade === 'yleinen')
    const winter = st.filter(s => s.r.group === 'talvi' && ymd(s.due) <= ymd(now))
    const periodic = st.filter(s => s.r.group === 'maara' && s.soon).sort((a, b) => a.due - b.due)
    const fcard = (f, act) => `<div class="card job ${f.sev === 'high' ? 'lv-risk' : 'lv-warn'}"><div class="jh"><b>${esc(cname({ _id: f.sled, ...(get('cabins', f.sled) || {}) }))}</b><i class="lv">${esc(TRADES[tradeFor((f.items || []).join(' ') + ' ' + f.note)])}</i></div>
<p><b>${esc((f.items || []).join(', '))}</b> ${esc(f.note || '')}</p><small>${dm(f.at)} klo ${hm(f.at)} · ${esc(f.fromGuest ? 'vieras' : f.by || '')}${f.assignee ? ' · ' + esc(f.assignee) : ''}${f.status === 'working' ? ' · työn alla' : ''}</small>
${f.photoId ? `<img class="ph" src="/_blob/${esc(f.photoId)}" alt="Kuva viasta">` : ''}
${act === 'take' ? `<form method="post" action="/korjaus"><input type="hidden" name="op" value="take"><input type="hidden" name="id" value="${esc(f._id)}"><button>Otan tämän</button></form>` : act === 'mine' ? `<div class="sendrow">${f.status !== 'working' ? `<form method="post" action="/korjaus"><input type="hidden" name="op" value="start"><input type="hidden" name="id" value="${esc(f._id)}"><button class="sec">Aloitan</button></form>` : ''}</div>
<details><summary>Merkitse korjatuksi</summary><form method="post" action="/korjaus"><input type="hidden" name="op" value="fix"><input type="hidden" name="id" value="${esc(f._id)}"><label>Mitä tehtiin?<textarea name="note" rows="2" maxlength="500" required></textarea></label>${photoInput('photos', 'Kuva korjauksesta')}<button>Korjattu</button></form></details>` : ''}</div>`
    const today = ymd(now)
    const when = x => x.due <= now && ymd(x.due) < today ? 'myöhässä' : ymd(x.due) === today || x.due <= now ? 'tänään' : dm(x.due)
    const group = (xs, bulk) => {
      const by = {}; xs.forEach(x => (by[x.r.id] ||= []).push(x))
      return Object.values(by).map(g => { const r = g[0].r; const late = g.some(x => when(x) === 'myöhässä')
        return `<div class="card rgrp ${late ? 'lv-risk' : 'lv-warn'}"><div class="jh"><b>${esc(r.name)}</b>${r.legal === true ? '<i class="lv">Lakisääteinen</i>' : ''}</div>
<div class="chips">${g.map(x => `<a class="chipc ${when(x) === 'myöhässä' ? 'late' : ''}" href="/korjaus/tyo/${r.id}/${encodeURIComponent(x.c._id)}">${esc(x.c.name || x.c._id)} <small>${esc(when(x))}</small></a>`).join('')}</div>
${bulk && !r.legal ? `<form method="post" action="/korjaus"><input type="hidden" name="op" value="bulk"><input type="hidden" name="id" value="${r.id}">${g.map(x => `<input type="hidden" name="cab" value="${esc(x.c._id)}">`).join('')}<button class="sec small">Kuittaa kaikki ${g.length} tehdyksi</button></form>` : '<small>Avaa mökki ja käy työnkuva läpi.</small>'}</div>` }).join('')
    }
    const rrow = s => `<a class="card cab ${s.late ? 'lv-risk' : 'lv-warn'}" href="/korjaus/tyo/${s.r.id}/${encodeURIComponent(s.c._id)}"><div><b>${esc(s.r.name)}</b><small>${esc(cname(s.c))}${s.last ? ' · edellinen ' + dmy(s.last.at) + ' ' + esc(s.last.by) : ' · ei kirjauksia'}</small></div><i class="lv">${s.r.legal === true ? 'Lakisääteinen · ' : ''}${s.late ? 'Myöhässä' : 'Erääntyy ' + dm(s.due)}</i></a>`
    return head('Korjaukset', `${me} · ${trades.map(t => TRADES[t]).join(', ')}`) + flash(msg, err) +
      `<h2>Minun työni (${mine.length + tasks.length})</h2>` + (mine.length || tasks.length ? mine.map(f => fcard(f, 'mine')).join('') + tasks.map(t => `<div class="card job"><b>${esc(t.title)}</b><small>${esc(t.unit)} · ${t.due ? 'viimeistään ' + dm(t.due) : ''}</small><form method="post" action="/korjaus"><input type="hidden" name="op" value="taskdone"><input type="hidden" name="id" value="${esc(t._id)}"><button class="sec small">Tehty</button></form></div>`).join('') : '<p class="muted">Ei avoimia töitä.</p>') +
      (free.length ? `<h2>Vapaat työt (${free.length})</h2>` + free.map(f => fcard(f, 'take')).join('') : '') +
      (others.length ? `<h2>Muiden työt</h2>` + others.map(f => fcard(f, '')).join('') : '') +
      (winter.length ? `<h2>Talven työt tänään</h2>` + group(winter, true) : '') +
      `<h2>Määräaikaiset</h2>` + (periodic.length ? group(periodic, false) : '<p class="muted">Ei erääntyviä 14 päivään.</p>') +
      `<p><a class="btn sec" href="/korjaus/raportti" target="_blank">Määräaikaishuoltojen raportti (tarkastukseen)</a></p>` + scripts
  }
  function routineForm(user, rid, cid, msg = '', err = '') {
    const r = RT[rid], c = get('cabins', cid); if (!r || !c) return null
    const last = list('rlog').filter(l => l.routine === rid && l.cabin === cid && !l.na).sort((a, b) => b.at - a.at)[0]
    return head(r.name, cname({ _id: cid, ...c }), '/korjaus') + flash(msg, err) +
      (r.law ? `<div class="card law"><b>${r.legal === true ? 'Lakisääteinen työ' : r.legal ? 'Lakisääteinen joissain tapauksissa' : 'Ohje'}</b><p>${esc(r.law)}</p></div>` : '') +
      (last ? `<p class="muted">Edellinen: ${dmy(last.at)} ${esc(last.by)}${last.notes ? ' · ' + esc(last.notes) : ''}</p>` : '') +
      `<form method="post" action="/korjaus/tyo/${rid}/${encodeURIComponent(cid)}"><div class="card"><h2>Työnkuva</h2>${r.checklist.map((t, i) => `<label class="chk big"><input type="checkbox" name="c" value="${i}" ${r.legal === true ? 'required' : ''}><span><b>${esc(t)}</b></span></label>`).join('')}</div>
<div class="card"><label>Havainnot<textarea name="notes" rows="3" maxlength="800" placeholder="${r.id === 'nuohous' ? 'Nuohoojan nimi, havaitut puutteet' : 'Mitä huomasit, mitä vaihdettiin'}"></textarea></label>
${photoInput('photos', r.legal === true ? 'Kuva todisteeksi (pakollinen)' : 'Kuva (valinnainen)')}
<label class="chk"><input type="checkbox" name="fault" value="1"><span><b>Löytyi vika, joka pitää korjata</b><small>Vika kirjataan ja ohjataan oikealle tekijälle</small></span></label></div>
<button class="wide">Kuittaa tehdyksi</button></form>
${r.optional || r.scope ? `<form method="post" action="/korjaus/tyo/${rid}/${encodeURIComponent(cid)}"><input type="hidden" name="na" value="1"><button class="sec small">Ei koske tätä mökkiä</button></form>` : ''}` + scripts
  }
  function saveRoutine(user, rid, cid, f) {
    const r = RT[rid], c = get('cabins', cid); if (!r || !c) return { err: 'Työtä ei löytynyt.' }
    const now = Date.now()
    if (f.get('na')) { putDoc('rlog', 'r' + id12(), { routine: rid, cabin: cid, at: now, by: user.name, na: true }); return { msg: `${r.name}: ei koske mökkiä ${cid}.` } }
    const checks = f.getAll('c').map(Number).filter(i => r.checklist[i])
    const photos = String(f.get('photos') || '').split(',').filter(x => /^[a-f0-9]{24}$/.test(x)).slice(0, 6)
    const notes = String(f.get('notes') || '').trim().slice(0, 800)
    if (r.legal === true && checks.length < r.checklist.length) return { err: 'Lakisääteisessä työssä kaikki kohdat pitää kuitata.', form: true }
    if (r.legal === true && !photos.length) return { err: 'Lisää kuva todisteeksi.', form: true }
    const next = now + r.everyDays * DAY
    putDoc('rlog', 'r' + id12(), { routine: rid, cabin: cid, at: now, by: user.name, checks: checks.map(i => r.checklist[i]), all: checks.length === r.checklist.length, notes, photos, next, legal: r.legal || false })
    if (f.get('fault')) {
      const w = whoFixes(notes + ' ' + r.name)
      putDoc('faults', 'f' + id12(), { sled: cid, kind: 'cabin', at: now, by: user.name, items: [r.name], sev: r.legal === true ? 'high' : 'low', note: notes || 'Havaittu määräaikaistyössä', status: 'open', photoId: photos[0], assignee: w.who })
    }
    return { msg: `${r.name} kuitattu (${cid}). Seuraava viimeistään ${dmy(next)}.` }
  }
  function faultOp(user, op, id, f) {
    if (op === 'taskdone') { const t = get('tasks', id); if (!t || t.assignee !== user.name) return { err: 'Tehtävää ei löytynyt.' }; putDoc('tasks', id, { ...t, status: 'done', doneAt: Date.now(), doneBy: user.name }); return { msg: 'Tehtävä merkitty tehdyksi.' } }
    if (op === 'bulk') {
      const r = RT[id]; if (!r || r.legal) return { err: 'Tätä työtä ei voi kuitata kerralla.' }
      const cabs = f.getAll('cab').filter(c => get('cabins', c)), now = Date.now()
      cabs.forEach(c => putDoc('rlog', 'r' + id12(), { routine: id, cabin: c, at: now, by: user.name, checks: r.checklist, all: true, notes: '', photos: [], next: now + r.everyDays * DAY }))
      return { msg: `${r.name}: ${cabs.length} mökkiä kuitattu.` }
    }
    const x = get('faults', id); if (!x || x.kind !== 'cabin') return { err: 'Vikaa ei löytynyt.' }
    if (op === 'take') { if (x.assignee) return { err: 'Joku ehti ottaa tämän.' }; putDoc('faults', id, { ...x, assignee: user.name, status: 'working', startedAt: Date.now() }); return { msg: 'Työ on nyt sinun.' } }
    if (op === 'start') { putDoc('faults', id, { ...x, status: 'working', startedAt: Date.now(), assignee: x.assignee || user.name }); return { msg: 'Merkitty työn alle. Vieras näkee, että vika on työn alla.' } }
    if (op === 'fix') {
      const photos = String(f.get('photos') || '').split(',').filter(p => /^[a-f0-9]{24}$/.test(p)).slice(0, 4)
      putDoc('faults', id, { ...x, status: 'done', fixedAt: Date.now(), fixedBy: user.name, fixNote: String(f.get('note') || '').trim().slice(0, 500), fixPhotos: photos })
      return { msg: 'Korjattu. Vieras näkee, että vika on korjattu.' }
    }
    return { err: 'Tuntematon toiminto.' }
  }

  function report() {
    const co = (get('settings', 'company') || {}).name || ''
    const logs = list('rlog').filter(l => !l.na)
    const st = status()
    const rows = ROUTINES.filter(r => r.group === 'maara').map(r => {
      const items = cabins().map(c => {
        const mine = logs.filter(l => l.routine === r.id && l.cabin === c._id).sort((a, b) => b.at - a.at)
        if (list('rlog').some(l => l.routine === r.id && l.cabin === c._id && l.na)) return `<tr><td>${esc(cname(c))}</td><td colspan="4" class="m">Ei koske tätä mökkiä</td></tr>`
        const s = st.find(x => x.r.id === r.id && x.c._id === c._id)
        const l = mine[0]
        return `<tr class="${s && s.late ? 'late' : ''}"><td>${esc(cname(c))}</td><td>${l ? dmy(l.at) + '<br>' + esc(l.by) : '<b>Ei kirjausta</b>'}</td><td>${l ? (l.all ? 'Kaikki kohdat ✓' : esc((l.checks || []).length + '/' + r.checklist.length + ' kohtaa')) + (l.notes ? '<br>' + esc(l.notes) : '') : ''}</td><td>${l && l.photos && l.photos.length ? l.photos.map(p => `<img src="/_blob/${esc(p)}" alt="">`).join('') : ''}</td><td>${s ? (s.late ? '<b>Myöhässä</b>' : dmy(s.due)) : ''}</td></tr>`
      }).join('')
      return `<h2>${esc(r.name)}${r.legal === true ? ' · lakisääteinen' : r.legal ? ' · lakisääteinen joissain tapauksissa' : ''}</h2>${r.law ? `<p class="m">${esc(r.law)}</p>` : ''}<p class="m">Työnkuva: ${r.checklist.map(esc).join(' · ')} · väli ${r.everyDays} pv</p>
<table><thead><tr><th>Mökki</th><th>Tehty</th><th>Kuittaus ja havainnot</th><th>Todiste</th><th>Seuraava</th></tr></thead><tbody>${items}</tbody></table>`
    }).join('')
    return `<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>Määräaikaishuollot · ${esc(co)}</title><style>body{font:14px/1.45 system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 18px;color:#111}h1{font-size:24px;margin:0}h2{font-size:17px;margin:26px 0 4px;border-bottom:2px solid #222}.m{color:#555;margin:4px 0}table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #ccc;padding:6px;text-align:left;vertical-align:top}th{background:#f2f2f2}tr.late td{background:#fff1f1}img{height:64px;margin:2px;border-radius:4px}@media print{button{display:none}}</style></head><body>
<p class="m">${esc(co)} · PolarQ · tulostettu ${dmy(Date.now())} klo ${hm(Date.now())}</p><h1>Määräaikaishuollot ja lakisääteiset tarkastukset</h1>
<p>Raportti näyttää jokaisen mökin viimeisimmän kuittauksen, tekijän, havainnot, kuvatodisteen ja seuraavan eräpäivän. Jokainen kuittaus tallentuu PolarQ:iin päiväyksen, tekijän ja kuvan kanssa.</p>
${rows}<p class="m">Säädösviittaukset ovat yleisohjeita. Varmista kohdekohtaiset vaatimukset paikalliselta pelastuslaitokselta ja kunnan terveydensuojeluviranomaiselta.</p><button onclick="print()">Tulosta tai tallenna PDF</button></body></html>`
  }

  // Sample routine history so the example company shows a realistic state
  function seedSample() {
    const co = get('settings', 'company')
    if (!co || !co.sample || get('settings', 'cabinopsample')) return
    const now = Date.now()
    const ago = (d, by) => ({ at: now - d * DAY, by })
    const plan = { palovaroitin: [20, 'Mikko H.'], sammutin: [300, 'Huolto Oy'], nuohous: [380, 'Nuohooja Lappi'], ilmanvaihto: [150, 'Mikko H.'], lumityot: [1, 'Mikko H.'], kattolumi: [5, 'Mikko H.'], polttopuut: [2, 'Mikko H.'], ulkovalot: [9, 'Teemu (sähkö)'], poreamme: [4, 'Mikko H.'], lampopumppu: [200, 'Teemu (sähkö)'] }
    cabins().forEach((c, i) => {
      for (const [rid, [d, by]] of Object.entries(plan)) {
        const r = RT[rid]
        if ((rid === 'poreamme' || rid === 'lampopumppu') && i % 2) { putDoc('rlog', 'rs' + rid + c._id, { routine: rid, cabin: c._id, ...ago(60, 'Mikko H.'), na: true, sample: true }); continue }
        const dd = rid === 'palovaroitin' && i === 2 ? 34 : rid === 'nuohous' ? (i > 3 ? 200 : 355) : d
        putDoc('rlog', 'rs' + rid + c._id, { routine: rid, cabin: c._id, ...ago(dd, by), checks: r.checklist, all: true, notes: rid === 'nuohous' ? 'Nuohooja Lappi, ei huomautettavaa' : '', photos: [], next: now - dd * DAY + r.everyDays * DAY, legal: r.legal || false, sample: true })
      }
    })
    putDoc('settings', 'cabinopsample', { at: now, sample: true })
  }

  return { turnList, turnForm, saveTurn, fixList, routineForm, saveRoutine, faultOp, report, status, whoFixes, seedSample, RT }
}
