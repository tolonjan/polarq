// PolarQ agents: they read the data, prepare drafts, and a person approves them.
// Nothing that touches money or safety happens without a person pressing "Hyväksy".
// Every agent works without AI. With ANTHROPIC_API_KEY set, guest messages get more
// languages, the weekly report gets a short summary and management can ask questions.
import { randomBytes } from 'node:crypto'
import { isVetFault } from './vetlink.js'

const DAY = 86400000
const TZ = 'Europe/Helsinki'
const ymd = t => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
const hour = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(t))
const dm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric' }).format(t)
const hm = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(t)
const wd = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, weekday: 'long' }).format(t)
const eur = n => Math.round(n).toLocaleString('fi-FI') + ' €'
function isoWeek(t) {
  const [y, m, d] = ymd(t).split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d)); const day = dt.getUTCDay() || 7
  dt.setUTCDate(dt.getUTCDate() + 4 - day)
  const y1 = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1))
  return dt.getUTCFullYear() + '-W' + String(Math.ceil(((dt - y1) / DAY + 1) / 7)).padStart(2, '0')
}
const slug = s => String(s).toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

export const AGENTS = [
  { id: 'aamu', icon: '☀️', name: 'Aamun valmistelu', desc: 'Käy läpi päivän ryhmät, kalustoon kirjatut viat ja sään. Ehdottaa, mitkä kelkat, koirat, porot ja oppaat lähtevät mihinkin ryhmään.' },
  { id: 'saa', icon: '❄️', name: 'Sää ja turvallisuus', desc: 'Seuraa Ilmatieteen laitoksen ennustetta. Kovalla pakkasella tai myrskyllä merkitsee retket riskiin ja kirjoittaa vieraille viestin varusteista.' },
  { id: 'ennuste', icon: '🔧', name: 'Huollon ennuste', desc: 'Ennustaa vikahistoriasta, käytöstä ja huoltoväleistä, mikä kelkka tai laite kannattaa huoltaa ennen kuin se hajoaa.' },
  { id: 'mokit', icon: '🛠️', name: 'Mökkien huolto', desc: 'Antaa mökin vian oikealle tekijälle, ajoittaa vaihtotarkastukset vieraan lähtöpäivälle ja huomaa liian kylmän mökin. Tekee huoltomiehelle valmiin WhatsApp-viestin suoralla linkillä työhön.' },
  { id: 'tukes', icon: '📋', name: 'Turvallisuusasiakirja', desc: 'Kokoaa kuluttajaturvallisuuslain vaatimat kirjaukset kuukausittain ja tekee valmiin raportin Tukesin tarkastusta varten.' },
  { id: 'vahinko', icon: '🧾', name: 'Vahingot ja vakuutukset', desc: 'Kokoaa vahingosta kuvat, tarkastukset ja tiedot paketiksi ja tekee luonnokset vakuutusilmoituksesta ja asiakkaan laskusta.' },
  { id: 'varasto', icon: '📦', name: 'Varaosat ja tarvikkeet', desc: 'Huomaa, kun suodattimet, rehu tai muut tarvikkeet vähenevät, ja tekee tilausehdotuksen toimittajalle.' },
  { id: 'elaimet', icon: '🐕', name: 'Eläinten hyvinvointi', desc: 'Seuraa koirien, porojen ja hevosten työpäiviä ja lepoa. Varoittaa ylikuormituksesta ja muistuttaa rokotuksista ja madotuksista.' },
  { id: 'kortit', icon: '🎓', name: 'Perehdytys ja pätevyydet', desc: 'Huomaa vanhenevat ensiapu- ja opaskortit ja tekee uudelle työntekijälle henkilökohtaisen perehdytyslistan.' },
  { id: 'vieraat', icon: '💬', name: 'Vieraiden palvelu', desc: 'Muistuttaa vastaamattomista vieraiden pyynnöistä ja pyytää palautteen mökin tai retken jälkeen.' },
  { id: 'viikko', icon: '📊', name: 'Viikkoraportti johdolle', desc: 'Tekee joka maanantai yhteenvedon kelkkakohtaisesta kannattavuudesta, poikkeamista ja tulevan viikon riskeistä.' }
]
const AG = Object.fromEntries(AGENTS.map(a => [a.id, a]))
export const AGENT_COLS = ['agent', 'agentrun', 'staff', 'stock', 'work', 'health', 'costs', 'feedback', 'fblink']

export function setupAgents({ db, putDoc, askAI, aiOn, cabinOps, vetLink }) {
  const qAll = db.prepare('SELECT col, id, data FROM docs')
  const qGet = db.prepare('SELECT data FROM docs WHERE col = ? AND id = ?')
  const qCol = db.prepare('SELECT id, data FROM docs WHERE col = ?')
  const get = (col, id) => { const r = qGet.get(col, id); return r ? JSON.parse(r.data) : null }
  const colList = col => qCol.all(col).map(r => ({ _id: r.id, ...JSON.parse(r.data) }))
  const strip = d => { const { _id, ...x } = d; return x }

  function load() {
    const D = {}
    for (const r of qAll.iterate()) (D[r.col] ||= {})[r.id] = { _id: r.id, ...JSON.parse(r.data) }
    const L = c => Object.values(D[c] || {})
    return { D, L, set: (c, id) => (D.settings || {})[id] || {}, cfg: { ...DEFAULT_CFG, ...((D.settings || {}).agents || {}) } }
  }
  const DEFAULT_CFG = { place: '', coldLimit: -30, windLimit: 15, pricePerDay: 250, off: [] }

  /* ---------- weather (Finnish Meteorological Institute open data) ---------- */
  let wxCache = { key: '', at: 0, data: null }
  async function weather(place) {
    const key = place + ymd(Date.now())
    if (wxCache.key === key && Date.now() - wxCache.at < 60 * 60000) return wxCache.data
    let data = null
    try {
      const start = new Date().toISOString(), end = new Date(Date.now() + 30 * 3600000).toISOString()
      const u = 'https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature&storedquery_id=fmi::forecast::edited::weather::scandinavia::point::simple&parameters=Temperature,WindSpeedMS,WindGust&timestep=60'
        + '&place=' + encodeURIComponent(place) + '&starttime=' + start + '&endtime=' + end
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) })
      if (r.ok) {
        const x = await r.text()
        const els = [...x.matchAll(/<BsWfs:Time>([^<]+)<\/BsWfs:Time>\s*<BsWfs:ParameterName>([^<]+)<\/BsWfs:ParameterName>\s*<BsWfs:ParameterValue>([^<]+)<\/BsWfs:ParameterValue>/g)]
        const today = ymd(Date.now())
        const v = { t: [], w: [], g: [] }
        for (const [, time, name, val] of els) {
          const t = Date.parse(time), n = Number(val)
          if (!isFinite(n) || ymd(t) !== today || hour(t) < 7 || hour(t) > 22) continue
          if (name === 'Temperature') v.t.push(n); else if (name === 'WindSpeedMS') v.w.push(n); else if (name === 'WindGust') v.g.push(n)
        }
        if (v.t.length) data = { min: Math.min(...v.t), max: Math.max(...v.t), wind: Math.max(...v.w, 0), gust: Math.max(...v.g, 0), src: 'Ilmatieteen laitos' }
      }
    } catch (e) { /* offline or blocked: fall back to the manual value */ }
    wxCache = { key, at: Date.now(), data }
    return data
  }
  async function todaysWeather(S) {
    const man = S.cfg.weather
    if (man && man.day === ymd(Date.now())) return { min: man.min, max: man.min, wind: man.wind || 0, gust: man.wind || 0, src: 'kirjattu käsin (' + (man.by || '') + ')' }
    const place = S.cfg.place || S.set('settings', 'company').place || ''
    return place ? await weather(place) : null
  }
  const wxLine = w => w ? `Sää tänään: ${Math.round(w.min)}…${Math.round(w.max)} °C, tuuli ${Math.round(w.wind)} m/s${w.gust > w.wind ? ` (puuskissa ${Math.round(w.gust)})` : ''} · ${w.src}` : 'Säätietoa ei saatu. Kirjaa ennuste käsin Agentit-sivulla.'

  /* ---------- shared helpers on the data ---------- */
  const openFaultsOn = (S, id) => S.L('faults').filter(f => f.sled === id && f.status !== 'done')
  const workDays = (S, id, days = 7) => { const since = Date.now() - days * DAY; return new Set(S.L('work').filter(w => w.asset === id && w.at > since).map(w => ymd(w.at))) }
  const typeOf = (S, a) => (S.D.types || {})[a.type] || {}
  const animals = (S, type) => S.L('assets').filter(a => a.type === type)
  const staffByName = (S, n) => S.L('staff').find(s => s.name === n)
  const maintPerson = S => ((S.set('settings', 'staff').maint || [])[0]) || 'Huolto'
  const certProblems = (S, name, within = 0) => {
    const p = staffByName(S, name); if (!p) return []
    return (p.certs || []).filter(c => c.until && Date.parse(c.until) < Date.now() + within * DAY).map(c => `${c.name} ${Date.parse(c.until) < Date.now() ? 'vanhentunut' : 'vanhenee'} ${dm(Date.parse(c.until))}`)
  }

  /* ---------- the agents ---------- */
  const RUN = {}

  // 1. Morning preparation
  RUN.aamu = async S => {
    const now = Date.now(), today = ymd(now)
    const groups = S.L('groups').filter(g => g.eta && ymd(g.eta) === today).sort((a, b) => a.eta - b.eta)
    const w = await todaysWeather(S)
    const used = new Set()
    const sledsFree = S.L('fleet').filter(s => s.state !== 'bad' && !openFaultsOn(S, s._id).some(f => f.sev === 'high')).sort((a, b) => workDays(S, a._id).size - workDays(S, b._id).size)
    const sledNotes = S.L('fleet').filter(s => openFaultsOn(S, s._id).length).map(s => `${s._id}: ${openFaultsOn(S, s._id).map(f => f.note).join(', ')}${openFaultsOn(S, s._id).some(f => f.sev === 'high') ? ' (ei ajoon)' : ' (voi ajaa, korjataan)'}`)
    const pickAnimals = (type, n) => {
      const ok = animals(S, type).filter(a => a.state !== 'bad' && a.restDay !== today && !used.has(a._id) && !openFaultsOn(S, a._id).length)
        .filter(a => !overloaded(S, a)).sort((a, b) => workDays(S, a._id).size - workDays(S, b._id).size)
      return ok.slice(0, n)
    }
    const pickAssets = (type, n) => S.L('assets').filter(a => a.type === type && a.state !== 'bad' && !used.has(a._id) && !openFaultsOn(S, a._id).some(f => f.sev === 'high')).slice(0, n)
    const plan = [], issues = []
    for (const g of groups) {
      const kind = /husky|koira/i.test(g.name) ? 'husky' : /poro/i.test(g.name) ? 'poro' : /ratsas|hevo/i.test(g.name) ? 'hevonen' : 'kelkka'
      const units = Math.ceil((g.n || 0) / 2)
      const row = { group: g._id, name: g.name, n: g.n, eta: g.eta, guide: g.guide, kind, sleds: [], animals: [], vehicles: [] }
      if (kind === 'kelkka') {
        row.sleds = sledsFree.filter(s => !used.has(s._id)).slice(0, units + 1).map(s => s._id) // one extra for the guide
        if (row.sleds.length < units + 1) issues.push(`${g.name}: tarvitaan ${units + 1} kelkkaa (sis. oppaan), vapaana ${row.sleds.length}. Jaa ryhmä kahteen lähtöön tai ota kelkkoja huollosta.`)
      } else if (kind === 'husky') {
        const sleds = pickAssets('koirareki', units); row.vehicles = sleds.map(s => s._id)
        const dogs = pickAnimals('rekikoira', sleds.length * 4); row.animals = dogs.map(d => d._id)
        if (sleds.length < units || dogs.length < units * 4) issues.push(`${g.name}: tarvitaan ${units} rekeä ja ${units * 4} koiraa, käytössä ${sleds.length} rekeä ja ${dogs.length} levännyttä koiraa. Jaa ryhmä kahteen lähtöön.`)
      } else if (kind === 'poro') {
        const sleds = pickAssets('pororeki', units); row.vehicles = sleds.map(s => s._id)
        const deer = pickAnimals('poro', sleds.length); row.animals = deer.map(d => d._id)
        if (sleds.length < units || deer.length < units) issues.push(`${g.name}: tarvitaan ${units} pororekeä ja poroa, käytössä ${sleds.length} rekeä ja ${deer.length} levännyttä poroa.`)
      } else {
        const horses = pickAnimals('hevonen', g.n || 0); row.animals = horses.map(d => d._id)
        if (horses.length < (g.n || 0)) issues.push(`${g.name}: tarvitaan ${g.n} hevosta, levänneitä ${horses.length}.`)
      }
      ;[...row.sleds, ...row.animals, ...row.vehicles].forEach(x => used.add(x))
      const cp = certProblems(S, g.guide)
      if (cp.length) issues.push(`Opas ${g.guide}: ${cp.join(', ')}. Vaihda opas tai varmista pätevyys.`)
      plan.push(row)
    }
    if (w && (w.min <= S.cfg.coldLimit || w.wind >= S.cfg.windLimit)) issues.unshift('Sää on riskirajalla, katso Sää ja turvallisuus -agentin luonnos.')
    const nm = id => { const a = (S.D.assets || {})[id]; return a && a.name ? `${a.name} (${id})` : id }
    const lines = plan.map(r => `${hm(r.eta)} ${r.name}, ${r.n} hlöä · opas ${r.guide || '?'}` +
      (r.sleds.length ? ` · kelkat ${r.sleds.join(', ')}` : '') + (r.vehicles.length ? ` · reet ${r.vehicles.join(', ')}` : '') + (r.animals.length ? ` · ${r.kind === 'husky' ? 'koirat' : r.kind === 'poro' ? 'porot' : 'hevoset'} ${r.animals.map(nm).join(', ')}` : ''))
    const brief = [`Päivän suunnitelma ${dm(now)} (${wd(now)})`, wxLine(w), ...lines, ...(sledNotes.length ? ['Kalusto: ' + sledNotes.join(' · ')] : []), ...issues.map(i => '! ' + i)].join('\n')
    const status = groups.length ? `${groups.length} ryhmää tänään${issues.length ? `, ${issues.length} huomiota` : ''}` : 'Ei ilmoitettuja ryhmiä tänään.'
    if (!groups.length) return { status, drafts: [] }
    return {
      status, drafts: [{
        id: 'aamu-' + today, title: `Päivän suunnitelma ${dm(now)}: ${groups.length} ryhmää`, level: issues.length ? 'warn' : 'info',
        summary: issues.length ? issues[0] : 'Kalusto, eläimet ja oppaat riittävät kaikille ryhmille.',
        sections: [{ h: 'Ryhmät ja kalusto', items: lines }, { h: 'Sää', items: [wxLine(w)] }, ...(sledNotes.length ? [{ h: 'Kalustoon kirjatut viat', items: sledNotes }] : []), ...(issues.length ? [{ h: 'Huomioitavaa', items: issues }] : [])],
        approveLabel: 'Hyväksy ja lähetä oppaille', approveHelp: 'Suunnitelma tulee oppaiden aamuohjeeseen, ja eläinten työpäivät kirjataan.',
        payload: { plan, brief }
      }]
    }
  }

  // 2. Weather and safety
  RUN.saa = async S => {
    const now = Date.now(), today = ymd(now), w = await todaysWeather(S)
    if (!w) return { status: 'Säätietoa ei saatu. Kirjaa ennuste käsin alla.', drafts: [] }
    const cold = w.min <= S.cfg.coldLimit, storm = w.wind >= S.cfg.windLimit || w.gust >= S.cfg.windLimit + 7
    if (!cold && !storm) return { status: wxLine(w) + '. Ei riskiä.', drafts: [] }
    const groups = S.L('groups').filter(g => g.eta && ymd(g.eta) === today)
    const why = [cold && `pakkasta jopa ${Math.round(w.min)} °C`, storm && `tuulta ${Math.round(w.wind)} m/s`].filter(Boolean).join(' ja ')
    const msg = {
      fi: `Hei! Tänään on ${why}. Pukeudu kerroksittain: villa lähimmäksi ihoa, lisäksi lämmin välikerros. Saat meiltä haalarin, kypärän, lapaset ja kengät. Peitä kasvot ja kerro oppaalle heti, jos sormet tai posket alkavat kylmettyä. ${storm ? 'Reittiä voidaan lyhentää sään vuoksi. ' : ''}Nähdään!`,
      en: `Hello! Today we expect ${cold ? `temperatures down to ${Math.round(w.min)} °C` : ''}${cold && storm ? ' and ' : ''}${storm ? `wind up to ${Math.round(w.wind)} m/s` : ''}. Please dress in layers: wool next to the skin and a warm mid layer. We provide overalls, helmet, mittens and boots. Cover your face and tell your guide right away if your fingers or cheeks get cold.${storm ? ' The route may be shortened because of the weather.' : ''} See you soon!`,
      de: `Hallo! Heute erwarten wir ${cold ? `bis zu ${Math.round(w.min)} °C` : ''}${cold && storm ? ' und ' : ''}${storm ? `Wind bis ${Math.round(w.wind)} m/s` : ''}. Bitte in Schichten kleiden: Wolle direkt auf der Haut und eine warme Zwischenschicht. Overall, Helm, Fäustlinge und Stiefel bekommen Sie von uns. Bedecken Sie das Gesicht und sagen Sie dem Guide sofort Bescheid, wenn Finger oder Wangen kalt werden.${storm ? ' Die Route kann wetterbedingt verkürzt werden.' : ''} Bis bald!`
    }
    const prev = get('agent', 'saa-' + today)
    if (aiOn && !(prev && prev.payload && prev.payload.more)) {
      try {
        const t = await askAI(`Käännä tämä vieraille lähtevä viesti kiinaksi (yksinkertaistettu), japaniksi, ranskaksi ja italiaksi. Vastaa pelkkänä JSON-oliona avaimilla zh, ja, fr, it.\n\n${msg.en}`)
        const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); Object.assign(msg, j); msg.more = true
      } catch (e) { /* keep fi/en/de */ }
    } else if (prev && prev.payload && prev.payload.msg) Object.assign(msg, prev.payload.msg)
    const gear = [cold && 'Kasvosuojat ja lämpöpussit jokaiselle', cold && 'Koirille tossut (alle −25 °C)', cold && 'Kasvojen tarkistus 20 minuutin välein', cold && 'Lämmin juoma ja kota tauolle', storm && 'Reitti metsän suojaan, ei tunturin lakea', storm && 'Radiot ja GPS oppaille, lähtöajat ilmoitetaan toimistoon', 'Ensiapulaukku ja lämpöpeitteet mukaan'].filter(Boolean)
    const LN = { fi: 'Suomi', en: 'English', de: 'Deutsch', zh: '中文', ja: '日本語', fr: 'Français', it: 'Italiano' }
    return {
      status: wxLine(w) + '. Riski: ' + why + '.',
      drafts: [{
        id: 'saa-' + today, title: `Sääriski tänään: ${why}`, level: 'risk',
        summary: `${groups.length} ryhmää tänään. Vieraille on valmis viesti ${Object.keys(msg).filter(k => LN[k]).length} kielellä.`,
        sections: [{ h: 'Retket riskissä', items: groups.length ? groups.map(g => `${hm(g.eta)} ${g.name}, ${g.n} hlöä`) : ['Ei ilmoitettuja ryhmiä'] }, { h: 'Varusteet ja toimet', items: gear }],
        copy: Object.entries(msg).filter(([k]) => LN[k]).map(([k, v]) => ({ label: 'Viesti vieraille: ' + LN[k], text: v })),
        approveLabel: 'Hyväksy: merkitse retket riskiin', approveHelp: 'Varustelista lisätään oppaiden aamuohjeeseen ja ryhmät merkitään riskiin. Viestit kopioit ja lähetät itse.',
        payload: { groups: groups.map(g => g._id), gear, why, msg }
      }]
    }
  }

  // 3. Predictive maintenance
  RUN.ennuste = async S => {
    const now = Date.now(), since = now - 60 * DAY
    const rows = []
    for (const s of S.L('fleet')) {
      const faults = S.L('faults').filter(f => f.sled === s._id && f.at > since)
      const use = S.L('checks').filter(c => c.sled === s._id && c.at > now - 30 * DAY).length
      const cost = S.L('costs').filter(c => c.asset === s._id && c.at > since).reduce((a, c) => a + (c.eur || 0), 0)
      const same = {}; faults.forEach(f => (f.items || []).forEach(i => same[i] = (same[i] || 0) + 1))
      const repeat = Object.entries(same).filter(([, n]) => n >= 2)
      const score = faults.length * 2 + use / 10 + repeat.length * 3 + (s.state === 'bad' ? -10 : 0)
      const why = [faults.length && `${faults.length} vikaa 60 pv`, repeat.length && `toistuva: ${repeat.map(([i]) => i).join(', ')}`, use >= 18 && `kovassa käytössä (${use} ajopäivää 30 pv)`, cost && `kulut ${eur(cost)}`].filter(Boolean)
      if (score >= 4 && !openFaultsOn(S, s._id).length) rows.push({ id: s._id, name: `Kelkka ${s._id} (${s.model || ''})`, score, why })
    }
    for (const a of S.L('assets')) {
      const t = typeOf(S, a); if (t.animal || !t.everyDays) continue
      const last = a.lastServiceAt || a.addedAt || 0, ratioD = (now - last) / (t.everyDays * DAY)
      const ratioM = t.everyMeter && a.meter != null ? (a.meter - (a.lastServiceMeter || 0)) / t.everyMeter : 0
      const faults = S.L('faults').filter(f => f.sled === a._id && f.at > since).length
      const r = Math.max(ratioD, ratioM)
      if (r >= 0.85 && r < 3 && !openFaultsOn(S, a._id).length && !S.L('tasks').some(x => x.unit === a._id && x.status !== 'done')) {
        rows.push({ id: a._id, name: `${a.name || a._id} (${a._id})`, score: r * 5 + faults * 2, why: [ratioD >= 0.85 && `huoltoväli ${t.everyDays} pv, edellisestä ${Math.round((now - last) / DAY)} pv`, ratioM >= 0.85 && `mittari ${a.meter} ${t.unit || ''}`, faults && `${faults} vikaa 60 pv`].filter(Boolean) })
      }
    }
    rows.sort((a, b) => b.score - a.score)
    const top = rows.slice(0, 6)
    if (!top.length) return { status: 'Ei ennakoitavia huoltotarpeita.', drafts: [] }
    const wk = isoWeek(now)
    return {
      status: `${rows.length} kohdetta kannattaa huoltaa ennakkoon.`,
      drafts: [{
        id: 'ennuste-' + wk, title: `Huolla ennen kuin hajoaa: ${top.length} kohdetta`, level: 'warn',
        summary: top.slice(0, 3).map(r => r.id).join(', ') + ' ovat suurimmassa riskissä.',
        sections: [{ h: 'Ehdotetut ennakkohuollot', items: top.map(r => `${r.name}: ${r.why.join(', ')}`) }],
        approveLabel: 'Hyväksy: tee huoltotehtävät', approveHelp: `Jokaisesta tulee tehtävä huollolle (${maintPerson(S)}).`,
        payload: { items: top.map(r => ({ id: r.id, name: r.name, why: r.why.join(', ') })) }
      }]
    }
  }

  // Cabin maintenance: right person for each fault, turnovers, cold cabins
  const qPhones = db.prepare('SELECT name, phone FROM users')
  const phoneOf = name => {
    const st = get('settings', 'staff') || {}
    const r = qPhones.all().find(u => u.name === name)
    const raw = r && r.phone ? r.phone : (st.vetPhone && name === (st.vet || 'Eläinlääkäri') ? st.vetPhone : '')
    return raw ? String(raw).replace(/[^0-9+]/g, '').replace(/^\+/, '').replace(/^0/, '358') : ''
  }
  function whoFixes(S, f) {
    if (cabinOps) return cabinOps.whoFixes((f.items || []).join(' ') + ' ' + (f.note || '')).who
    return ((S.set('settings', 'staff').maint || [])[0]) || 'Huolto'
  }
  const cabinName = (S, id) => { const c = (S.D.cabins || {})[id] || {}; return `${c.name ? c.name + ' ' : ''}(${id})` }
  RUN.mokit = async S => {
    const now = Date.now(), today = ymd(now), drafts = []
    const cf = S.L('faults').filter(f => f.kind === 'cabin' && f.status !== 'done')
    for (const f of cf.filter(f => !f.assignee)) {
      const who = whoFixes(S, f), c = (S.D.cabins || {})[f.sled] || {}, occupied = c.guest && c.guest.to > now
      const text = `Hei ${who.split(' ')[0]}! Uusi työ mökissä ${cabinName(S, f.sled)}: ${(f.items || []).join(', ')}. ${f.note || ''}${occupied ? ' Mökissä on vieras.' : ''}${c.address ? ' Osoite: ' + c.address + '.' : ''} Kuittaa ja merkitse valmiiksi: {ORIGIN}/#huolto`
      drafts.push({
        id: 'mvika-' + f._id, title: `${cabinName(S, f.sled)}: ${(f.items || []).join(', ') || f.note} → ${who}`, level: f.sev === 'high' || occupied ? 'risk' : 'warn',
        summary: `${f.note || ''} Ilmoitettu ${dm(f.at)} klo ${hm(f.at)}${f.fromGuest ? ' (vieras)' : f.by ? ' (' + f.by + ')' : ''}.${occupied ? ' Mökissä on vieras.' : ''}`,
        sections: [{ h: 'Miksi tämä tekijä', items: ['Vian tyyppi vastaa tekijän ammattia (Käyttäjät ja roolit → Korjaajan ammatit)', 'Muut korjaajat näkevät vian vapaana työnä, jos tätä ei hyväksytä'] }],
        copy: [{ label: 'Viesti tekijälle', text, origin: true }],
        links: [{ label: 'Lähetä WhatsAppilla: ' + who, wa: { to: who, text } }],
        approveLabel: `Anna työ: ${who}`, approveHelp: `Vika näkyy ${who}:n Huolto-listassa. Lähetä viesti WhatsAppilla, niin hän tietää heti.`,
        payload: { fault: f._id, who }
      })
    }
    for (const f of cf.filter(f => f.assignee && f.status === 'open' && now - f.at > 2 * 3600000 && !(f.remindedAt && now - f.remindedAt < DAY))) {
      const text = `Hei ${f.assignee.split(' ')[0]}! Muistutus: mökin ${cabinName(S, f.sled)} vika odottaa (${(f.items || []).join(', ')}, ilmoitettu ${dm(f.at)} klo ${hm(f.at)}). Ehditkö tänään? {ORIGIN}/#huolto`
      drafts.push({
        id: 'mmuistutus-' + f._id + '-' + today, title: `Ei aloitettu: ${cabinName(S, f.sled)} ${(f.items || []).join(', ')} (${f.assignee})`, level: 'warn',
        summary: `Annettu ${f.assignee}lle, mutta työtä ei ole aloitettu ${Math.round((now - f.at) / 3600000)} tunnissa.`,
        sections: [{ h: 'Vika', items: [f.note || ''] }],
        copy: [{ label: 'Muistutusviesti', text, origin: true }], links: [{ label: 'Muistuta WhatsAppilla', wa: { to: f.assignee, text } }],
        approveLabel: 'Merkitse muistutetuksi', approveHelp: 'Lähetä muistutus WhatsAppilla. Agentti ei muistuta tästä uudelleen vuorokauteen.',
        payload: { fault: f._id }
      })
    }
    const stay = S.set('settings', 'stay'), co = stay.checkout || '11.00'
    const leaving = S.L('cabins').filter(c => c.guest && c.guest.to && [today, ymd(now + DAY)].includes(ymd(c.guest.to)))
      .filter(c => !S.L('tasks').some(t => t.unit === c._id && t.status !== 'done' && /vaihto/i.test(t.title)))
    if (leaving.length) {
      const who = (S.set('settings', 'staff').maint || [])[0] || 'Huolto'
      const lines = leaving.sort((a, b) => a.guest.to - b.guest.to).map(c => `${dm(c.guest.to)} ${cabinName(S, c._id)}: vieras lähtee klo ${co}${S.L('faults').some(f => f.sled === c._id && f.status !== 'done') ? ', avoin vika korjattava samalla' : ''}`)
      const text = `Hei ${who.split(' ')[0]}! Vaihtotarkastukset:\n${lines.join('\n')}\nKirjaa tarkastus mökin tagista tai sovelluksesta: {ORIGIN}/#huolto`
      drafts.push({
        id: 'mvaihto-' + today, title: `Vaihtotarkastukset: ${leaving.length} mökkiä tänään tai huomenna`, level: 'info',
        summary: 'Agentti ajoitti tarkastukset vieraiden lähtöpäiville.', sections: [{ h: 'Mökit', items: lines }],
        copy: [{ label: 'Viesti huoltoon', text, origin: true }], links: [{ label: 'Lähetä WhatsAppilla: ' + who, wa: { to: who, text } }],
        approveLabel: 'Hyväksy: tee tehtävät', approveHelp: `${who} saa jokaisesta mökistä tehtävän lähtöpäivälle.`,
        payload: { who, cabins: leaving.map(c => ({ id: c._id, to: c.guest.to })) }
      })
    }
    for (const c of S.L('cabins').filter(c => c.guest && c.guest.to > now && typeof c.temp === 'number' && c.temp < 18 && now - (c.tempAt || 0) < 12 * 3600000)) {
      if (cf.some(f => f.sled === c._id && /lämm/i.test((f.items || []).join(' ') + f.note))) continue
      const who = whoFixes(S, { items: ['Lämmitys'] })
      drafts.push({
        id: 'mkylma-' + c._id + '-' + today, title: `${cabinName(S, c._id)} on kylmä: ${c.temp.toFixed(1)} °C`, level: 'risk',
        summary: `Mökissä on vieras. Sisälämpö on alle 18 °C (mitattu ${hm(c.tempAt)}).`, sections: [{ h: 'Ehdotus', items: [`Tee vika "Lämmitys" ja anna se tekijälle ${who}`, 'Soita vieraalle ja tarjoa lisälämmitin'] }],
        approveLabel: `Tee vika ja anna: ${who}`, approveHelp: 'Vika kirjataan kiireelliseksi, ja tekijä näkee sen Huolto-listassa.',
        payload: { cabin: c._id, who, temp: c.temp }
      })
    }
    if (cabinOps) {
      const due = cabinOps.status(now).filter(x => x.r.group === 'maara' && x.r.legal && x.soon)
      if (due.length) {
        const late = due.filter(x => x.late)
        const byWho = {}
        due.forEach(x => { const w = cabinOps.whoFixes(x.r.trade === 'sahko' ? 'sähkö' : x.r.trade === 'putki' ? 'putki' : '').who; (byWho[w] ||= []).push(x) })
        const lines = due.sort((a, b) => a.due - b.due).map(x => `${x.r.name}: ${cabinName(S, x.c._id)} ${x.late ? 'myöhässä' : 'erääntyy ' + dm(x.due)}`)
        drafts.push({
          id: 'maara-' + isoWeek(now), title: `Lakisääteiset työt: ${due.length} erääntyy${late.length ? `, ${late.length} myöhässä` : ''}`, level: late.length ? 'risk' : 'warn',
          summary: 'Korjaaja kuittaa työt Korjaukset-sivulla kuvatodisteen kanssa. Raportti on valmis tarkastukseen.',
          sections: [{ h: 'Erääntyvät', items: lines }],
          links: [{ label: 'Avaa raportti', href: '/korjaus/raportti' }, ...Object.entries(byWho).map(([w, xs]) => ({ label: 'WhatsApp: ' + w, wa: { to: w, text: `Hei ${w.split(' ')[0]}! Määräaikaiset työt erääntyvät:\n${xs.map(x => `${x.r.name}: ${x.c._id} ${x.late ? 'myöhässä' : dm(x.due)}`).join('\n')}\nKuittaa kuvan kanssa: {ORIGIN}/korjaus` } }))],
          approveLabel: 'Hyväksy: muistutus lähetetty', approveHelp: 'Lähetä WhatsApp-muistutus. Agentti muistuttaa uudelleen ensi viikolla, jos töitä ei ole kuitattu.',
          payload: {}
        })
      }
    }
    return { status: `${cf.length} avointa mökkivikaa · ${cf.filter(f => !f.assignee).length} ilman tekijää · ${leaving.length} vaihtoa tulossa.`, drafts }
  }

  // 4. Safety document / Tukes
  RUN.tukes = async S => {
    const now = Date.now(), month = ymd(now).slice(0, 7), since = Date.parse(month + '-01T00:00:00+02:00')
    const inM = x => x.at >= since
    const checks = S.L('checks').filter(inM), faults = S.L('faults').filter(inM), inc = S.L('incidents').filter(inM)
    const trains = S.L('logs').filter(l => l.kind === 'train' && inM(l))
    const days = new Set(checks.map(c => ymd(c.at))).size
    const openHigh = S.L('faults').filter(f => f.status !== 'done' && f.sev === 'high')
    const unrev = S.L('incidents').filter(i => !i.reviewed)
    const injured = inc.filter(i => i.injured)
    const certs = S.L('staff').flatMap(p => certProblems(S, p.name).map(c => `${p.name}: ${c}`))
    const gaps = [
      ...unrev.map(i => `Poikkeama käsittelemättä: ${dm(i.at)} ${i.type}, ${i.place} (${i.by})`),
      ...openHigh.map(f => `Vakava vika auki: ${f.sled} ${f.note}`),
      ...certs.map(c => 'Pätevyys: ' + c),
      ...(cabinOps ? cabinOps.status(now).filter(x => x.r.legal === true && x.late).map(x => `Lakisääteinen työ myöhässä: ${x.r.name}, ${x.c.name || ''} (${x.c._id})`) : [])
    ]
    const drafts = [{
      id: 'tukes-' + month, title: `Turvallisuusasiakirjan kirjaukset ${month.slice(5)}/${month.slice(0, 4)}`, level: gaps.length ? 'warn' : 'info',
      summary: gaps.length ? `${gaps.length} puutetta korjattava ennen kuin asiakirja on ajan tasalla.` : 'Kirjaukset ovat ajan tasalla. Raportti on valmis tarkastusta varten.',
      sections: [
        { h: 'Kuukauden kirjaukset', items: [`Lähtötarkastuksia ${checks.length} kpl, ${days} ajopäivänä`, `Vikoja ${faults.length}, joista korjattu ${faults.filter(f => f.status === 'done').length}`, `Poikkeamia ja vaaratilanteita ${inc.length}, joista henkilövahinkoja ${injured.length}`, `Asiakasopastuksia ja koulutuksia ${trains.length}`] },
        { h: 'Poikkeamat', items: inc.length ? inc.map(i => `${dm(i.at)} ${i.type}, ${i.place}: ${i.note}${i.injured ? ' (henkilövahinko)' : ''}${i.reviewed ? '' : ' · käsittelemättä'}`) : ['Ei poikkeamia'] },
        ...(gaps.length ? [{ h: 'Korjattavaa', items: gaps }] : [])
      ],
      doc: true, approveLabel: 'Hyväksy raportti', approveHelp: 'Raportti tallentuu hyväksyttynä. Voit ladata sen ja näyttää Tukesin tarkastajalle.',
      payload: {}
    }]
    for (const i of injured.filter(i => !i.reviewed)) drafts.push({
      id: 'tukes-ilm-' + i._id, title: `Henkilövahinko ${dm(i.at)}: tarvitaanko ilmoitus Tukesille?`, level: 'risk',
      summary: `${i.type}, ${i.place}. Vakavasta onnettomuudesta tai vaaratilanteesta on ilmoitettava Tukesille viipymättä.`,
      sections: [{ h: 'Tapahtuma', items: [`${dm(i.at)} klo ${hm(i.at)}, ${i.place}`, `Kirjasi ${i.by}`, i.note] }, { h: 'Arvioi', items: ['Oliko vamma vakava tai olisiko se voinut olla vakava?', 'Jos kyllä: ilmoitus Tukesin verkkolomakkeella (tukes.fi)', 'Jos ei: kuittaa tämä, niin poikkeama merkitään käsitellyksi'] }],
      copy: [{ label: 'Kuvaus ilmoitukseen', text: `${dm(i.at)} klo ${hm(i.at)}, ${i.place}. ${i.type}. ${i.note} Kirjaaja: ${i.by}. Toimenpiteet: kirjattu PolarQ-järjestelmään, ohjeistus päivitetty.` }],
      approveLabel: 'Arvioitu: merkitse käsitellyksi', approveHelp: 'Poikkeama merkitään käsitellyksi. Mahdollisen ilmoituksen teet Tukesin lomakkeella.',
      payload: { incident: i._id }
    })
    return { status: gaps.length ? `${gaps.length} puutetta asiakirjassa.` : 'Asiakirja ajan tasalla.', drafts }
  }

  // 5. Damage and insurance
  RUN.vahinko = async S => {
    const now = Date.now()
    const dmg = S.L('incidents').filter(i => i.at > now - 30 * DAY && (/reki kaatui|kelkka kaatui|törmä|vaurio|rikkoutui/i.test(i.type) ||
      (i.sled && (S.L('faults').some(f => f.sled === i.sled && f.at >= i.at - 3600000 && f.at < i.at + 7 * DAY) || S.L('costs').some(c => c.asset === i.sled && c.at >= i.at && c.at < i.at + 14 * DAY)))))
    const drafts = []
    for (const i of dmg) {
      const unit = i.sled
      const chk = S.L('checks').filter(c => c.sled === unit && c.at <= i.at).sort((a, b) => b.at - a.at)[0]
      const after = S.L('faults').filter(f => f.sled === unit && f.at >= i.at - 3600000 && f.at < i.at + 7 * DAY)
      const cost = S.L('costs').filter(c => c.asset === unit && c.at >= i.at && c.at < i.at + 14 * DAY).reduce((a, c) => a + (c.eur || 0), 0)
      const group = S.L('groups').find(g => g.guide === i.by && g.eta && ymd(g.eta) === ymd(i.at))
      const deductible = S.cfg.deductible || 800
      const photos = [i.photo, ...after.map(f => f.photo)].filter(Boolean)
      drafts.push({
        id: 'vahinko-' + i._id, title: `Vahinkopaketti: ${i.type} ${dm(i.at)}${unit ? ', ' + unit : ''}`, level: i.injured ? 'risk' : 'warn',
        summary: `${i.place}. ${after.length ? after.length + ' vikaa kirjattu jälkeen' : 'Ei kirjattuja vikoja'}${cost ? ', kulut ' + eur(cost) : ''}.`,
        sections: [
          { h: 'Tapahtuma', items: [`${dm(i.at)} klo ${hm(i.at)}, ${i.place}`, `Opas: ${i.by}`, i.note, i.injured ? 'Henkilövahinko' : 'Ei henkilövahinkoa'] },
          { h: 'Näyttö', items: [chk ? `Lähtötarkastus ${dm(chk.at)} klo ${hm(chk.at)} (${chk.by}): ${chk.result === 'ok' ? 'kunnossa' : 'puutteita'}` : 'Ei lähtötarkastusta ennen tapahtumaa', ...after.map(f => `Vika ${dm(f.at)}: ${f.note}`), photos.length ? `${photos.length} kuvaa liitteenä` : 'Ei kuvia: pyydä oppaalta kuva', group ? `Ryhmä: ${group.name}, ${group.n} hlöä` : 'Vieraan tiedot: täydennä varauksesta'] }
        ],
        copy: [
          { label: 'Vakuutusilmoitus (luonnos)', text: `Vahinkoilmoitus\nAika: ${dm(i.at)} klo ${hm(i.at)}\nPaikka: ${i.place}\nKohde: ${unit || '-'}\nTapahtumakuvaus: ${i.note}\nHenkilövahinko: ${i.injured ? 'kyllä' : 'ei'}\nLähtötarkastus ennen ajoa: ${chk ? dm(chk.at) + ' ' + (chk.result === 'ok' ? 'kunnossa' : 'puutteita') : 'ei kirjattu'}\nKorjauskulut tähän mennessä: ${cost ? eur(cost) : 'arvioidaan'}\nIlmoittaja: ${S.set('settings', 'company').name || ''}` },
          ...(unit && cost ? [{ label: 'Lasku asiakkaalle (luonnos)', text: `Hei,\n\nretkellä ${dm(i.at)} ajamaasi kelkkaan ${unit} tuli vaurio (${i.note}). Vuokraehtojen mukaisesti veloitamme omavastuun ${eur(Math.min(cost, deductible))}.\n\nYstävällisin terveisin\n${S.set('settings', 'company').name || ''}` }] : [])
        ],
        doc: true, approveLabel: 'Hyväksy paketti', approveHelp: 'Paketti merkitään valmiiksi. Lataa se ja lähetä vakuutusyhtiölle. Laskun lähetät itse.',
        payload: { incident: i._id }
      })
    }
    return { status: dmg.length ? `${dmg.length} vahinkoa 30 päivän ajalta.` : 'Ei vahinkoja 30 päivään.', drafts }
  }

  // 6. Spare parts and supplies
  RUN.varasto = async S => {
    const low = S.L('stock').filter(s => s.qty <= s.min && !(s.orderedAt && Date.now() - s.orderedAt < 14 * DAY))
    const by = {}; low.forEach(s => (by[s.supplier || 'Toimittaja'] ||= []).push(s))
    const orders = Object.entries(by).map(([sup, items]) => {
      const lines = items.map(s => ({ id: s._id, name: s.name, qty: Math.max(1, (s.max || s.min * 2) - s.qty), unit: s.unit || 'kpl', have: s.qty, min: s.min }))
      const text = `Hei,\n\ntilaamme seuraavat:\n${lines.map(l => `- ${l.name}: ${l.qty} ${l.unit}`).join('\n')}\n\nToimitus: ${S.set('settings', 'company').name || ''}, ${S.set('settings', 'stay').address || ''}\nKiitos!`
      const email = (items.find(s => s.email) || {}).email
      return { sup, lines, text, email }
    })
    const drafts = orders.length ? [{
      id: 'tilaus-' + ymd(Date.now()), title: `Tilausehdotus: ${low.length} tuotetta, ${orders.length} toimittajaa`, level: 'warn',
      summary: low.map(s => `${s.name} (${s.qty}/${s.min})`).join(', '),
      sections: orders.map(o => ({ h: o.sup, items: o.lines.map(l => `${l.name}: tilaa ${l.qty} ${l.unit} (varastossa ${l.have}, raja ${l.min})`) })),
      copy: orders.map(o => ({ label: 'Tilausviesti: ' + o.sup, text: o.text })),
      links: orders.filter(o => o.email).map(o => ({ label: 'Sähköposti: ' + o.sup, href: `mailto:${o.email}?subject=${encodeURIComponent('Tilaus')}&body=${encodeURIComponent(o.text)}` })),
      approveLabel: 'Hyväksy tilaukset', approveHelp: 'Tuotteet merkitään tilatuiksi ja huollolle tulee tehtävä vastaanottaa toimitukset. Viestit lähetät itse.',
      payload: { orders: orders.map(o => ({ supplier: o.sup, lines: o.lines })) }
    }] : []
    const n = S.L('stock').length
    return { status: n ? `${n} tuotetta seurannassa, ${low.length} alle rajan.` : 'Lisää seurattavat tuotteet alla.', drafts }
  }

  // 7. Animal welfare
  const LIMIT = { rekikoira: { week: 5, row: 3 }, poro: { week: 4, row: 1 }, hevonen: { week: 5, row: 4 } }
  function overloaded(S, a) {
    const lim = LIMIT[a.type]; if (!lim) return null
    const days = workDays(S, a._id)
    let row = 0; for (let i = 0; i < 7; i++) { if (days.has(ymd(Date.now() - i * DAY))) row++; else if (i > 0) break }
    if (days.size >= lim.week) return `${days.size} työpäivää 7 päivässä (raja ${lim.week})`
    if (row > lim.row) return `${row} työpäivää peräkkäin (raja ${lim.row})`
    return null
  }
  RUN.elaimet = async S => {
    const now = Date.now(), tomorrow = ymd(now + DAY)
    const tired = S.L('assets').filter(a => LIMIT[a.type] && a.restDay !== tomorrow && a.restDay !== ymd(now)).map(a => ({ a, why: overloaded(S, a) })).filter(x => x.why)
    const drafts = []
    if (tired.length) drafts.push({
      id: 'kuorma-' + ymd(now), title: `Ylikuormitusvaroitus: ${tired.length} eläintä tarvitsee lepoa`, level: 'warn',
      summary: tired.map(x => x.a.name || x.a._id).join(', '),
      sections: [{ h: 'Lepoa tarvitsevat', items: tired.map(x => `${x.a.name || ''} (${x.a._id}): ${x.why}`) }],
      approveLabel: 'Hyväksy lepopäivä huomiseksi', approveHelp: 'Eläimille merkitään lepopäivä huomiseksi, eikä aamun suunnitelma ota niitä ryhmiin.',
      payload: { assets: tired.map(x => x.a._id), day: tomorrow }
    })
    const vet = S.set('settings', 'staff').vet || 'Eläinlääkäri'
    const due = S.L('health').filter(h => !h.doneAt && !h.taskAt && Date.parse(h.due) < now + 14 * DAY)
    if (due.length) {
      const nm = h => { const a = (S.D.assets || {})[h.asset] || {}; return `${a.name || ''} (${h.asset})` }
      const late = due.filter(h => Date.parse(h.due) < now)
      drafts.push({
        id: 'terveys-' + ymd(now), title: `Eläinlääkärille: ${due.length} rokotusta tai madotusta${late.length ? `, ${late.length} myöhässä` : ''}`, level: late.length ? 'risk' : 'info',
        summary: `Muistutukset menevät eläinlääkärille (${vet}).`,
        sections: [{ h: 'Erääntyvät', items: due.sort((a, b) => Date.parse(a.due) - Date.parse(b.due)).map(h => `${h.what}: ${nm(h)} ${Date.parse(h.due) < now ? 'myöhässä, eräpäivä' : 'viimeistään'} ${dm(Date.parse(h.due))}`) }],
        links: [{ label: 'Lähetä lista WhatsAppilla: ' + vet, vetPhone: true, wa: { to: vet, text: `Hei! ${(S.set('settings', 'company').name || 'Meillä')} erääntyvät hoidot:\n${due.sort((a, b) => Date.parse(a.due) - Date.parse(b.due)).map(h => `${h.what}: ${nm(h)} viimeistään ${dm(Date.parse(h.due))}`).join('\n')}\nSopisiko käynti?` } }],
        approveLabel: 'Hyväksy: muistutus eläinlääkärille', approveHelp: `Eläinlääkärin (${vet}) tehtävälistaan tulee tehtävä jokaisesta eläimestä.`,
        payload: { items: due.map(h => ({ health: h._id, asset: h.asset, what: h.what, due: h.due })), vet }
      })
    }
    const sick = vetLink ? S.L('faults').filter(f => isVetFault(f) && f.status !== 'done' && !f.vetSentAt && !f.vetAckAt) : []
    for (const f of sick) {
      const a = (S.D.assets || {})[f.sled] || {}, nm = `${a.name || f.sled}${a.name ? ' (' + f.sled + ')' : ''}`
      const what = (f.items || []).map(i => i.replace(/^Terveyshuomio:\s*/, '')).join(', ')
      const token = vetLink.ensure(f._id)
      const text = `Hei! ${(S.set('settings', 'company').name || 'Meillä')} tarvitsee eläinlääkäriä: ${nm}. Havainto: ${what}.${f.note ? ' ' + f.note : ''}${f.sev === 'high' ? ' Eläin on lepotauolla.' : ''} Tiedot${f.photoId ? ', kuva' : ''} ja kuittaus: {ORIGIN}/elainlaakari/${token}`
      drafts.push({
        id: 'elvet-' + f._id, title: `Eläinlääkärille: ${nm}, ${what}`, level: f.sev === 'high' ? 'risk' : 'warn',
        summary: `Ilmoitti ${f.by || ''} ${dm(f.at)} klo ${hm(f.at)}. Lähetä eläinlääkärille (${vet}) WhatsAppilla. Linkin kautta hän näkee tiedot ja kuvan, ottaa tapauksen hoitoon ja kirjoittaa hoito-ohjeen ilman tunnuksia.`,
        sections: [{ h: 'Havainto', items: [what, f.note || ''].filter(Boolean) }],
        copy: [{ label: 'Viesti eläinlääkärille', text, origin: true }],
        links: [{ label: 'Lähetä WhatsAppilla: ' + vet, wa: { to: vet, text }, vetPhone: true }],
        approveLabel: 'Merkitse lähetetyksi', approveHelp: 'Paina tätä, kun viesti on lähetetty. Näet sovelluksessa, kun eläinlääkäri ottaa tapauksen hoitoon.',
        payload: { fault: f._id, token }
      })
    }
    const n = S.L('assets').filter(a => LIMIT[a.type]).length
    return { status: `${n} eläintä seurannassa · ${tired.length} väsynyttä · ${due.length} terveysmuistutusta · ${sick.length} odottaa eläinlääkärille lähetystä.`, drafts }
  }

  // 8. Onboarding and qualifications
  RUN.kortit = async S => {
    const drafts = [], expiring = []
    for (const p of S.L('staff')) {
      for (const c of p.certs || []) {
        if (!c.until || c.reminded) continue
        const t = Date.parse(c.until); if (t > Date.now() + 60 * DAY) continue
        expiring.push({ staff: p._id, name: p.name, cert: c.name, until: c.until, late: t < Date.now() })
      }
      if (p.onboarded === false) {
        const role = p.role || 'opas'
        const types = S.L('types').filter(t => t.training && (role === 'ravintola' ? t.kitchen : !t.kitchen))
        const base = ['Turvallisuusasiakirja ja hätätilanneohje luettu', 'Hätänumerot, kokoontumispaikka ja ensiapuvälineiden paikat', 'PolarQ-sovellus: lähtötarkastus, vikailmoitus ja poikkeaman kirjaus', 'Reitit ja vaaranpaikat kartalla']
        if (role === 'opas') base.push('Lähtötarkastus yhdessä kokeneen oppaan kanssa 3 kertaa', 'Asiakasturvallisuusohje: kasvojen tarkistus pakkasella, jonoajo, väli 20 m')
        const items = [...base, ...types.map(t => `${t.name}: ${t.training}`)]
        const cp = certProblems(S, p.name)
        drafts.push({
          id: 'perehdytys-' + p._id, title: `Perehdytyslista: ${p.name} (${role})`, level: 'info',
          summary: `${items.length} kohtaa${cp.length ? '. Huom: ' + cp.join(', ') : ''}. Aloitti ${p.start ? dm(Date.parse(p.start)) : ''}`,
          sections: [{ h: 'Perehdytys', items }],
          copy: [{ label: 'Lista henkilölle', text: `Tervetuloa, ${p.name.split(' ')[0]}!\n\nKäy nämä läpi ensimmäisten päivien aikana:\n${items.map((x, i) => `${i + 1}. ${x}`).join('\n')}` }],
          approveLabel: 'Hyväksy ja anna henkilölle', approveHelp: `${p.name} saa perehdytyksen tehtäväksi.`,
          payload: { staff: p._id, name: p.name }
        })
      }
    }
    if (expiring.length) {
      expiring.sort((a, b) => Date.parse(a.until) - Date.parse(b.until))
      const late = expiring.filter(e => e.late)
      drafts.unshift({
        id: 'kortti-' + ymd(Date.now()), title: `Pätevyydet: ${expiring.length} korttia vanhenee${late.length ? `, ${late.length} jo vanhentunut` : ''}`, level: late.length ? 'risk' : 'warn',
        summary: late.length ? `${late.map(e => e.name).join(', ')} ei saa toimia tehtävässä, joka vaatii kortin, ennen uusimista.` : 'Kaikki ehtivät uusia kortin ennen vanhenemista.',
        sections: [{ h: 'Vanhenevat 60 päivässä', items: expiring.map(e => `${e.name}: ${e.cert} ${e.late ? 'vanhentunut' : 'vanhenee'} ${dm(Date.parse(e.until))}`) }],
        approveLabel: 'Hyväksy: muistuta henkilöitä', approveHelp: 'Jokainen saa tehtävälistaansa tehtävän uusia kortti.',
        payload: { items: expiring }
      })
    }
    const n = S.L('staff').length
    return { status: n ? `${n} henkilöä · ${expiring.length} korttia vanhenee.` : 'Lisää henkilöstö ja kortit alla.', drafts }
  }

  // 9. Guest service
  RUN.vieraat = async S => {
    const now = Date.now(), drafts = []
    const waiting = [
      ...S.L('rreq').filter(r => r.status === 'open' && now - r.at > 15 * 60000 && now - r.at < DAY).map(r => ({ col: 'rreq', id: r._id, at: r.at, text: `${r.table || r.cabin || ''}: ${{ waiter: 'kutsu tarjoilijalle', bill: 'laskupyyntö', allergy: 'allergiakysymys', question: 'kysymys', reception: 'kysymys vastaanotolle' }[r.kind] || r.kind}${r.q ? ' "' + r.q + '"' : ''}` })),
    ]
    if (waiting.length) drafts.push({
      id: 'odottaa-' + ymd(now) + '-' + hour(now), title: `${waiting.length} vieraan pyyntöä odottaa vastausta`, level: 'warn',
      summary: 'Vanhin ' + Math.round((now - Math.min(...waiting.map(w => w.at))) / 60000) + ' min sitten.',
      sections: [{ h: 'Vastaamatta', items: waiting.map(w => `${hm(w.at)} ${w.text}`) }],
      approveLabel: 'Otan hoitaakseni', approveHelp: 'Pyynnöt merkitään otetuiksi sinun nimelläsi, ja vieras näkee, että asia on työn alla.',
      payload: { items: waiting.map(w => ({ col: w.col, id: w.id })) }
    })
    const company = S.set('settings', 'company').name || 'PolarQ'
    for (const c of S.L('cabins')) {
      const g = c.guest; if (!g || !g.to || g.to > now || now - g.to > 2 * DAY) continue
      drafts.push(feedbackDraft(S, 'mokki-' + c._id + '-' + ymd(g.to), `mökki ${c.name || c._id}`, (g.name || '').split(' ')[0], company))
    }
    for (const gr of S.L('groups').filter(g => g.status === 'arrived' && g.eta && now - g.eta < DAY)) {
      drafts.push(feedbackDraft(S, 'ryhma-' + gr._id, gr.name, '', company, gr.guide))
    }
    const shareMin = (S.set('settings', 'reviews').shareMin) || 4
    for (const f of S.L('feedback').filter(f => f.stars < shareMin && !f.handledAt && now - f.at < 14 * DAY && !f.sample)) {
      drafts.push({
        id: 'heikko-' + f._id, title: `Heikko arvio ${f.stars}/5: ${f.what || 'vieras'}`, level: f.stars <= 2 ? 'risk' : 'warn',
        summary: f.text ? `"${f.text.slice(0, 300)}"` : 'Vieras ei kirjoittanut kommenttia.',
        sections: [{ h: 'Ehdotus', items: ['Ota yhteyttä vieraaseen tänään ja kysy, mitä voimme korjata', 'Korjaa syy: tee tarvittaessa vika tai tehtävä huoltoon', `Arvio ${dm(f.at)}${f.name ? ', ' + f.name : ''}`] }],
        approveLabel: 'Merkitse käsitellyksi', approveHelp: 'Arvio ei näy nettisivulla. Merkitse käsitellyksi, kun olet ollut yhteydessä vieraaseen.',
        payload: { feedback: f._id }
      })
    }
    const fb = S.L('feedback').filter(f => f.at > now - 30 * DAY)
    const avg = fb.length ? (fb.reduce((a, f) => a + f.stars, 0) / fb.length).toFixed(1) : null
    return { status: `${waiting.length} odottaa · palautteita 30 pv: ${fb.length}${avg ? ', keskiarvo ' + avg + '/5' : ''}`, drafts }
  }
  function feedbackDraft(S, key, what, first, company, guide) {
    const existing = get('agent', 'palaute-' + key)
    const token = existing && existing.payload && existing.payload.token || randomBytes(9).toString('hex')
    const link = '/palaute/' + token
    const txt = {
      fi: `Hei${first ? ' ' + first : ''}! Kiitos, että olit vieraanamme (${what}). Kertoisitko, miten onnistuimme? Vastaaminen vie 30 sekuntia: {LINK}\n${company}`,
      en: `Hi${first ? ' ' + first : ''}! Thank you for visiting us. How did we do? It takes 30 seconds: {LINK}\n${company}`,
      de: `Hallo${first ? ' ' + first : ''}! Danke für Ihren Besuch. Wie waren wir? Es dauert 30 Sekunden: {LINK}\n${company}`
    }
    return {
      id: 'palaute-' + key, title: `Pyydä palaute: ${what}`, level: 'info',
      summary: guide ? `Opas ${guide} voi jakaa linkin ryhmälle.` : 'Viesti on valmis kolmella kielellä.',
      sections: [{ h: 'Palautelinkki', items: ['Vieras antaa tähdet 1–5 ja kommentin. Vastaukset näkyvät viikkoraportissa.'] }],
      copy: Object.entries(txt).map(([k, v]) => ({ label: 'Viesti ' + { fi: 'suomeksi', en: 'englanniksi', de: 'saksaksi' }[k], text: v, link: true })),
      approveLabel: 'Hyväksy: avaa palautelinkki', approveHelp: 'Linkki aktivoituu. Lähetä viesti vieraalle.',
      payload: { token, what, key }
    }
  }

  // 10. Weekly report
  RUN.viikko = async S => {
    const now = Date.now(), since = now - 7 * DAY, wk = isoWeek(now)
    const price = S.cfg.pricePerDay || 250
    const sleds = S.L('fleet').map(s => {
      const days = new Set(S.L('checks').filter(c => c.sled === s._id && c.at > now - 30 * DAY).map(c => ymd(c.at))).size
      const cost = S.L('costs').filter(c => c.asset === s._id && c.at > now - 30 * DAY).reduce((a, c) => a + (c.eur || 0), 0)
      const faults = S.L('faults').filter(f => f.sled === s._id && f.at > now - 30 * DAY).length
      return { id: s._id, days, cost, faults, margin: days * price - cost }
    }).sort((a, b) => a.margin - b.margin)
    const avgDays = sleds.reduce((a, s) => a + s.days, 0) / (sleds.length || 1)
    const poor = sleds.filter(s => s.days < avgDays * 0.5 || s.cost > s.days * price * 0.25)
    const inc = S.L('incidents').filter(i => i.at > since)
    const oldFaults = S.L('faults').filter(f => f.status !== 'done' && now - f.at > 3 * DAY)
    const unrev = S.L('incidents').filter(i => !i.reviewed)
    const pending = colList('agent').filter(d => d.status === 'new' && d.agent !== 'viikko')
    const risks = pending.filter(d => d.level !== 'info' && d.agent !== 'aamu').slice(0, 8).map(d => AG[d.agent].name + ': ' + d.title)
    const fb = S.L('feedback').filter(f => f.at > since)
    const checks = S.L('checks').filter(c => c.at > since)
    const sec = [
      { h: 'Kelkkojen kannattavuus 30 pv (arvio)', items: sleds.map(s => `${s.id}: ${s.days} ajopäivää, tulot ~${eur(s.days * price)}, kulut ${eur(s.cost)}, vikoja ${s.faults} → kate ~${eur(s.margin)}`), table: true },
      { h: 'Ei kannata nykyisellään', items: poor.length ? poor.map(s => `${s.id}: ${s.days < avgDays * 0.5 ? 'vähän ajoa' : `korjauskulut ${Math.round(s.cost / (s.days * price || 1) * 100)} % tuloista`} (kate ~${eur(s.margin)}). Harkitse myyntiä tai vaihtoa.`) : ['Kaikki kelkat kannattavia'] },
      { h: 'Viikon toiminta', items: [`Lähtötarkastuksia ${checks.length}`, `Poikkeamia ${inc.length}${inc.filter(i => i.injured).length ? ', henkilövahinkoja ' + inc.filter(i => i.injured).length : ''}`, `Vieraiden palautteita ${fb.length}${fb.length ? ', keskiarvo ' + (fb.reduce((a, f) => a + f.stars, 0) / fb.length).toFixed(1) + '/5' : ''}`] },
      { h: 'Poikkeamat ja auki olevat', items: [...oldFaults.map(f => `Vika auki yli 3 pv: ${f.sled} ${f.note}`), ...unrev.map(i => `Poikkeama käsittelemättä: ${dm(i.at)} ${i.type}`)].concat(oldFaults.length + unrev.length ? [] : ['Ei avoimia poikkeamia']) },
      { h: 'Tulevan viikon riskit', items: risks.length ? risks : ['Ei avoimia riskejä'] }
    ]
    const prev = get('agent', 'viikko-' + wk)
    let ai = prev && prev.payload && prev.payload.ai
    if (aiOn && !ai) {
      try { ai = (await askAI('Olet lappilaisen safariyrityksen talousjohtaja. Kirjoita tästä viikkoraportista johdolle kolmen virkkeen yhteenveto suomeksi: tärkein havainto, suurin riski ja yksi suositus. Ei luetteloita.\n\n' + JSON.stringify(sec))).trim() } catch (e) { ai = '' }
    }
    if (ai) sec.unshift({ h: 'Yhteenveto', items: [ai] })
    return {
      status: `Viikko ${wk.slice(-2)}: ${poor.length} kelkkaa ei kannata, ${risks.length} riskiä.`,
      drafts: [{
        id: 'viikko-' + wk, title: `Viikkoraportti ${wk.slice(-2)}/${wk.slice(0, 4)}`, level: 'info',
        summary: `${poor.length ? poor.map(s => s.id).join(', ') + ' heikoin kate. ' : ''}${oldFaults.length + unrev.length} avointa poikkeamaa, ${risks.length} riskiä.`,
        sections: sec, doc: true, approveLabel: 'Luettu', approveHelp: 'Raportti arkistoidaan. Voit ladata sen milloin vain.',
        payload: { ai }
      }]
    }
  }

  /* ---------- running and approving ---------- */
  let running = null
  async function runAll(only) {
    if (running) return running
    running = (async () => {
      const S = load()
      for (const a of AGENTS) {
        if (only && a.id !== only) continue
        if (!only && S.cfg.off.includes(a.id)) continue
        let out
        try { out = await RUN[a.id](S) } catch (e) { console.error('agent', a.id, e); out = { status: 'Virhe: ' + String(e.message || e).slice(0, 120), drafts: [] } }
        const seen = new Set()
        for (const d of out.drafts) {
          seen.add(d.id)
          const old = get('agent', d.id)
          if (old && old.status !== 'new') continue // a person already decided: keep it
          putDoc('agent', d.id, { ...d, agent: a.id, status: 'new', created: old ? old.created : Date.now(), updated: Date.now() })
        }
        // Drafts that no longer apply (fixed, resolved) are withdrawn
        for (const d of colList('agent')) if (d.agent === a.id && d.status === 'new' && !seen.has(d._id)) putDoc('agent', d._id, { ...strip(d), status: 'gone', updated: Date.now() })
        putDoc('agentrun', a.id, { at: Date.now(), status: out.status, drafts: out.drafts.length })
      }
    })()
    try { await running } finally { running = null }
  }

  const task = (title, assignee, unit, by, prio = 'normal', dueDays = 3) => {
    const id = 'ag' + randomBytes(6).toString('hex')
    if (!assignee) assignee = ((get('settings', 'staff') || {}).maint || [])[0] || ''
    putDoc('tasks', id, { title, assignee, unit: unit || '', at: Date.now(), due: Date.now() + dueDays * DAY, prio, status: 'open', createdBy: 'Agentti · ' + by })
  }
  const APPLY = {
    aamu(d, u) {
      const brief = get('settings', 'brief') || {}
      putDoc('settings', 'brief', { ...brief, text: d.payload.brief, by: 'Agentti, hyväksyi ' + u.name, updatedAt: Date.now() })
      for (const r of d.payload.plan) {
        const g = get('groups', r.group); if (g) putDoc('groups', r.group, { ...g, plan: { sleds: r.sleds, animals: r.animals, vehicles: r.vehicles, by: u.name, at: Date.now() } })
        for (const a of r.animals) putDoc('work', a + '_' + ymd(Date.now()), { asset: a, at: Date.now(), group: r.group })
      }
      return 'Suunnitelma on oppaiden aamuohjeessa.'
    },
    saa(d, u) {
      const brief = get('settings', 'brief') || {}
      putDoc('settings', 'brief', { ...brief, text: (brief.text || '') + `\n\nSÄÄRISKI (${d.payload.why}): ` + d.payload.gear.join(' · '), by: 'Agentti, hyväksyi ' + u.name, updatedAt: Date.now() })
      for (const id of d.payload.groups) { const g = get('groups', id); if (g) putDoc('groups', id, { ...g, risk: d.payload.why }) }
      return 'Retket merkitty riskiin ja varusteet lisätty aamuohjeeseen.'
    },
    ennuste(d, u) { for (const it of d.payload.items) task('Ennakkohuolto: ' + it.name + ' (' + it.why + ')', null, it.id, u.name); return d.payload.items.length + ' huoltotehtävää luotu.' },
    tukes() { return 'Raportti hyväksytty.' },
    mvika(d) { const f = get('faults', d.payload.fault); if (f) putDoc('faults', d.payload.fault, { ...f, assignee: d.payload.who }); return `Vika annettu: ${d.payload.who}. Lähetä vielä WhatsApp-viesti.` },
    mmuistutus(d) { const f = get('faults', d.payload.fault); if (f) putDoc('faults', d.payload.fault, { ...f, remindedAt: Date.now() }); return 'Merkitty muistutetuksi.' },
    mvaihto(d, u) {
      for (const c of d.payload.cabins) {
        const id = 'ag' + randomBytes(6).toString('hex')
        putDoc('tasks', id, { title: 'Vaihtotarkastus vieraan lähdettyä', assignee: d.payload.who, unit: c.id, at: Date.now(), due: c.to, prio: 'normal', status: 'open', createdBy: 'Agentti · ' + u.name })
      }
      return d.payload.cabins.length + ' tehtävää luotu.'
    },
    maara() { return 'Muistutus merkitty.' },
    mkylma(d, u) { putDoc('faults', 'f' + randomBytes(8).toString('hex'), { sled: d.payload.cabin, kind: 'cabin', at: Date.now(), by: 'Agentti · ' + u.name, items: ['Lämmitys'], sev: 'high', note: `Sisälämpö ${d.payload.temp.toFixed(1)} °C, vieras mökissä`, status: 'open', assignee: d.payload.who }); return `Vika kirjattu ja annettu: ${d.payload.who}.` },
    'tukes-ilm'(d, u) { const i = get('incidents', d.payload.incident); if (i) putDoc('incidents', d.payload.incident, { ...i, reviewed: true, reviewedAt: Date.now(), reviewedBy: u.name }); return 'Poikkeama merkitty käsitellyksi.' },
    vahinko(d, u) { const i = get('incidents', d.payload.incident); if (i) putDoc('incidents', d.payload.incident, { ...i, damagePack: Date.now() }); return 'Vahinkopaketti valmis ladattavaksi.' },
    tilaus(d, u) {
      for (const o of d.payload.orders) {
        for (const l of o.lines) { const s = get('stock', l.id); if (s) putDoc('stock', l.id, { ...s, orderedAt: Date.now(), orderedQty: l.qty }) }
        task('Vastaanota tilaus: ' + o.supplier, null, '', u.name, 'normal', 7)
      }
      return 'Tilaukset merkitty. Muista lähettää viestit toimittajille.'
    },
    kuorma(d) { for (const id of d.payload.assets) { const a = get('assets', id); if (a) putDoc('assets', id, { ...a, restDay: d.payload.day }) } return 'Lepopäivä merkitty huomiselle.' },
    terveys(d, u) {
      for (const it of d.payload.items) {
        const h = get('health', it.health); if (h) putDoc('health', it.health, { ...h, taskAt: Date.now() })
        task(`${it.what}: ${it.asset} viimeistään ${dm(Date.parse(it.due))}`, d.payload.vet, it.asset, u.name, 'high', Math.max(1, Math.round((Date.parse(it.due) - Date.now()) / DAY)))
      }
      return 'Muistutukset lähtivät eläinlääkärin tehtävälistaan.'
    },
    kortti(d, u) {
      for (const it of d.payload.items) {
        const s = get('staff', it.staff)
        if (s) putDoc('staff', it.staff, { ...s, certs: (s.certs || []).map(c => c.name === it.cert ? { ...c, reminded: Date.now() } : c) })
        task(`Uusi ${it.cert} (voimassa ${dm(Date.parse(it.until))})`, it.name, '', u.name, 'high', 14)
      }
      return 'Muistutukset annettu.'
    },
    perehdytys(d, u) { const s = get('staff', d.payload.staff); if (s) putDoc('staff', d.payload.staff, { ...s, onboarded: 'sent' }); task('Perehdytys: käy lista läpi esihenkilön kanssa ensimmäisten päivien aikana', d.payload.name, '', u.name, 'normal', 7); return 'Perehdytys annettu.' },
    odottaa(d, u) {
      for (const it of d.payload.items) { const x = get(it.col, it.id); if (x && (x.status === 'open')) putDoc(it.col, it.id, it.col === 'rreq' ? { ...x, status: 'ack', ackAt: Date.now(), ackBy: u.name } : { ...x, status: 'working', assignee: x.assignee || u.name }) }
      return 'Pyynnöt otettu hoitoon.'
    },
    elvet(d, u) { const f = get('faults', d.payload.fault); if (f) putDoc('faults', d.payload.fault, { ...f, vetSentAt: Date.now(), vetSentBy: u.name }); return 'Merkitty lähetetyksi. Eläinlääkärin kuittaus näkyy vian tiedoissa.' },
    heikko(d, u) { const f = get('feedback', d.payload.feedback); if (f) putDoc('feedback', d.payload.feedback, { ...f, handledAt: Date.now(), handledBy: u.name }); return 'Arvio merkitty käsitellyksi.' },
    palaute(d) { putDoc('fblink', d.payload.token, { what: d.payload.what, key: d.payload.key, at: Date.now() }); return 'Palautelinkki on auki.' },
    viikko() { return 'Merkitty luetuksi.' }
  }
  const applyKey = d => d._id.startsWith('tukes-ilm') ? 'tukes-ilm' : d._id.split('-')[0]
  function decide(id, ok, user) {
    const d = get('agent', id)
    if (!d || d.status !== 'new') return { err: 'Luonnos on jo käsitelty.' }
    let msg = 'Ohitettu.'
    if (ok) { const fn = APPLY[applyKey({ _id: id })]; msg = fn ? fn({ _id: id, ...d }, user) : 'Hyväksytty.' }
    putDoc('agent', id, { ...d, status: ok ? 'ok' : 'skip', decidedBy: user.name, decidedAt: Date.now(), result: msg })
    return { msg }
  }

  /* ---------- sample data for the agents (only on a database that runs the sample) ---------- */
  function seedSample() {
    const co = get('settings', 'company')
    if (!co || !co.sample || get('settings', 'agentsample')) return
    const now = Date.now(), d = n => ymd(now + n * DAY)
    const at = (days, h = 10) => Date.parse(ymd(now - days * DAY) + `T${String(h).padStart(2, '0')}:00:00+02:00`)
    const staff = [
      ['aino', 'Aino K.', 'opas', d(-400), [['Ensiapu EA1', d(25)], ['Moottorikelkkaoppaan koulutus', d(300)]]],
      ['juho', 'Juho P.', 'opas', d(-700), [['Ensiapu EA1', d(-5)], ['Moottorikelkkaoppaan koulutus', d(200)]]],
      ['sanna', 'Sanna L.', 'opas', d(-300), [['Ensiapu EA1', d(400)], ['Poroajon opaskoulutus', d(500)]]],
      ['mikael', 'Mikael R.', 'opas', d(-2), [['Ensiapu EA1', d(700)]], false],
      ['mikko', 'Mikko H.', 'huolto', d(-900), [['Tulityökortti', d(40)]]],
      ['elina', 'Elina V. (koiravastaava)', 'opas', d(-500), [['Ensiapu EA1', d(220)], ['Eläinten hyvinvointikoulutus', d(600)]]],
      ['liisa', 'Liisa T. (tallimestari)', 'ravintola', d(-600), [['Hygieniapassi', d(18)]]]
    ]
    for (const [id, name, role, start, certs, onb] of staff) putDoc('staff', id, { name, role, start, certs: certs.map(([n, u]) => ({ name: n, until: u })), ...(onb === false ? { onboarded: false } : {}), sample: true })
    const stock = [
      ['oljysuodatin', 'Öljynsuodatin Lynx 600', 2, 4, 12, 'kpl', 'Lapin Kelkkahuolto'], ['jarrupalat', 'Jarrupalat Lynx', 1, 4, 10, 'paria', 'Lapin Kelkkahuolto'],
      ['kulutusterat', 'Suksen kulutusterät', 6, 4, 12, 'kpl', 'Lapin Kelkkahuolto'], ['2t', '2T-öljy', 14, 20, 60, 'l', 'Lapin Kelkkahuolto'],
      ['koiranruoka', 'Koiranruoka (työkoira)', 60, 100, 300, 'kg', 'Pohjolan Rehu'], ['tossut', 'Koirien tossut', 40, 60, 200, 'kpl', 'Pohjolan Rehu'],
      ['jakala', 'Jäkälä', 8, 5, 20, 'säkkiä', 'Pohjolan Rehu'], ['lampopussit', 'Lämpöpussit asiakkaille', 120, 100, 400, 'kpl', 'Retkitukku'], ['kasvosuojat', 'Kasvosuojat', 30, 40, 120, 'kpl', 'Retkitukku']
    ]
    for (const [id, name, qty, min, max, unit, supplier] of stock) putDoc('stock', id, { name, qty, min, max, unit, supplier, sample: true })
    const dogs = { 'HK-03': [0, 1, 2, 3, 4, 5, 6], 'HK-05': [0, 1, 2, 3, 5, 6], 'HK-01': [1, 3, 5], 'HK-02': [1, 2, 4], 'HK-04': [2, 4, 6], 'HK-06': [1, 3], 'HK-08': [2, 5], 'PO-02': [0, 1], 'PO-04': [2, 4], 'HE-04': [0, 1, 2, 3, 4] }
    for (const [a, ds] of Object.entries(dogs)) for (const n of ds) putDoc('work', a + '_' + ymd(now - n * DAY), { asset: a, at: at(n, 11), sample: true })
    for (const [id, asset, what, due] of [['h1', 'HK-01', 'Rokotus', d(6)], ['h2', 'HK-04', 'Madotus', d(10)], ['h3', 'PO-03', 'Madotus', d(3)], ['h4', 'HE-02', 'Rokotus', d(-2)], ['h5', 'HK-09', 'Rokotus', d(90)]]) putDoc('health', id, { asset, what, due, sample: true })
    const costs = [['K-09', 25, 380, 'Jarrupalat ja levy'], ['K-09', 12, 640, 'Telamatto'], ['K-09', 3, 210, 'Jarrusatula'], ['K-06', 0, 450, 'Suksen kääntövarsi (juuttumisen jälkeen)'], ['K-04', 20, 60, 'Kulutusterä'], ['K-08', 15, 25, 'Takavalon polttimo'], ['K-02', 10, 180, 'Määräaikaishuolto'], ['K-05', 9, 180, 'Määräaikaishuolto']]
    costs.forEach(([asset, days, eurv, what], i) => putDoc('costs', 'c' + i, { asset, at: at(days), eur: eurv, what, sample: true }))
    const groups = [['ag1', 'Huskysafari, Aino K.', 8, 'Aino K.', 10], ['ag2', 'Moottorikelkkasafari, Juho P.', 12, 'Juho P.', 13], ['ag3', 'Porosafari, Sanna L.', 6, 'Sanna L.', 15]]
    const hasToday = colList('groups').some(g => g.eta && ymd(g.eta) === ymd(now))
    if (!hasToday) for (const [id, name, n, guide, h] of groups) putDoc('groups', id, { name, n, guide, by: guide, at: now, eta: Date.parse(ymd(now) + `T${String(h).padStart(2, '0')}:00:00+02:00`), status: 'announced', diet: '', sample: true })
    putDoc('feedback', 'fb1', { stars: 5, text: 'Amazing husky ride, guide was great!', what: 'Huskysafari', at: at(2), sample: true })
    putDoc('feedback', 'fb2', { stars: 4, text: 'Mökki lämmin ja siisti, sauna olisi saanut olla valmiiksi lämmin.', what: 'mökki Revontuli', at: at(3), sample: true })
    putDoc('settings', 'agentsample', { at: now, sample: true })
  }

  /* ---------- pages ---------- */
  const LEVEL = { risk: ['Riski', 'lv-risk'], warn: ['Huomio', 'lv-warn'], info: ['Tieto', 'lv-info'] }
  function draftCard(d, origin) {
    const a = AG[d.agent] || {}, [ln, lc] = LEVEL[d.level] || LEVEL.info
    const copies = (d.copy || []).map(c => { const t = (c.link ? c.text.replace('{LINK}', origin + '/palaute/' + d.payload.token) : c.text).replace(/\{ORIGIN\}/g, origin); return `<div class="cp"><div class="cph"><b>${esc(c.label)}</b><button type="button" class="sec small" data-copy>Kopioi</button></div><textarea readonly rows="${Math.min(8, t.split('\n').length + 1)}">${esc(t)}</textarea></div>` }).join('')
    const links = (d.links || []).map(l => {
      if (l.wa) {
        const ph = phoneOf(l.wa.to), st = get('settings', 'staff') || {}
        const btn = `<a class="btn wa small" target="_blank" rel="noopener" href="${esc('https://wa.me/' + ph + '?text=' + encodeURIComponent(l.wa.text.replace(/\{ORIGIN\}/g, origin)))}">${esc(l.label)}</a>`
        if (ph) return btn
        if (l.vetPhone) return `<form method="post" action="/agentit" class="vetph"><input type="hidden" name="op" value="vet"><input name="vet" value="${esc(st.vet || '')}" placeholder="Eläinlääkärin nimi" maxlength="60" required><input name="vetPhone" type="tel" placeholder="Puhelin, esim. 040 123 4567" maxlength="30" required><button class="sec small">Tallenna eläinlääkäri</button></form><small>Tallenna eläinlääkärin puhelinnumero kerran, niin WhatsApp-viesti menee suoraan hänelle.</small>`
        return btn + `<small>${esc(l.wa.to)}: ei puhelinnumeroa. Lisää se Käyttäjät ja roolit -sivulla, niin viesti menee suoraan hänelle.</small>`
      }
      return `<a class="btn sec small" href="${esc(l.href)}">${esc(l.label)}</a>`
    }).join('')
    const done = d.status !== 'new'
    return `<article class="card draft ${lc}" id="${esc(d._id)}"><div class="dh"><span class="ai">${a.icon || ''}</span><div><small>${esc(a.name)} · ${new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d.updated || d.created)}</small><h3>${esc(d.title)}</h3></div><i class="lv">${ln}</i></div>
<p>${esc(d.summary)}</p>
<details><summary>Näytä tiedot</summary>${(d.sections || []).map(s => `<h4>${esc(s.h)}</h4><ul>${s.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}${copies}</details>
${done ? `<p class="${d.status === 'ok' ? 'ok' : 'muted'}">${d.status === 'ok' ? '✓ Hyväksyi' : 'Ohitti'} ${esc(d.decidedBy)} ${dm(d.decidedAt)} klo ${hm(d.decidedAt)}${d.result && d.status === 'ok' ? '. ' + esc(d.result) : ''}</p>` : ''}
<div class="sendrow">${!done ? `<form method="post" action="/agentit"><input type="hidden" name="op" value="ok"><input type="hidden" name="id" value="${esc(d._id)}"><button>${esc(d.approveLabel || 'Hyväksy')}</button></form><form method="post" action="/agentit"><input type="hidden" name="op" value="skip"><input type="hidden" name="id" value="${esc(d._id)}"><button class="sec">Ohita</button></form>` : ''}${d.doc ? `<a class="btn sec" href="/agentit/doc/${esc(d._id)}" target="_blank">Lataa raportti</a>` : ''}${links}</div>
${!done && d.approveHelp ? `<small>${esc(d.approveHelp)}</small>` : ''}</article>`
  }

  function page({ user, shell, msg = '', err = '', answer = null, question = '', origin = '', tab = '' }) {
    const S = load()
    const drafts = colList('agent').filter(d => d.status !== 'gone')
    const pending = drafts.filter(d => d.status === 'new').sort((a, b) => ({ risk: 0, warn: 1, info: 2 })[a.level] - ({ risk: 0, warn: 1, info: 2 })[b.level] || b.updated - a.updated)
    const decided = drafts.filter(d => d.status === 'ok' || d.status === 'skip').sort((a, b) => b.decidedAt - a.decidedAt).slice(0, 15)
    const runs = Object.fromEntries(colList('agentrun').map(r => [r._id, r]))
    const tabs = [['', `Odottaa sinua${pending.length ? ` <b class="cnt">${pending.length}</b>` : ''}`], ['agentit', 'Agentit'], ['tiedot', 'Varasto ja henkilöstö'], ['historia', 'Historia']]
    const nav = `<nav class="tabs">${tabs.map(([k, l]) => `<a href="/agentit${k ? '?t=' + k : ''}" ${tab === k ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`
    let body = ''
    if (tab === '') {
      body = (aiOn ? `<form class="card ask" method="post" action="/agentit"><input type="hidden" name="op" value="ask"><label>Kysy PolarQ:lta<small>Esim. "Mitkä kelkat eivät kannata?" tai "Kuka opas on ajanut eniten tässä kuussa?"</small><input name="q" value="${esc(question)}" maxlength="300" placeholder="Kirjoita kysymys"></label><button>Kysy</button>${answer ? `<div class="answer">${esc(answer).replace(/\n/g, '<br>')}</div>` : ''}</form>` : '')
        + (pending.length ? pending.map(d => draftCard(d, origin)).join('') : '<div class="card"><h2>Kaikki kuitattu ✓</h2><p class="muted">Agentit tarkistavat tilanteen puolen tunnin välein. Uudet luonnokset tulevat tähän.</p></div>')
    } else if (tab === 'agentit') {
      body = `<p class="muted">Agentit tekevät kaiken luonnoksina. Ihminen kuittaa rahaan ja turvallisuuteen liittyvät päätökset.</p>` + AGENTS.map(a => {
        const r = runs[a.id], off = S.cfg.off.includes(a.id)
        return `<div class="card agent${off ? ' off' : ''}"><div class="dh"><span class="ai">${a.icon}</span><div><h3>${esc(a.name)}</h3><small>${esc(a.desc)}</small></div></div>
<p class="st">${off ? 'Pois päältä' : r ? esc(r.status) + ` <small>· tarkistettu ${hm(r.at)}</small>` : 'Ei ajettu vielä'}</p>
<div class="sendrow"><form method="post" action="/agentit"><input type="hidden" name="op" value="run"><input type="hidden" name="agent" value="${a.id}"><button class="sec small">Aja nyt</button></form>
<form method="post" action="/agentit"><input type="hidden" name="op" value="toggle"><input type="hidden" name="agent" value="${a.id}"><button class="sec small">${off ? 'Ota käyttöön' : 'Pois päältä'}</button></form></div></div>`
      }).join('') + `<form class="card" method="post" action="/agentit"><input type="hidden" name="op" value="cfg"><h2>Asetukset</h2>
<div class="row"><label>Paikkakunta sääennusteeseen<input name="place" value="${esc(S.cfg.place || S.set('settings', 'company').place || '')}"></label>
<label>Pakkasraja (°C)<input name="coldLimit" type="number" value="${esc(S.cfg.coldLimit)}"></label>
<label>Tuuliraja (m/s)<input name="windLimit" type="number" value="${esc(S.cfg.windLimit)}"></label>
<label>Kelkan tulo / ajopäivä (€)<input name="pricePerDay" type="number" value="${esc(S.cfg.pricePerDay)}"></label>
<label>Vahingon omavastuu (€)<input name="deductible" type="number" value="${esc(S.cfg.deductible || 800)}"></label></div><button>Tallenna</button></form>
<form class="card" method="post" action="/agentit"><input type="hidden" name="op" value="wx"><h2>Kirjaa sää käsin</h2><p class="muted">Jos Ilmatieteen laitoksen ennustetta ei saada, kirjaa päivän alin lämpötila ja kovin tuuli.</p>
<div class="row"><label>Alin lämpötila (°C)<input name="min" type="number" step="1" required></label><label>Tuuli (m/s)<input name="wind" type="number" step="1" value="0"></label></div><button class="sec">Tallenna tämän päivän sää</button></form>`
    } else if (tab === 'tiedot') {
      const stock = S.L('stock').sort((a, b) => (a.qty / a.min) - (b.qty / b.min))
      const staff = S.L('staff').sort((a, b) => a.name.localeCompare(b.name))
      body = `<div class="card"><h2>Mökit</h2><div class="sendrow"><a class="btn sec small" href="/vaihto">Vaihtopäivä</a><a class="btn sec small" href="/korjaus">Korjaukset ja määräaikaiset</a><a class="btn sec small" href="/korjaus/raportti" target="_blank">Määräaikaishuoltojen raportti</a></div></div><div class="card"><h2>Varasto</h2><p class="muted">Päivitä saldo, kun otat tavaraa käyttöön tai toimitus saapuu.</p>
${stock.map(s => `<form class="srow${s.qty <= s.min ? ' low' : ''}" method="post" action="/agentit"><input type="hidden" name="op" value="stock"><input type="hidden" name="id" value="${esc(s._id)}"><div><b>${esc(s.name)}</b><small>${esc(s.supplier || '')} · raja ${s.min} ${esc(s.unit)}${s.orderedAt ? ` · tilattu ${s.orderedQty} ${esc(s.unit)} ${dm(s.orderedAt)}` : ''}</small></div><input name="qty" type="number" value="${s.qty}" aria-label="Saldo"><button class="sec small">Tallenna</button>${s.orderedAt ? `<button class="small" name="recv" value="1">Toimitus saapui</button>` : ''}</form>`).join('')}
<details><summary>Lisää tuote</summary><form method="post" action="/agentit"><input type="hidden" name="op" value="addstock"><div class="row"><label>Nimi<input name="name" required></label><label>Toimittaja<input name="supplier"></label><label>Toimittajan sähköposti<input name="email" type="email"></label><label>Saldo<input name="qty" type="number" required></label><label>Tilausraja<input name="min" type="number" required></label><label>Tilataan enintään<input name="max" type="number"></label><label>Yksikkö<input name="unit" value="kpl"></label></div><button>Lisää</button></form></details></div>
<div class="card"><h2>Henkilöstö ja kortit</h2>
${staff.map(p => `<details class="user"><summary><b>${esc(p.name)}</b><span class="tags">${(p.certs || []).map(c => `<i class="${Date.parse(c.until) < Date.now() ? 'bad' : Date.parse(c.until) < Date.now() + 60 * DAY ? 'warn' : ''}">${esc(c.name)} ${c.until ? dm(Date.parse(c.until)) : ''}</i>`).join('')}</span></summary>
<form method="post" action="/agentit"><input type="hidden" name="op" value="cert"><input type="hidden" name="id" value="${esc(p._id)}"><div class="row"><label>Kortti<input name="cert" list="certs" required></label><label>Voimassa asti<input name="until" type="date" required></label></div><button class="sec small">Lisää tai päivitä kortti</button></form></details>`).join('')}
<datalist id="certs"><option>Ensiapu EA1</option><option>Hätäensiapu</option><option>Moottorikelkkaoppaan koulutus</option><option>Hygieniapassi</option><option>Tulityökortti</option></datalist>
<details><summary>Lisää henkilö</summary><form method="post" action="/agentit"><input type="hidden" name="op" value="addstaff"><div class="row"><label>Nimi<input name="name" required></label><label>Rooli<input name="role" value="opas"></label></div><label class="chk"><input type="checkbox" name="new" value="1" checked><span><b>Uusi työntekijä</b><small>Agentti tekee perehdytyslistan</small></span></label><button>Lisää</button></form></details></div>`
    } else {
      const fb = S.L('feedback').sort((a, b) => b.at - a.at).slice(0, 10)
      body = (decided.length ? decided.map(d => draftCard(d, origin)).join('') : '<div class="card"><p class="muted">Ei vielä kuitattuja luonnoksia.</p></div>')
        + `<div class="card"><h2>Vieraiden palautteet</h2>${fb.length ? `<ul>${fb.map(f => `<li>${'★'.repeat(f.stars)}${'☆'.repeat(5 - f.stars)} ${esc(f.what || '')} ${dm(f.at)}${f.text ? ': ' + esc(f.text) : ''}</li>`).join('')}</ul>` : '<p class="muted">Ei vielä palautteita.</p>'}</div>`
    }
    return shell('Agentit', `<p><a href="/#${isAdminRoles(user) ? 'johto' : 'vastuu'}">← Takaisin</a></p><h1>Agentit</h1><p class="muted">Agentit valmistelevat, sinä päätät.</p>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}${nav}${body}
<script src="/agentit.js"></script>`)
  }
  const isAdminRoles = u => u.roles.includes('johto')

  function docPage(d) {
    const co = (get('settings', 'company') || {}).name || ''
    return `<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>${esc(d.title)}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:800px;margin:30px auto;padding:0 20px;color:#111}h1{font-size:24px}h2{font-size:17px;margin-top:22px;border-bottom:1px solid #ccc}li{margin:3px 0}.m{color:#555}pre{white-space:pre-wrap;background:#f4f4f4;padding:12px;border-radius:6px}@media print{button{display:none}}</style></head><body>
<p class="m">${esc(co)} · PolarQ · ${new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' }).format(Date.now())}</p><h1>${esc(d.title)}</h1><p>${esc(d.summary)}</p>
${(d.sections || []).map(s => `<h2>${esc(s.h)}</h2><ul>${s.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}
${(d.copy || []).map(c => `<h2>${esc(c.label)}</h2><pre>${esc(c.text)}</pre>`).join('')}
${d.status === 'ok' ? `<p class="m">Hyväksyi ${esc(d.decidedBy)} ${dm(d.decidedAt)} klo ${hm(d.decidedAt)}</p>` : '<p class="m">Luonnos, ei vielä hyväksytty.</p>'}
<button onclick="print()">Tulosta tai tallenna PDF</button></body></html>`
  }

  function feedbackPage(shell, token, done = false, err = '') {
    const l = get('fblink', token)
    if (!l) return null
    if (done) return shell('Kiitos', '<div class="card narrow"><h1>Kiitos! 🙏</h1><p>Thank you! Danke!</p></div>')
    return shell('Palaute', `<form class="card narrow" method="post"><h1>Miten onnistuimme?</h1><p class="muted">How did we do? · Wie waren wir?</p>${err ? `<p class="err">${esc(err)}</p>` : ''}
<div class="stars">${[5, 4, 3, 2, 1].map(n => `<input type="radio" name="stars" id="s${n}" value="${n}" required><label for="s${n}" title="${n}">★</label>`).join('')}</div>
<label>Kommentti (valinnainen) · Comment<textarea name="text" rows="4" maxlength="1000"></textarea></label><button>Lähetä · Send</button></form>`)
  }

  async function ask(question) {
    const S = load()
    const since = Date.now() - 60 * DAY
    const slim = {}
    for (const c of ['fleet', 'faults', 'incidents', 'checks', 'assets', 'tasks', 'groups', 'cabins', 'staff', 'stock', 'costs', 'work', 'health', 'feedback']) {
      slim[c] = S.L(c).filter(x => !x.at || x.at > since).map(x => { const { _id, sample, photo, wifi, guest, ...r } = x; return { id: _id, ...r } }).slice(0, 400)
    }
    for (const c of ['faults', 'incidents', 'checks', 'tasks', 'groups', 'costs', 'work', 'feedback']) slim[c] = slim[c].map(x => ({ ...x, at: x.at ? ymd(x.at) : undefined }))
    const prompt = `Olet PolarQ-järjestelmän avustaja lappilaiselle safariyritykselle. Vastaa johdon kysymykseen lyhyesti suomeksi (enintään 8 virkettä tai lyhyt lista) pelkästään alla olevan datan perusteella. Jos data ei riitä, sano se. Kelkan tulo arvioidaan ${S.cfg.pricePerDay} € / ajopäivä (checks = ajopäivät), kulut ovat costs-taulussa. Tänään on ${ymd(Date.now())}.\n\nKysymys: ${question}\n\nData (JSON, 60 pv):\n${JSON.stringify(slim)}`
    return (await askAI(prompt)).trim()
  }

  return { runAll, decide, page, docPage, feedbackPage, ask, seedSample, load, get, putDoc, colList, pendingCount: () => colList('agent').filter(d => d.status === 'new').length }
}

