// Guest services: every booked guest gets their own secret page /v/<token>.
// Staff add the booking on /vieraat and send the link by WhatsApp or e-mail before arrival.
// The page changes with the stay: before arrival (door code, route, weather, packing tips,
// warm cabin on arrival), during the stay (sauna and hot tub timer, extra services,
// northern lights alert, assistant in the guest's own language) and after (thanks, feedback).
// When the guest reads the cabin tag with the same phone, the tag opens this page.
import { randomBytes } from 'node:crypto'
import { localTime } from './locks.js'

const TZ = 'Europe/Helsinki', MIN = 60000, HOUR = 3600000, DAY = 86400000
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const ymd = t => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(t)
const hourOf = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(t))
const monthOf = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, month: 'numeric' }).format(t))
const LOC = { fi: 'fi-FI', en: 'en-GB', de: 'de-DE' }
const hm = (t, l = 'fi') => new Intl.DateTimeFormat(LOC[l], { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t)
const day = (t, l = 'fi') => new Intl.DateTimeFormat(LOC[l], { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric' }).format(t)
const first = n => String(n || '').trim().split(/[ &,]/)[0]
const euro = n => (Math.round(n * 100) / 100).toString().replace('.', ',') + ' €'
const LANGS = { fi: 'Suomi', en: 'English', de: 'Deutsch' }
const LEAD = { sauna: 60, tub: 120 } // minutes the heater needs before the ready time
const READY = { sauna: 60, tub: 36 } // °C that counts as ready

export const SERVICE_DEFAULTS = [
  { id: 'revontulet', icon: '🌌', fi: 'Revontulisafari', en: 'Northern lights safari', de: 'Nordlicht-Safari', price: 89, unit: 'hlö', time: true },
  { id: 'kelkka', icon: '🛷', fi: 'Moottorikelkka 2 h', en: 'Snowmobile for 2 hours', de: 'Schneemobil für 2 Stunden', price: 140, unit: 'kelkka', time: true },
  { id: 'poyta', icon: '🍽️', fi: 'Pöytä ravintolasta', en: 'Restaurant table', de: 'Tisch im Restaurant', price: 0, unit: 'hlö', time: true },
  { id: 'aamiainen', icon: '🥐', fi: 'Aamiaiskori mökkiin', en: 'Breakfast basket to the cabin', de: 'Frühstückskorb in die Hütte', price: 18, unit: 'hlö', time: true },
  { id: 'puut', icon: '🪵', fi: 'Polttopuukori', en: 'Basket of firewood', de: 'Korb Brennholz', price: 15, unit: 'kori', time: false },
  { id: 'myohainen', icon: '🕑', fi: 'Myöhäinen lähtö klo 14 asti', en: 'Late check-out until 14:00', de: 'Späte Abreise bis 14 Uhr', price: 40, unit: '', time: false }
]
const UNITS = { hlö: { en: 'person', de: 'Person' }, kelkka: { en: 'snowmobile', de: 'Schneemobil' }, kori: { en: 'basket', de: 'Korb' } }
export const GUESTSVC_DEFAULTS = { kpMin: 3, cloudMax: 60, checkin: '16.00', relay: {} }

/* ---------- texts in the guest's language ---------- */
const T = {
  fi: {
    hi: 'Hei', welcome: 'Tervetuloa', yourStay: 'Majoituksesi', arrive: 'Saapuminen', depart: 'Lähtö', from: 'alkaen', by: 'mennessä',
    arrival: 'Saapuminen', address: 'Osoite', route: 'Ajo-ohje kartalle', door: 'Ovikoodi', doorValid: 'Toimii {a} – {b}. Paina koodi lukon näppäimistöön.', doorLater: 'Ovikoodisi näkyy tässä kaksi päivää ennen saapumista.', doorDesk: 'Saat avaimen vastaanotosta.',
    wifi: 'WLAN', net: 'Verkko', pass: 'Salasana',
    weather: 'Sää ja pakkaaminen', wxNone: 'Sääennuste näkyy tässä, kun saapumiseen on alle viikko.', wxSrc: 'Ilmatieteen laitos',
    pack: { cold: 'Todella kylmää. Ota villakerrasto ihoa vasten, lämmin välikerros, villasukat, kypärämyssy ja paksut lapaset. Safareille saat meiltä haalarit, kengät ja lapaset.', cool: 'Pakkasta. Ota pipo, lapaset, villasukat ja kerrospukeutumiseen sopivat vaatteet. Safareille saat meiltä lämpimän varustuksen.', mild: 'Lauhaa. Ota vedenpitävät kengät ja kerrospukeutumiseen sopivat vaatteet.' },
    packAlways: 'Muista myös otsalamppu revontuliretkelle ja uimapuku saunaan ja poreammeeseen.',
    warm: 'Lämmin mökki valmiiksi', warmText: 'Kerro, milloin olet perillä, niin mökki on lämmin ja sauna valmis, kun tulet.', warmHeat: 'Mökki lämpimäksi', warmSauna: 'Sauna valmiiksi', eta: 'Arvioitu saapumisaika', warmSend: 'Lähetä toive', warmDone: 'Toive lähetetty. Mökki on lämmin, kun tulet{s}.', warmSaunaAt: ' ja sauna valmis klo {t}',
    heatTitle: 'Sauna ja poreamme', heatText: 'Valitse, milloin haluat saunan tai poreammeen valmiiksi.', sauna: 'Sauna', tub: 'Poreamme', readyAt: 'Valmis klo', heatSend: 'Laita lämpenemään', heatSentSauna: 'Sauna on valmis noin klo {t}.', heatSentTub: 'Poreamme on valmis noin klo {t}.', heatStart: 'lämmitys alkaa klo {t}', nowTemp: 'nyt {v} °C', ready: 'Valmis ✓', heating: 'Lämpenee', waiting: 'Odottaa', heatStaff: 'Henkilökunta käynnistää lämmityksen ajoissa.', cancel: 'Peru',
    services: 'Lisäpalvelut', servicesText: 'Varaa suoraan puhelimesta. Laskutetaan lähtiessä.', free: 'Maksuton', per: '/', qty: 'Määrä', when: 'Milloin', note: 'Lisätieto (valinnainen)', order: 'Varaa', ordered: 'Varauksesi', st: { new: 'Odottaa vahvistusta', ok: 'Vahvistettu ✓', no: 'Ei onnistu, ole hyvä ja kysy vastaanotosta' }, orderSent: 'Varaus lähetetty. Saat vahvistuksen tälle sivulle.',
    aurora: 'Revontulihälytys', auroraText: 'Puhelimesi ilmoittaa, kun revontulia todennäköisesti näkyy ja taivas on selkeä. Ilmoitus tulee enintään kerran yössä.', auroraOn: 'Ilmoita minulle revontulista', auroraIsOn: 'Revontulihälytys on päällä ✓', auroraOff: 'Lopeta ilmoitukset', auroraNow: 'Nyt', auroraGood: 'Hyvä mahdollisuus nähdä revontulia! Mene ulos pimeään paikkaan.', auroraMaybe: 'Revontulia voi näkyä. Katso pohjoiseen.', auroraLow: 'Revontulia ei juuri nyt odoteta.', auroraDay: 'Revontulia näkyy pimeään aikaan elokuun lopusta huhtikuun alkuun.', cloud: 'pilvisyys', ios: 'iPhonessa: paina Safarin Jaa-painiketta, valitse "Lisää Koti-valikkoon", avaa sivu kotivalikosta ja paina painiketta uudelleen.', noPush: 'Tämä selain ei tue ilmoituksia.', blocked: 'Ilmoitukset on estetty. Salli ne selaimen asetuksista.',
    ask: 'Kysy mitä vain', askText: 'Esimerkiksi: Miten takka sytytetään? Missä on lähin kauppa? Vastaan omalla kielelläsi.', askPh: 'Kirjoita kysymyksesi', askBtn: 'Kysy', askNote: 'Vastaukset perustuvat yrityksen ohjeisiin. Hätätilanteessa soita 112.', askOff: 'Avustaja ei ole juuri nyt käytössä. Soita päivystykseen.',
    leave: 'Lähtö', leaveToday: 'Lähtö tänään klo {t}', leaveTomorrow: 'Lähtö huomenna klo {t}', leaveList: ['Vie roskat lajiteltuina roskakatokseen', 'Laita astiat tiskikoneeseen', 'Varmista, että takka on sammunut ja kiuas pois päältä', 'Sulje ikkunat'], leaveLock: 'Ovi lukittuu itsestään, kun suljet sen. Ovikoodisi lakkaa toimimasta klo {t}.', leaveLate: 'Tarvitsetko lisäaikaa? Varaa myöhäinen lähtö.',
    thanks: 'Kiitos, että vierailit!', thanksText: 'Toivottavasti viihdyit. Kertoisitko, miten onnistuimme? Se vie alle minuutin.', feedback: 'Anna palautetta', again: 'Tervetuloa uudelleen!',
    guide: 'Mökin ohjeet ja vikailmoitus', emergency: 'Hätätilanne', call: 'Soita 112', duty: 'Päivystys', notifyOn: 'Ilmoitukset puhelimeen',
    push: { aurora: ['🌌 Revontulia näkyvissä!', 'Taivas on selkeä ja revontulet todennäköisiä. Mene ulos pimeään paikkaan ja katso pohjoiseen.'], leave: ['Lähtö huomenna klo {t}', 'Kiitos, että olet ollut vieraanamme. Ovi lukittuu itsestään, kun lähdet.'], thanks: ['Kiitos vierailusta!', 'Kertoisitko, miten onnistuimme? Vie alle minuutin.'], ok: ['Varaus vahvistettu ✓', '{s}'], no: ['Varaus ei onnistu', '{s}: kysy vaihtoehtoa vastaanotosta.'], ready: ['♨️ {s} on valmis', 'Nauti!'] }
  },
  en: {
    hi: 'Hi', welcome: 'Welcome', yourStay: 'Your stay', arrive: 'Arrival', depart: 'Departure', from: 'from', by: 'by',
    arrival: 'Arrival', address: 'Address', route: 'Directions on the map', door: 'Door code', doorValid: 'Valid {a} – {b}. Enter the code on the lock keypad.', doorLater: 'Your door code appears here two days before you arrive.', doorDesk: 'Please collect your key from reception.',
    wifi: 'Wi-Fi', net: 'Network', pass: 'Password',
    weather: 'Weather and packing', wxNone: 'The forecast appears here when you arrive within a week.', wxSrc: 'Finnish Meteorological Institute',
    pack: { cold: 'Very cold. Bring wool base layers, a warm mid layer, wool socks, a balaclava and thick mittens. We provide overalls, boots and mittens for the safaris.', cool: 'Below freezing. Bring a hat, mittens, wool socks and clothes you can layer. We provide warm gear for the safaris.', mild: 'Mild. Bring waterproof shoes and clothes you can layer.' },
    packAlways: 'Also pack a headlamp for aurora walks and a swimsuit for the sauna and hot tub.',
    warm: 'Warm cabin on arrival', warmText: 'Tell us when you will arrive, and the cabin will be warm and the sauna ready.', warmHeat: 'Warm cabin', warmSauna: 'Sauna ready', eta: 'Estimated arrival time', warmSend: 'Send request', warmDone: 'Request sent. The cabin will be warm when you arrive{s}.', warmSaunaAt: ' and the sauna ready at {t}',
    heatTitle: 'Sauna and hot tub', heatText: 'Choose when you want the sauna or hot tub to be ready.', sauna: 'Sauna', tub: 'Hot tub', readyAt: 'Ready at', heatSend: 'Start heating', heatSentSauna: 'The sauna will be ready at about {t}.', heatSentTub: 'The hot tub will be ready at about {t}.', heatStart: 'heating starts at {t}', nowTemp: 'now {v} °C', ready: 'Ready ✓', heating: 'Heating', waiting: 'Waiting', heatStaff: 'Our staff will start the heater in time.', cancel: 'Cancel',
    services: 'Extra services', servicesText: 'Book right here. Charged at check-out.', free: 'Free', per: '/', qty: 'Quantity', when: 'When', note: 'Note (optional)', order: 'Book', ordered: 'Your bookings', st: { new: 'Waiting for confirmation', ok: 'Confirmed ✓', no: 'Not available, please ask reception' }, orderSent: 'Booking sent. The confirmation appears on this page.',
    aurora: 'Northern lights alert', auroraText: 'Your phone tells you when the northern lights are likely and the sky is clear. At most one alert a night.', auroraOn: 'Alert me about the northern lights', auroraIsOn: 'Northern lights alert is on ✓', auroraOff: 'Stop alerts', auroraNow: 'Now', auroraGood: 'Good chance of northern lights! Go out to a dark spot.', auroraMaybe: 'Northern lights possible. Look north.', auroraLow: 'No northern lights expected right now.', auroraDay: 'Northern lights show in the dark from late August to early April.', cloud: 'cloud cover', ios: 'On iPhone: tap Share in Safari, choose "Add to Home Screen", open the page from the Home Screen and tap the button again.', noPush: 'This browser does not support notifications.', blocked: 'Notifications are blocked. Allow them in the browser settings.',
    ask: 'Ask anything', askText: 'For example: How do I light the fireplace? Where is the nearest shop? Ask in your own language.', askPh: 'Type your question', askBtn: 'Ask', askNote: 'Answers are based on our own instructions. In an emergency call 112.', askOff: 'The assistant is not available right now. Please call our staff.',
    leave: 'Check-out', leaveToday: 'Check-out today at {t}', leaveTomorrow: 'Check-out tomorrow at {t}', leaveList: ['Take the sorted waste to the waste shelter', 'Put the dishes in the dishwasher', 'Make sure the fireplace is out and the sauna stove is off', 'Close the windows'], leaveLock: 'The door locks itself when you close it. Your door code stops working at {t}.', leaveLate: 'Need more time? Book a late check-out.',
    thanks: 'Thank you for staying with us!', thanksText: 'We hope you enjoyed it. Would you tell us how we did? It takes less than a minute.', feedback: 'Give feedback', again: 'Welcome back any time!',
    guide: 'Cabin guide and fault report', emergency: 'Emergency', call: 'Call 112', duty: 'On-call staff', notifyOn: 'Notifications',
    push: { aurora: ['🌌 Northern lights now!', 'The sky is clear and the northern lights are likely. Go out to a dark spot and look north.'], leave: ['Check-out tomorrow at {t}', 'Thank you for staying with us. The door locks itself when you leave.'], thanks: ['Thank you for your visit!', 'Would you tell us how we did? It takes less than a minute.'], ok: ['Booking confirmed ✓', '{s}'], no: ['Booking not available', '{s}: please ask reception for another option.'], ready: ['♨️ {s} is ready', 'Enjoy!'] }
  },
  de: {
    hi: 'Hallo', welcome: 'Willkommen', yourStay: 'Ihr Aufenthalt', arrive: 'Anreise', depart: 'Abreise', from: 'ab', by: 'bis',
    arrival: 'Anreise', address: 'Adresse', route: 'Route auf der Karte', door: 'Türcode', doorValid: 'Gültig {a} – {b}. Code am Tastenfeld des Schlosses eingeben.', doorLater: 'Ihr Türcode erscheint hier zwei Tage vor der Anreise.', doorDesk: 'Den Schlüssel erhalten Sie an der Rezeption.',
    wifi: 'WLAN', net: 'Netzwerk', pass: 'Passwort',
    weather: 'Wetter und Packliste', wxNone: 'Die Vorhersage erscheint hier eine Woche vor der Anreise.', wxSrc: 'Finnischer Wetterdienst',
    pack: { cold: 'Sehr kalt. Wollunterwäsche, warme Zwischenschicht, Wollsocken, Sturmhaube und dicke Fäustlinge mitbringen. Overalls, Stiefel und Fäustlinge für die Safaris stellen wir.', cool: 'Frost. Mütze, Handschuhe, Wollsocken und Kleidung im Zwiebellook mitbringen. Warme Ausrüstung für die Safaris stellen wir.', mild: 'Mild. Wasserdichte Schuhe und Kleidung im Zwiebellook mitbringen.' },
    packAlways: 'Denken Sie auch an eine Stirnlampe für Nordlicht-Spaziergänge und Badesachen für Sauna und Whirlpool.',
    warm: 'Warme Hütte bei Ankunft', warmText: 'Sagen Sie uns, wann Sie ankommen, dann ist die Hütte warm und die Sauna bereit.', warmHeat: 'Hütte aufheizen', warmSauna: 'Sauna bereit', eta: 'Voraussichtliche Ankunft', warmSend: 'Wunsch senden', warmDone: 'Wunsch gesendet. Die Hütte ist warm, wenn Sie ankommen{s}.', warmSaunaAt: ', die Sauna um {t} bereit',
    heatTitle: 'Sauna und Whirlpool', heatText: 'Wählen Sie, wann Sauna oder Whirlpool bereit sein sollen.', sauna: 'Sauna', tub: 'Whirlpool', readyAt: 'Bereit um', heatSend: 'Aufheizen', heatSentSauna: 'Die Sauna ist gegen {t} bereit.', heatSentTub: 'Der Whirlpool ist gegen {t} bereit.', heatStart: 'Aufheizen ab {t}', nowTemp: 'jetzt {v} °C', ready: 'Bereit ✓', heating: 'Heizt auf', waiting: 'Wartet', heatStaff: 'Unser Personal schaltet die Heizung rechtzeitig ein.', cancel: 'Stornieren',
    services: 'Zusatzleistungen', servicesText: 'Direkt hier buchen. Abrechnung bei der Abreise.', free: 'Kostenlos', per: '/', qty: 'Anzahl', when: 'Wann', note: 'Hinweis (optional)', order: 'Buchen', ordered: 'Ihre Buchungen', st: { new: 'Wartet auf Bestätigung', ok: 'Bestätigt ✓', no: 'Nicht möglich, bitte an der Rezeption fragen' }, orderSent: 'Buchung gesendet. Die Bestätigung erscheint auf dieser Seite.',
    aurora: 'Nordlicht-Alarm', auroraText: 'Ihr Handy meldet sich, wenn Nordlichter wahrscheinlich sind und der Himmel klar ist. Höchstens einmal pro Nacht.', auroraOn: 'Bei Nordlicht benachrichtigen', auroraIsOn: 'Nordlicht-Alarm ist an ✓', auroraOff: 'Benachrichtigungen beenden', auroraNow: 'Jetzt', auroraGood: 'Gute Chance auf Nordlicht! Gehen Sie an einen dunklen Ort.', auroraMaybe: 'Nordlicht möglich. Blicken Sie nach Norden.', auroraLow: 'Gerade wird kein Nordlicht erwartet.', auroraDay: 'Nordlichter zeigen sich im Dunkeln von Ende August bis Anfang April.', cloud: 'Bewölkung', ios: 'Auf dem iPhone: In Safari auf Teilen tippen, "Zum Home-Bildschirm" wählen, die Seite dort öffnen und erneut tippen.', noPush: 'Dieser Browser unterstützt keine Benachrichtigungen.', blocked: 'Benachrichtigungen sind blockiert. Bitte in den Browsereinstellungen erlauben.',
    ask: 'Fragen Sie uns', askText: 'Zum Beispiel: Wie zünde ich den Kamin an? Wo ist der nächste Laden? Fragen Sie in Ihrer Sprache.', askPh: 'Ihre Frage', askBtn: 'Fragen', askNote: 'Die Antworten beruhen auf unseren eigenen Anleitungen. Im Notfall 112 anrufen.', askOff: 'Der Assistent ist gerade nicht verfügbar. Bitte rufen Sie unser Personal an.',
    leave: 'Abreise', leaveToday: 'Abreise heute um {t}', leaveTomorrow: 'Abreise morgen um {t}', leaveList: ['Getrennten Müll zum Müllhäuschen bringen', 'Geschirr in die Spülmaschine stellen', 'Kamin aus und Saunaofen ausgeschaltet', 'Fenster schließen'], leaveLock: 'Die Tür verriegelt sich beim Schließen selbst. Ihr Türcode gilt bis {t}.', leaveLate: 'Mehr Zeit nötig? Späte Abreise buchen.',
    thanks: 'Danke für Ihren Besuch!', thanksText: 'Wir hoffen, es hat Ihnen gefallen. Wie waren wir? Es dauert weniger als eine Minute.', feedback: 'Feedback geben', again: 'Bis zum nächsten Mal!',
    guide: 'Hüttenanleitung und Störungsmeldung', emergency: 'Notfall', call: '112 anrufen', duty: 'Bereitschaft', notifyOn: 'Benachrichtigungen',
    push: { aurora: ['🌌 Jetzt Nordlicht!', 'Der Himmel ist klar und Nordlicht ist wahrscheinlich. Gehen Sie an einen dunklen Ort und blicken Sie nach Norden.'], leave: ['Abreise morgen um {t}', 'Danke für Ihren Aufenthalt. Die Tür verriegelt sich beim Gehen selbst.'], thanks: ['Danke für Ihren Besuch!', 'Wie waren wir? Es dauert weniger als eine Minute.'], ok: ['Buchung bestätigt ✓', '{s}'], no: ['Buchung nicht möglich', '{s}: bitte an der Rezeption nach einer Alternative fragen.'], ready: ['♨️ {s} ist bereit', 'Viel Spaß!'] }
  }
}
const fill = (s, o) => String(s).replace(/\{(\w)\}/g, (_, k) => o[k] ?? '')

export function setupStays({ getDoc, putDoc, colList, monitor, askAI = null, delDoc = null }) {
  const svcCfg = () => ({ ...GUESTSVC_DEFAULTS, ...(getDoc('settings', 'guestsvc') || {}) })
  const services = () => { const s = getDoc('settings', 'services'); return s && Array.isArray(s.list) ? s.list : SERVICE_DEFAULTS }
  const stays = () => colList('stays').filter(s => !s.cancelled)
  const byToken = t => /^[a-f0-9]{32}$/.test(String(t || '')) ? stays().find(s => s.token === t) || null : null
  const stayKey = s => `${s.from}-${s.to}-${s.name}`
  const phase = (s, now = Date.now()) => now < s.from ? 'before' : now < s.to ? 'during' : 'after'
  const save = (s, patch) => { const { _id, ...rest } = s; const next = { ...rest, ...patch }; putDoc('stays', s._id, next); return { _id: s._id, ...next } }
  const svcName = (sv, l) => sv[l] || sv.en || sv.fi
  const unitName = (u, l) => !u ? '' : l === 'fi' ? u : (UNITS[u] && UNITS[u][l]) || u
  const cabinOf = s => getDoc('cabins', s.cabin) || {}
  const pushGuest = (s, kind, o = {}) => {
    if (!monitor || !monitor.pushTo) return Promise.resolve(0)
    const t = T[s.lang] || T.en, [title, body] = t.push[kind]
    return monitor.pushTo('v:' + s._id, { title: fill(title, o), body: fill(body, o), tag: 'v-' + kind, url: '/v/' + s.token, quiet: true }).catch(() => 0)
  }
  const pushStaff = (title, body) => monitor && monitor.pushAll ? monitor.pushAll({ title, body, tag: 'vieraat', url: '/vieraat' }).catch(() => 0) : 0

  // The next booked guest of a cabin, for the door code before arrival (see locks.js)
  function upcoming(cabin, now = Date.now()) {
    const s = stays().filter(s => s.cabin === cabin && s.from - 2 * DAY <= now && now < s.to).sort((a, b) => a.from - b.from)[0]
    return s ? { name: s.name, from: s.from, to: s.to } : null
  }

  /* ---------- weather (FMI open data) and northern lights (NOAA Kp index) ---------- */
  let wx = { place: '', at: 0, hours: [] }
  async function forecast(place) {
    if (!place) return []
    if (wx.place === place && Date.now() - wx.at < HOUR) return wx.hours
    let hours = []
    try {
      const start = new Date().toISOString(), end = new Date(Date.now() + 7 * DAY).toISOString()
      const u = 'https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature&storedquery_id=fmi::forecast::edited::weather::scandinavia::point::simple&parameters=Temperature,TotalCloudCover&timestep=60'
        + '&place=' + encodeURIComponent(place) + '&starttime=' + start + '&endtime=' + end
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) })
      if (r.ok) {
        const x = await r.text(), m = new Map()
        for (const [, time, name, val] of x.matchAll(/<BsWfs:Time>([^<]+)<\/BsWfs:Time>\s*<BsWfs:ParameterName>([^<]+)<\/BsWfs:ParameterName>\s*<BsWfs:ParameterValue>([^<]+)<\/BsWfs:ParameterValue>/g)) {
          const t = Date.parse(time), n = Number(val); if (!isFinite(n)) continue
          const h = m.get(t) || { t }; if (name === 'Temperature') h.temp = n; else h.cloud = n; m.set(t, h)
        }
        hours = [...m.values()].sort((a, b) => a.t - b.t)
      }
    } catch (e) { /* offline: no forecast */ }
    wx = { place, at: Date.now(), hours }
    return hours
  }
  let kpCache = { at: 0, kp: null }
  async function kpNow() {
    if (Date.now() - kpCache.at < 10 * MIN) return kpCache.kp
    let kp = null
    try {
      const r = await fetch('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json', { signal: AbortSignal.timeout(8000) })
      if (r.ok) { const a = await r.json(); const last = a[a.length - 1]; kp = Number(last.estimated_kp ?? last.kp_index); if (!isFinite(kp)) kp = null }
    } catch (e) { /* offline */ }
    kpCache = { at: Date.now(), kp }
    return kp
  }
  // Dark enough for northern lights (Lapland): long nights in midwinter, none in summer
const DARK = { 1: [15, 8], 2: [18, 6], 3: [20, 5], 4: [22, 3], 8: [23, 3], 9: [21, 5], 10: [18, 6], 11: [16, 8], 12: [15, 8] }
  const auroraSeason = t => { const d = DARK[monthOf(t)], h = hourOf(t); return !!d && (h >= d[0] || h < d[1]) }
  async function auroraState(now = Date.now()) {
    const c = svcCfg(), place = (getDoc('settings', 'company') || {}).place || ''
    const [kp, hours] = await Promise.all([kpNow(), forecast(place)])
    const h = hours.find(x => Math.abs(x.t - now) <= 30 * MIN)
    const cloud = h && typeof h.cloud === 'number' ? Math.round(h.cloud) : null
    const dark = auroraSeason(now)
    const level = !dark || kp == null ? 'low' : kp >= c.kpMin && (cloud == null || cloud <= c.cloudMax) ? 'good' : kp >= c.kpMin - 1 && (cloud == null || cloud <= 85) ? 'maybe' : 'low'
    return { kp, cloud, dark, level }
  }

  /* ---------- the guest's own page ---------- */
  function doorCode(s, now = Date.now()) {
    if (now < s.from - 2 * DAY || now > s.to + HOUR) return { later: now < s.from - 2 * DAY }
    const cab = cabinOf(s), mine = cab.guest && first(cab.guest.name) === first(s.name) && cab.guest.to === s.to
    for (const x of colList('sensors').filter(x => x.cabin === s.cabin && x.kind === 'lock' && x.guestCode && x.guestCode.code && !x.guestCode.removed)) {
      if (x.guestCode.key === stayKey(s) || (mine && x.guestCode.key === stayKey(cab.guest))) return { code: x.guestCode.code, from: x.guestCode.from, to: x.guestCode.to }
    }
    return s.door ? { code: s.door, from: s.from, to: s.to + HOUR } : {}
  }
  function sensorTemp(cabin, kind) {
    const x = colList('sensors').find(x => x.cabin === cabin && x.kind === kind && typeof x.temp === 'number' && Date.now() - (x.lastAt || 0) < 30 * MIN)
    return x ? x.temp : null
  }
  function feedbackLink(s) {
    if (s.fb) return s.fb
    const token = randomBytes(9).toString('hex'), cab = cabinOf(s)
    putDoc('fblink', token, { what: 'mökki ' + (cab.name || s.cabin), key: 'stay-' + s._id, at: Date.now() })
    save(s, { fb: token })
    return token
  }

  async function page(s, { lang, ok = '', vapid = '' } = {}) {
    const l = T[lang] ? lang : T[s.lang] ? s.lang : 'en', t = T[l], now = Date.now(), ph = phase(s, now)
    const co = getDoc('settings', 'company') || {}, st = getDoc('settings', 'stay') || {}, cab = cabinOf(s), c = svcCfg()
    const addr = cab.address || st.address || '', net = cab.network || st.wifiName || '', pass = cab.wifi || st.wifiPass || ''
    const checkout = st.checkout || '11.00', base = '/v/' + s.token, q = l !== s.lang ? '?l=' + l : ''
    const okMsg = m => ok === m ? 'role="status" class="ok"' : 'hidden'
    const card = (id, title, body, cls = '') => `<section class="card g ${cls}" id="${id}"><h2>${title}</h2>${body}</section>`
    const form = (op, body, anchor) => `<form method="post" action="${base}${q}#${anchor}"><input type="hidden" name="op" value="${op}">${body}</form>`
    const out = []

    // Header
    out.push(`<div class="ghead"><p class="muted">${esc(co.name || '')}${co.place ? ' · ' + esc(co.place) : ''}</p>
<h1>${esc(t.hi)} ${esc(first(s.name))}!</h1>
<p class="gsub">${esc(cab.name || s.cabin)} · ${esc(day(s.from, l))} ${esc(hm(s.from, l))} – ${esc(day(s.to, l))} ${esc(hm(s.to, l))}</p>
<nav class="glang" aria-label="Language">${Object.entries(LANGS).map(([k, n]) => `<a href="${base}?l=${k}" ${k === l ? 'aria-current="true"' : ''}>${n}</a>`).join('')}</nav></div>`)

    if (ph === 'after') {
      const fb = feedbackLink(s)
      out.push(card('kiitos', esc(t.thanks), `<p>${esc(t.thanksText)}</p><p><a class="btn" href="/palaute/${fb}">${esc(t.feedback)}</a></p><p class="muted">${esc(t.again)}</p>`))
      return shell(t.thanks, out.join(''), s, l)
    }

    // Leaving today or tomorrow
    const leaveDay = ymd(s.to), today = ymd(now), tomorrow = ymd(now + DAY)
    if (ph === 'during' && (leaveDay === today || leaveDay === tomorrow)) {
      const dc = doorCode(s, now), late = services().find(x => /myöhäinen|late/i.test(x.fi + ' ' + (x.en || '')))
      out.push(card('lahto', esc(fill(leaveDay === today ? t.leaveToday : t.leaveTomorrow, { t: hm(s.to, l) })), `<ul class="gcheck">${t.leaveList.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
<p>${esc(fill(t.leaveLock, { t: hm(dc.to || s.to + HOUR, l) }))}</p>${late ? `<p><a href="#palvelut">${esc(t.leaveLate)}</a></p>` : ''}`, 'gleave'))
    }

    // Arrival: door code, address, Wi-Fi
    const dc = doorCode(s, now)
    const doorHtml = dc.code ? `<div class="gcode" aria-label="${esc(t.door)}">${esc(dc.code)}</div><p class="muted">${esc(fill(t.doorValid, { a: day(dc.from, l) + ' ' + hm(dc.from, l), b: day(dc.to, l) + ' ' + hm(dc.to, l) }))}</p>`
      : dc.later ? `<p class="muted">${esc(t.doorLater)}</p>` : `<p class="muted">${esc(t.doorDesk)}</p>`
    const route = addr ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}` : ''
    const arrivalBody = `<h3>${esc(t.door)}</h3>${doorHtml}
${addr ? `<h3>${esc(t.address)}</h3><p>${esc(addr)}</p><p><a class="btn sec" href="${esc(route)}" target="_blank" rel="noopener">${esc(t.route)}</a></p>` : ''}
${net || pass ? `<h3>${esc(t.wifi)}</h3><p>${esc(t.net)}: <b>${esc(net)}</b>${pass ? `<br>${esc(t.pass)}: <b class="sel">${esc(pass)}</b>` : ''}</p>` : ''}`
    if (ph === 'before') out.push(card('saapuminen', esc(t.arrival) + ' · ' + esc(day(s.from, l)) + ' ' + esc(t.from) + ' ' + esc(hm(s.from, l)), arrivalBody))

    // Weather and packing (before arrival)
    if (ph === 'before') {
      const hours = await forecast(co.place || '')
      const days = new Map()
      for (const h of hours) { if (h.t < s.from - 12 * HOUR || h.t > s.to || typeof h.temp !== 'number') continue; const d = ymd(h.t); const x = days.get(d) || { t: h.t, min: h.temp, max: h.temp }; x.min = Math.min(x.min, h.temp); x.max = Math.max(x.max, h.temp); days.set(d, x) }
      const list = [...days.values()].slice(0, 6), low = list.length ? Math.min(...list.map(d => d.min)) : null
      const tip = low == null ? '' : low <= -15 ? t.pack.cold : low <= 0 ? t.pack.cool : t.pack.mild
      out.push(card('saa', esc(t.weather), (list.length ? `<div class="gwx">${list.map(d => `<div><small>${esc(day(d.t, l))}</small><b>${Math.round(d.min)}…${Math.round(d.max)} °C</b></div>`).join('')}</div><p class="muted">${esc(t.wxSrc)}</p>` : `<p class="muted">${esc(t.wxNone)}</p>`)
        + `${tip ? `<p>${esc(tip)}</p>` : ''}<p>${esc(t.packAlways)}</p>`))
      // Warm cabin and sauna on arrival
      const w = s.warm
      out.push(card('lammin', esc(t.warm), w ? `<p class="ok" role="status">${esc(fill(t.warmDone, { s: w.sauna ? fill(t.warmSaunaAt, { t: w.eta }) : '' }))}</p>`
        : `<p>${esc(t.warmText)}</p>${form('warm', `<label class="chk"><input type="checkbox" name="heat" value="1" checked><span><b>${esc(t.warmHeat)}</b></span></label>
<label class="chk"><input type="checkbox" name="sauna" value="1" checked><span><b>${esc(t.warmSauna)}</b></span></label>
<label>${esc(t.eta)}<input type="time" name="eta" required value="${esc(hm(s.from, 'en'))}"></label><button>${esc(t.warmSend)}</button>`, 'lammin')}`))
    }

    // During the stay: door code and Wi-Fi in a compact card, sauna and hot tub
    if (ph === 'during') {
      out.push(card('mokki', esc(cab.name || s.cabin), arrivalBody + `<p><a class="btn sec" href="/#mokki-${esc(s.cabin)}">${esc(t.guide)}</a></p>`))
      const reqs = (s.heat || []).filter(r => r.at > now - 3 * HOUR && r.status !== 'cancel')
      const kinds = ['sauna', 'tub'].filter(k => k === 'sauna' || cab.hottub || colList('sensors').some(x => x.cabin === s.cabin && x.kind === 'hottub') || (c.relay[s.cabin] || {}).tub)
      out.push(card('sauna', esc(t.heatTitle), `${reqs.map(r => {
        const temp = sensorTemp(s.cabin, r.what === 'tub' ? 'hottub' : 'sauna'), ready = temp != null && temp >= READY[r.what]
        const state = ready ? t.ready : now >= r.at - LEAD[r.what] * MIN || r.status === 'started' ? t.heating : t.waiting
        return `<div class="greq"><div><b>${esc(t[r.what])} · ${esc(t.readyAt)} ${esc(hm(r.at, l))}</b><small>${esc(state)}${temp != null ? ' · ' + esc(fill(t.nowTemp, { v: Math.round(temp) })) : ''}${!ready && now < r.at - LEAD[r.what] * MIN ? ' · ' + esc(fill(t.heatStart, { t: hm(r.at - LEAD[r.what] * MIN, l) })) : ''}</small></div>
${r.status === 'new' && now < r.at - LEAD[r.what] * MIN ? form('heatcancel', `<input type="hidden" name="id" value="${esc(r.id)}"><button class="sec small">${esc(t.cancel)}</button>`, 'sauna') : ''}</div>`
      }).join('')}
<p>${esc(t.heatText)}</p>${form('heat', `<div class="row">${kinds.length > 1 ? `<label>${esc(t.heatTitle)}<select name="what">${kinds.map(k => `<option value="${k}">${esc(t[k])}</option>`).join('')}</select></label>` : `<input type="hidden" name="what" value="sauna">`}
<label>${esc(t.readyAt)}<input type="time" name="at" required value="${esc(hm(Math.ceil((now + 90 * MIN) / HOUR) * HOUR, 'en'))}"></label></div><button>${esc(t.heatSend)}</button>
${(c.relay[s.cabin] || {}).sauna ? '' : `<p class="muted">${esc(t.heatStaff)}</p>`}`, 'sauna')}
<p ${okMsg('heat')}>${esc((s.heat || []).length ? fill((s.heat.at(-1).what === 'tub' ? t.heatSentTub : t.heatSentSauna), { t: hm(s.heat.at(-1).at, l) }) : '')}</p>`))
    }

    // Extra services
    const orders = colList('orders').filter(o => o.stay === s._id).sort((a, b) => b.at - a.at)
    const minDt = new Date(Math.max(now, s.from)).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16).replace(' ', 'T'), maxDt = new Date(s.to).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16).replace(' ', 'T')
    out.push(card('palvelut', esc(t.services), `<p class="muted">${esc(t.servicesText)}</p>
<p ${okMsg('order')}>${esc(t.orderSent)}</p>
${orders.length ? `<h3>${esc(t.ordered)}</h3>${orders.map(o => `<div class="greq"><div><b>${esc(o.icon || '')} ${esc(o.names[l] || o.names.fi)} × ${o.qty}</b><small>${o.when ? esc(day(o.when, l) + ' ' + hm(o.when, l)) + ' · ' : ''}${esc(t.st[o.status] || '')}</small></div></div>`).join('')}` : ''}
<div class="gsvc">${services().map(sv => `<details><summary><span class="ic">${esc(sv.icon || '✦')}</span><span><b>${esc(svcName(sv, l))}</b><small>${sv.price ? esc(euro(sv.price)) + (sv.unit ? ' ' + t.per + ' ' + esc(unitName(sv.unit, l)) : '') : esc(t.free)}</small></span></summary>
${form('order', `<input type="hidden" name="sid" value="${esc(sv.id)}"><div class="row">${sv.unit ? `<label>${esc(t.qty)}<input type="number" name="qty" min="1" max="20" value="${s.guests || 2}"></label>` : '<input type="hidden" name="qty" value="1">'}
${sv.time ? `<label>${esc(t.when)}<input type="datetime-local" name="when" min="${minDt}" max="${maxDt}" required></label>` : ''}</div>
<label>${esc(t.note)}<input name="note" maxlength="200"></label><button>${esc(t.order)}</button>`, 'palvelut')}</details>`).join('')}</div>`))

    // Northern lights
    const a = await auroraState(now)
    const on = !!s.aurora && monitor && monitor.hasSub && monitor.hasSub('v:' + s._id)
    out.push(card('revontulet', esc(t.aurora), `<p class="gaur ${a.level}"><b>${esc(t.auroraNow)}:</b> ${esc(!a.dark ? t.auroraDay : a.level === 'good' ? t.auroraGood : a.level === 'maybe' ? t.auroraMaybe : t.auroraLow)}${a.kp != null && a.dark ? ` <small>Kp ${String(Math.round(a.kp * 10) / 10).replace('.', l === 'en' ? '.' : ',')}${a.cloud != null ? ` · ${esc(t.cloud)} ${a.cloud} %` : ''}</small>` : ''}</p>
<p>${esc(t.auroraText)}</p>
<div id="gpush" data-key="${esc(vapid)}" data-url="${base}/push" data-on="${on ? 1 : 0}" data-t='${esc(JSON.stringify({ on: t.auroraOn, isOn: t.auroraIsOn, off: t.auroraOff, ios: t.ios, no: t.noPush, blocked: t.blocked }))}'>
<button type="button" data-on ${on ? 'class="sec"' : ''}>${esc(on ? t.auroraIsOn : t.auroraOn)}</button>${on ? `<button type="button" class="sec small" data-off>${esc(t.auroraOff)}</button>` : ''}<p class="muted" data-msg></p></div>`))

    // Assistant
    const qa = (s.qa || []).slice(-3)
    out.push(card('kysy', esc(t.ask), `<p class="muted">${esc(t.askText)}</p>
${qa.map(x => `<div class="gqa"><p class="q">${esc(x.q)}</p><p class="a">${esc(x.a)}</p></div>`).join('')}
${askAI ? form('ask', `<label class="sr" for="gq">${esc(t.askPh)}</label><textarea id="gq" name="q" rows="2" maxlength="400" required placeholder="${esc(t.askPh)}"></textarea><button>${esc(t.askBtn)}</button>`, 'kysy') + `<p class="muted"><small>${esc(t.askNote)}</small></p>` : `<p>${esc(t.askOff)}</p>`}`))

    if (ph === 'before') out.push(`<p class="muted" style="text-align:center"><a href="/#mokki-${esc(s.cabin)}">${esc(t.guide)}</a></p>`)
    out.push(`<section class="card g sosc"><h2>${esc(t.emergency)}</h2><p><a class="btn danger" href="tel:112">${esc(t.call)}</a></p>${addr ? `<p>${esc(t.address)}: <b>${esc(addr)}</b></p>` : ''}${st.phone ? `<p>${esc(t.duty)}: <a href="tel:${esc(String(st.phone).replace(/[^0-9+]/g, ''))}"><b>${esc(st.phone)}</b></a></p>` : ''}</section>`)
    return shell(t.yourStay, out.join(''), s, l)
  }
  function shell(title, body, s, l) {
    const co = getDoc('settings', 'company') || {}
    return `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(co.name || 'PolarQ')}</title><link rel="manifest" href="/v/${s.token}/manifest.webmanifest"><meta name="theme-color" content="#090d17"><meta name="robots" content="noindex">
<link rel="icon" href="/icons/polarq-app-icon-32.png"><link rel="apple-touch-icon" href="/icons/polarq-app-icon-180.png"><link rel="stylesheet" href="/pages.css"></head>
<body class="guestpage"><main>${body}<p class="muted" style="text-align:center;margin-top:22px"><small>PolarQ</small></p></main><script src="/vieras.js"></script></body></html>`
  }
  function manifest(s) {
    const co = getDoc('settings', 'company') || {}, cab = cabinOf(s)
    return JSON.stringify({ name: (cab.name || s.cabin) + (co.name ? ' · ' + co.name : ''), short_name: cab.name || s.cabin, start_url: '/v/' + s.token, scope: '/v/' + s.token, display: 'standalone', background_color: '#090b13', theme_color: '#090d17',
      icons: [{ src: '/icons/polarq-app-icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/polarq-app-icon-512.png', sizes: '512x512', type: 'image/png' }] })
  }

  /* ---------- what the guest does on the page ---------- */
  // Time "19:30" on the day of `near` (or the next day, if that has passed)
  function timeOn(hhmm, near, now = Date.now()) {
    const m = String(hhmm || '').match(/^(\d{1,2})[:.](\d{2})$/); if (!m) return NaN
    const d = ymd(near), t = localTime(`${d}T${m[1].padStart(2, '0')}:${m[2]}`)
    return t < now - 10 * MIN ? localTime(`${ymd(near + DAY)}T${m[1].padStart(2, '0')}:${m[2]}`) : t
  }
  async function post(s, f) {
    const op = String(f.get('op') || ''), now = Date.now(), cab = cabinOf(s), cname = cab.name || s.cabin
    if (op === 'warm' && phase(s, now) === 'before') {
      const eta = String(f.get('eta') || '').slice(0, 5), heat = f.get('heat') === '1', sauna = f.get('sauna') === '1'
      const at = localTime(`${ymd(s.from)}T${eta.replace('.', ':')}`)
      if (!isFinite(at) || (!heat && !sauna)) return 'warm'
      const heatReq = sauna ? [...(s.heat || []), { id: randomBytes(4).toString('hex'), what: 'sauna', at, status: 'new', by: 'arrival' }] : s.heat
      save(s, { warm: { heat, sauna, eta: hm(at), at: now }, heat: heatReq })
      pushStaff(`🔥 Lämmin vastaanotto: ${cname}`, `${s.name} saapuu ${day(at)} noin klo ${hm(at)}.${heat ? ' Mökki lämpimäksi.' : ''}${sauna ? ' Sauna valmiiksi.' : ''}`)
      return 'warm'
    }
    if (op === 'heat' && phase(s, now) === 'during') {
      const what = f.get('what') === 'tub' ? 'tub' : 'sauna', at = timeOn(f.get('at'), now, now)
      if (!isFinite(at) || at > s.to) return 'sauna'
      const id = randomBytes(4).toString('hex')
      save(s, { heat: [...(s.heat || []).filter(r => r.at > now - DAY), { id, what, at, status: 'new' }] })
      pushStaff(`${what === 'tub' ? '🛁 Poreamme' : '♨️ Sauna'} klo ${hm(at)}: ${cname}`, `${s.name} haluaa ${what === 'tub' ? 'poreammeen' : 'saunan'} valmiiksi ${day(at)} klo ${hm(at)}. Lämmitys alkaa klo ${hm(at - LEAD[what] * MIN)}.`)
      tick().catch(() => {})
      return 'heat'
    }
    if (op === 'heatcancel') { const id = String(f.get('id') || ''); save(s, { heat: (s.heat || []).map(r => r.id === id && r.status === 'new' ? { ...r, status: 'cancel' } : r) }); return 'sauna' }
    if (op === 'order' && phase(s, now) !== 'after') {
      const sv = services().find(x => x.id === f.get('sid')); if (!sv) return 'palvelut'
      const qty = Math.max(1, Math.min(20, Math.round(Number(f.get('qty')) || 1)))
      const when = sv.time ? localTime(String(f.get('when') || '')) : null
      if (sv.time && !isFinite(when)) return 'palvelut'
      const o = { stay: s._id, cabin: s.cabin, guest: s.name, sid: sv.id, icon: sv.icon || '', names: { fi: sv.fi, en: sv.en || sv.fi, de: sv.de || sv.en || sv.fi }, price: sv.price || 0, unit: sv.unit || '', qty, when, note: String(f.get('note') || '').trim().slice(0, 200), status: 'new', at: now }
      putDoc('orders', 'o' + randomBytes(5).toString('hex'), o)
      pushStaff(`🛎️ Varaus: ${sv.fi} × ${qty}`, `${s.name} · ${cname}${when ? ` · ${day(when)} klo ${hm(when)}` : ''}${o.note ? ' · ' + o.note : ''}`)
      return 'order'
    }
    if (op === 'ask') {
      const qn = String(f.get('q') || '').trim().slice(0, 400); if (!qn || !askAI) return 'kysy'
      let a
      try { a = (await askAI(assistantPrompt(s, qn))).trim().slice(0, 1500) } catch (e) { a = (T[s.lang] || T.en).askOff }
      save(s, { qa: [...(s.qa || []), { q: qn, a, at: now }].slice(-10) })
      return 'kysy'
    }
    return ''
  }
  function assistantPrompt(s, question) {
    const co = getDoc('settings', 'company') || {}, st = getDoc('settings', 'stay') || {}, cab = cabinOf(s)
    const guide = st.guide || {}, g = { ...(guide.en || {}), ...(guide.fi || {}), ...(guide[s.lang] || {}) }
    const facts = {
      company: co.name, place: co.place, cabin: cab.name || s.cabin, cabinType: cab.type, address: cab.address || st.address,
      arrival: `${day(s.from, 'en')} ${hm(s.from, 'en')}`, checkout: `${day(s.to, 'en')} ${hm(s.to, 'en')}`, wifiNetwork: cab.network || st.wifiName, wifiPassword: cab.wifi || st.wifiPass,
      onCallPhone: st.phone, cabinInstructions: { ...g, ...(cab.arrival ? { arrival: cab.arrival } : {}), ...(cab.heat ? { heating: cab.heat } : {}) },
      extraServices: services().map(x => `${x.fi}${x.en ? ' / ' + x.en : ''}: ${x.price ? x.price + ' €' + (x.unit ? ' per ' + (UNITS[x.unit]?.en || x.unit) : '') : 'free'} (book on this page under Extra services)`),
      restaurant: getDoc('settings', 'restaurant') || undefined
    }
    return `You are the friendly guest assistant of a holiday cabin in Finnish Lapland. Answer the guest's question briefly (at most 5 short sentences), in the same language the question is written in. Use only the facts below and general safe advice about Lapland (cold, sauna, fireplace, northern lights). If the facts do not answer the question, say so and suggest calling the on-call staff${st.phone ? ' (' + st.phone + ')' : ''}. For any emergency tell them to call 112 first. Do not invent prices, opening hours, shops or distances that are not in the facts; for directions to shops or services you may suggest searching in a map app. Plain text, no markdown.

FACTS (JSON):
${JSON.stringify(facts).slice(0, 12000)}

GUEST QUESTION:
${question}`
  }

  /* ---------- background: check-in, heaters, reminders, northern lights ---------- */
  let lastAurora = 0
  async function tick(now = Date.now()) {
    const c = svcCfg()
    for (const s0 of stays()) {
      let s = s0
      // Self check-in: the cabin shows the guest when the stay starts
      if (!s.checkedIn && s.from <= now && now < s.to) {
        const cab = getDoc('cabins', s.cabin)
        if (cab && !(cab.guest && cab.guest.to > now)) putDoc('cabins', s.cabin, { ...cab, state: 'occupied', guest: { name: s.name, from: s.from, to: s.to } })
        s = save(s, { checkedIn: now })
      }
      // Heaters: switch on through the cabin's relay address, or leave it to staff
      const relay = c.relay[s.cabin] || {}
      let changed = false
      const heat = (s.heat || []).map(r => {
        if (r.status === 'new' && now >= r.at - LEAD[r.what] * MIN && now < r.at + HOUR) {
          const url = relay[r.what]
          if (url) { fetch(url, { signal: AbortSignal.timeout(10000) }).catch(e => console.error('relay', e.message)); changed = true; return { ...r, status: 'started', startedAt: now } }
        }
        if ((r.status === 'new' || r.status === 'started') && !r.readyPushed) {
          const temp = sensorTemp(s.cabin, r.what === 'tub' ? 'hottub' : 'sauna')
          if (temp != null && temp >= READY[r.what] && now >= r.at - LEAD[r.what] * MIN) { changed = true; pushGuest(s, 'ready', { s: (T[s.lang] || T.en)[r.what] }); return { ...r, readyPushed: now } }
        }
        return r
      })
      if (changed) s = save(s, { heat })
      // Reminder the evening before check-out, thanks after it
      const remindAt = localTime(`${ymd(s.to - DAY)}T19:00`)
      if (!s.leavePushed && now >= remindAt && now < s.to && s.to - s.from > 20 * HOUR) { s = save(s, { leavePushed: now }); pushGuest(s, 'leave', { t: hm(s.to, s.lang) }) }
      if (!s.thanksPushed && now >= s.to + HOUR && now < s.to + 3 * DAY) { feedbackLink(s); s = save({ _id: s._id, ...getDoc('stays', s._id) }, { thanksPushed: now }); pushGuest(s, 'thanks') }
    }
    // Northern lights: check every 10 minutes in the dark season
    if (now - lastAurora >= 10 * MIN && auroraSeason(now)) {
      lastAurora = now
      const watching = stays().filter(s => s.aurora && s.from - 12 * HOUR <= now && now < s.to)
      if (watching.length) {
        const a = await auroraState(now), night = ymd(now - 12 * HOUR)
        if (a.level === 'good') for (const s of watching) if (s.auroraNight !== night) { save(s, { auroraNight: night }); pushGuest(s, 'aurora') }
      }
    }
  }

  /* ---------- staff page /vieraat ---------- */
  function newStay(f, user) {
    const name = String(f.get('name') || '').trim().slice(0, 60), cabin = String(f.get('cabin') || '')
    const c = svcCfg(), st = getDoc('settings', 'stay') || {}
    const ci = String(c.checkin || '16.00').replace('.', ':').padStart(5, '0'), co = String(st.checkout || '11.00').replace('.', ':').padStart(5, '0')
    const from = localTime(`${f.get('from')}T${ci}`), to = localTime(`${f.get('to')}T${co}`)
    if (!name) return { err: 'Anna vieraan nimi.' }
    if (!getDoc('cabins', cabin)) return { err: 'Valitse mökki.' }
    if (!isFinite(from) || !isFinite(to) || to <= from) return { err: 'Tarkista tulo- ja lähtöpäivä.' }
    const clash = stays().find(s => s.cabin === cabin && s.from < to && from < s.to)
    if (clash) return { err: `Mökissä on jo varaus näille päiville: ${clash.name} ${day(clash.from)}–${day(clash.to)}.` }
    const g = (getDoc('cabins', cabin) || {}).guest
    if (g && g.to > from && (g.from || 0) < to) return { err: `Mökissä on vieras ${g.name} ${day(g.to)} asti. Valitse toinen mökki tai myöhempi tulopäivä.` }
    const lang = T[f.get('lang')] ? String(f.get('lang')) : 'en'
    const s = { name, cabin, from, to, lang, guests: Math.max(1, Math.min(20, Math.round(Number(f.get('guests')) || 2))), phone: String(f.get('phone') || '').trim().slice(0, 30), email: String(f.get('email') || '').trim().slice(0, 120), door: String(f.get('door') || '').replace(/[^0-9A-Za-z#*]/g, '').slice(0, 12), token: randomBytes(16).toString('hex'), at: Date.now(), by: user.name }
    const id = 's' + randomBytes(5).toString('hex')
    putDoc('stays', id, s)
    return { id, msg: `Varaus tehty: ${name}, ${(getDoc('cabins', cabin) || {}).name || cabin}. Lähetä linkki vieraalle alta.` }
  }
  function sendBox(origin, s) {
    const link = origin + '/v/' + s.token, cab = cabinOf(s), co = getDoc('settings', 'company') || {}
    const text = {
      fi: `Hei ${first(s.name)}! Majoituksesi: mökki ${cab.name || s.cabin}, ${day(s.from)}–${day(s.to)}${co.name ? ' (' + co.name + ')' : ''}. Tältä omalta sivultasi löydät ovikoodin, ajo-ohjeen, sääennusteen ja lisäpalvelut: ${link}\nVinkki: lisää sivu puhelimen kotivalikkoon.`,
      en: `Hi ${first(s.name)}! Your stay: cabin ${cab.name || s.cabin}, ${day(s.from, 'en')}–${day(s.to, 'en')}${co.name ? ' (' + co.name + ')' : ''}. Your own page has the door code, directions, weather forecast and extra services: ${link}\nTip: add the page to your phone's home screen.`,
      de: `Hallo ${first(s.name)}! Ihr Aufenthalt: Hütte ${cab.name || s.cabin}, ${day(s.from, 'de')}–${day(s.to, 'de')}${co.name ? ' (' + co.name + ')' : ''}. Auf Ihrer eigenen Seite finden Sie Türcode, Anfahrt, Wetter und Zusatzleistungen: ${link}\nTipp: Seite zum Home-Bildschirm hinzufügen.`
    }[s.lang] || ''
    const phone = String(s.phone || '').replace(/[^0-9]/g, '').replace(/^0/, '358')
    const wa = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text)
    const mail = 'mailto:' + encodeURIComponent(s.email || '') + '?subject=' + encodeURIComponent(co.name || 'Your stay') + '&body=' + encodeURIComponent(text)
    return `<div class="card invite" id="laheta"><h2>Lähetä linkki: ${esc(s.name)}</h2><p class="muted">Viesti on vieraan kielellä (${LANGS[s.lang]}). Sama sivu aukeaa myös mökin tagista, kun vieras on avannut linkin puhelimellaan.</p>
<div class="sendrow"><a class="btn wa" href="${esc(wa)}" target="_blank" rel="noopener">Lähetä WhatsAppilla</a><a class="btn sec" href="${esc(mail)}">Lähetä sähköpostilla</a><a class="btn sec" href="/v/${s.token}" target="_blank">Avaa vieraan sivu</a></div>
<div class="cp"><div class="cph"><b>Viesti</b><button type="button" class="sec small" data-copy>Kopioi</button></div><textarea readonly rows="4">${esc(text)}</textarea></div></div>`
  }
  function staffPage({ shell, origin, user, msg = '', err = '', show = '' }) {
    const now = Date.now(), cabins = colList('cabins').sort((a, b) => a._id.localeCompare(b._id)), C = Object.fromEntries(cabins.map(c => [c._id, c]))
    const cn = id => C[id] ? `${C[id].name || id}` : id
    const all = stays().filter(s => s.to > now - 2 * DAY).sort((a, b) => a.from - b.from)
    const orders = colList('orders').filter(o => o.status === 'new').sort((a, b) => (a.when || a.at) - (b.when || b.at))
    const heats = all.flatMap(s => (s.heat || []).filter(r => r.status === 'new' && r.by !== 'arrival' && r.at > now - HOUR).map(r => ({ s, r }))).sort((a, b) => a.r.at - b.r.at)
    const warms = all.filter(s => s.warm && !s.warm.done && s.from > now - DAY)
    const c = svcCfg(), svc = services(), sel = all.find(s => s._id === show)
    const todayStr = ymd(now), tomorrowStr = ymd(now + DAY)
    const relayUrl = (id, k) => esc((c.relay[id] || {})[k] || '')
    const pend = orders.length + heats.length + warms.length
    return shell('Vieraat', `<p><a href="/#vastuu">← Takaisin</a></p><h1>Vieraat ja varaukset</h1>
<p class="muted">Jokainen vieras saa oman sivun: ovikoodi, ajo-ohje, sää, lämmin mökki saapuessa, saunan ajastus, lisäpalvelut, revontulihälytys ja avustaja omalla kielellä.</p>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
${sel ? sendBox(origin, sel) : ''}
<h2 style="margin-top:22px">Hoidettavat ${pend ? `<span class="cnt">${pend}</span>` : ''}</h2>
${pend ? '' : '<p class="muted">Ei avoimia toiveita tai varauksia.</p>'}
${orders.map(o => `<div class="card"><div class="cph"><b>${esc(o.icon)} ${esc(o.names.fi)} × ${o.qty}</b><small>${esc(cn(o.cabin))}</small></div><p>${esc(o.guest)}${o.when ? ` · <b>${esc(day(o.when))} klo ${esc(hm(o.when))}</b>` : ''}${o.price ? ` · ${esc(euro(o.price * o.qty))}` : ''}${o.note ? `<br>"${esc(o.note)}"` : ''}</p>
<div class="sendrow"><form method="post" action="/vieraat"><input type="hidden" name="op" value="orderok"><input type="hidden" name="id" value="${esc(o._id)}"><button class="small">Vahvista</button></form><form method="post" action="/vieraat"><input type="hidden" name="op" value="orderno"><input type="hidden" name="id" value="${esc(o._id)}"><button class="sec small">Ei onnistu</button></form></div></div>`).join('')}
${warms.map(s => `<div class="card"><div class="cph"><b>🔥 Lämmin vastaanotto</b><small>${esc(cn(s.cabin))}</small></div><p>${esc(s.name)} saapuu ${esc(day(s.from))} noin klo ${esc(s.warm.eta)}. ${s.warm.heat ? 'Mökki lämpimäksi. ' : ''}${s.warm.sauna ? 'Sauna valmiiksi.' : ''}</p>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="warmdone"><input type="hidden" name="id" value="${esc(s._id)}"><button class="small">Hoidettu</button></form></div>`).join('')}
${heats.map(({ s, r }) => `<div class="card"><div class="cph"><b>${r.what === 'tub' ? '🛁 Poreamme' : '♨️ Sauna'} valmiiksi klo ${esc(hm(r.at))}</b><small>${esc(cn(s.cabin))}</small></div><p>${esc(s.name)} · ${esc(day(r.at))} · käynnistä klo ${esc(hm(r.at - LEAD[r.what] * MIN))}${(c.relay[s.cabin] || {})[r.what] ? ' (käynnistyy itsestään)' : ''}</p>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="heatdone"><input type="hidden" name="id" value="${esc(s._id)}"><input type="hidden" name="rid" value="${esc(r.id)}"><button class="small">Käynnistetty</button></form></div>`).join('')}

<details class="card" ${all.length ? '' : 'open'}><summary><b>+ Uusi varaus</b></summary>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="add">
<div class="row"><label>Vieraan nimi<input name="name" required maxlength="60" placeholder="Esim. Laura Smith"></label>
<label>Mökki<select name="cabin" required>${cabins.map(c => `<option value="${esc(c._id)}">${esc(c.name || c._id)} (${esc(c._id)})</option>`).join('')}</select></label></div>
<div class="row"><label>Tulopäivä<input type="date" name="from" required value="${tomorrowStr}"><small>Sisään klo ${esc(c.checkin)}</small></label>
<label>Lähtöpäivä<input type="date" name="to" required></label>
<label>Henkilöitä<input type="number" name="guests" min="1" max="20" value="2"></label></div>
<div class="row"><label>Kieli<select name="lang">${Object.entries(LANGS).map(([k, n]) => `<option value="${k}" ${k === 'en' ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
<label>Puhelin (WhatsApp)<input name="phone" type="tel" maxlength="30" placeholder="+44 7700 900123"></label>
<label>Sähköposti<input name="email" type="email" maxlength="120"></label></div>
<label>Ovikoodi (valinnainen)<input name="door" maxlength="12" inputmode="numeric"><small>Vain jos mökissä ei ole Yale-lukkoa. Yale-lukko tekee koodin itse kaksi päivää ennen saapumista.</small></label>
<button>Tee varaus ja lähetä linkki</button></form></details>

<h2 style="margin-top:22px">Varaukset</h2>
${all.length ? all.map(s => { const ph = phase(s, now), dc = doorCode(s, now)
  return `<details class="card user"><summary><span><b>${esc(s.name)}</b> <small>${esc(cn(s.cabin))} · ${esc(day(s.from))}–${esc(day(s.to))}</small></span><span class="tags"><i>${ph === 'before' ? 'Tulossa' : ph === 'during' ? 'Paikalla' : 'Lähtenyt'}</i>${s.aurora ? '<i>🌌</i>' : ''}${dc.code ? '<i>🔑</i>' : ''}</span></summary>
<p class="muted">${esc(LANGS[s.lang])} · ${s.guests || 2} hlö${s.phone ? ' · ' + esc(s.phone) : ''}${s.email ? ' · ' + esc(s.email) : ''}${dc.code ? ` · ovikoodi ${esc(dc.code)}` : ''}</p>
${(s.qa || []).length ? `<p class="muted"><small>Viimeisin kysymys avustajalle: "${esc(s.qa.at(-1).q)}"</small></p>` : ''}
<div class="sendrow"><a class="btn sec small" href="/vieraat?show=${esc(s._id)}#laheta">Lähetä linkki</a><a class="btn sec small" href="/v/${s.token}" target="_blank">Avaa vieraan sivu</a>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="cancel"><input type="hidden" name="id" value="${esc(s._id)}"><button class="danger small">Peru varaus</button></form></div></details>` }).join('') : '<p class="muted">Ei varauksia.</p>'}

<details class="card"><summary><b>Lisäpalvelut, joita vieras voi varata</b></summary>
${svc.map(sv => `<div class="srow2"><span>${esc(sv.icon || '✦')} <b>${esc(sv.fi)}</b> <small>${sv.price ? esc(euro(sv.price)) + (sv.unit ? ' / ' + esc(sv.unit) : '') : 'maksuton'}${sv.time ? ' · vieras valitsee ajan' : ''}</small></span>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="svcdel"><input type="hidden" name="sid" value="${esc(sv.id)}"><button class="sec small">Poista</button></form></div>`).join('')}
<form method="post" action="/vieraat"><input type="hidden" name="op" value="svcadd"><h3>Lisää palvelu</h3>
<div class="row"><label>Nimi suomeksi<input name="fi" required maxlength="60" placeholder="Esim. Huskysafari"></label><label>Englanniksi<input name="en" maxlength="60" placeholder="Husky safari"></label><label>Saksaksi<input name="de" maxlength="60" placeholder="Husky-Safari"></label></div>
<div class="row"><label>Hinta (€)<input name="price" type="number" min="0" step="0.5" value="0"></label><label>Yksikkö<select name="unit"><option value="hlö">per henkilö</option><option value="kelkka">per kelkka</option><option value="kori">per kori</option><option value="">kerran</option></select></label><label>Kuvake<input name="icon" maxlength="4" value="✦"></label></div>
<label class="chk"><input type="checkbox" name="time" value="1" checked><span><b>Vieras valitsee ajan</b></span></label><button>Lisää</button></form></details>

<details class="card"><summary><b>Asetukset: sisäänkirjautuminen, revontulet, saunan ohjaus</b></summary>
<form method="post" action="/vieraat"><input type="hidden" name="op" value="cfg">
<div class="row"><label>Sisään klo<input name="checkin" value="${esc(c.checkin)}" maxlength="5"></label>
<label>Revontulihälytys, kun Kp vähintään<input name="kpMin" type="number" min="1" max="9" step="0.5" value="${c.kpMin}"><small>Lapissa 2–3 riittää usein.</small></label>
<label>ja pilvisyys enintään (%)<input name="cloudMax" type="number" min="0" max="100" value="${c.cloudMax}"></label></div>
<h3>Saunan ja poreammeen etäohjaus (valinnainen)</h3><p class="muted">Jos kiukaassa tai altaassa on etäohjattava rele (esim. Shelly), liitä sen päällekytkentäosoite. PolarQ kutsuu sitä, kun lämmitys pitää aloittaa. Ilman osoitetta pyyntö tulee tälle sivulle henkilökunnalle.</p>
${cabins.map(cb => `<div class="row"><label>${esc(cb.name || cb._id)}: sauna päälle<input name="relay_${esc(cb._id)}_sauna" type="url" value="${relayUrl(cb._id, 'sauna')}" placeholder="http://…/relay/0?turn=on"></label><label>poreamme päälle<input name="relay_${esc(cb._id)}_tub" type="url" value="${relayUrl(cb._id, 'tub')}" placeholder="valinnainen"></label></div>`).join('')}
<button>Tallenna</button></form></details>
<script src="/agentit.js"></script>`)
  }
  function staffPost(op, f, user) {
    const id = String(f.get('id') || '')
    if (op === 'add') return newStay(f, user)
    if (op === 'orderok' || op === 'orderno') {
      const o = getDoc('orders', id); if (!o) return { err: 'Varausta ei löytynyt.' }
      putDoc('orders', id, { ...o, status: op === 'orderok' ? 'ok' : 'no', by: user.name, decidedAt: Date.now() })
      const s = getDoc('stays', o.stay); if (s) { const l = T[s.lang] ? s.lang : 'en'; pushGuest({ _id: o.stay, ...s }, op === 'orderok' ? 'ok' : 'no', { s: `${o.names[l] || o.names.fi} × ${o.qty}` }) }
      return { msg: op === 'orderok' ? `Vahvistettu: ${o.names.fi}. Vieras näkee vahvistuksen omalla sivullaan.` : 'Vieraalle kerrottiin, ettei varaus onnistu.' }
    }
    const s0 = getDoc('stays', id), s = s0 ? { _id: id, ...s0 } : null
    if (op === 'warmdone' && s) { save(s, { warm: { ...s.warm, done: Date.now(), by: user.name }, heat: (s.heat || []).map(r => r.by === 'arrival' && r.status === 'new' ? { ...r, status: 'started', by: user.name } : r) }); return { msg: 'Merkitty hoidetuksi.' } }
    if (op === 'heatdone' && s) { const rid = String(f.get('rid') || ''); save(s, { heat: (s.heat || []).map(r => r.id === rid ? { ...r, status: 'started', startedAt: Date.now(), by: user.name } : r) }); return { msg: 'Merkitty käynnistetyksi.' } }
    if (op === 'cancel' && s) { save(s, { cancelled: Date.now(), cancelledBy: user.name }); return { msg: 'Varaus peruttu. Vieraan linkki ei enää toimi.' } }
    if (op === 'svcadd') {
      const fi = String(f.get('fi') || '').trim().slice(0, 60); if (!fi) return { err: 'Anna palvelun nimi.' }
      const sv = { id: 'p' + randomBytes(4).toString('hex'), icon: String(f.get('icon') || '✦').trim().slice(0, 4), fi, en: String(f.get('en') || '').trim().slice(0, 60), de: String(f.get('de') || '').trim().slice(0, 60), price: Math.max(0, Number(f.get('price')) || 0), unit: ['hlö', 'kelkka', 'kori', ''].includes(f.get('unit')) ? f.get('unit') : '', time: f.get('time') === '1' }
      putDoc('settings', 'services', { list: [...services(), sv] }); return { msg: 'Lisätty: ' + fi }
    }
    if (op === 'svcdel') { putDoc('settings', 'services', { list: services().filter(x => x.id !== f.get('sid')) }); return { msg: 'Palvelu poistettu.' } }
    if (op === 'cfg') {
      const c = svcCfg(), relay = {}
      for (const cb of colList('cabins')) for (const k of ['sauna', 'tub']) { const u = String(f.get(`relay_${cb._id}_${k}`) || '').trim(); if (u) { if (!/^https?:\/\/[^\s"'<>]{3,300}$/.test(u)) return { err: 'Ohjausosoitteen pitää alkaa http:// tai https://' }; (relay[cb._id] = relay[cb._id] || {})[k] = u } }
      const n = (k, lo, hi) => { const x = Number(f.get(k)); return isFinite(x) && String(f.get(k)).trim() !== '' ? Math.min(hi, Math.max(lo, x)) : c[k] }
      const ci = String(f.get('checkin') || '').trim().replace(':', '.')
      putDoc('settings', 'guestsvc', { ...(getDoc('settings', 'guestsvc') || {}), checkin: /^\d{1,2}\.\d{2}$/.test(ci) ? ci : c.checkin, kpMin: n('kpMin', 1, 9), cloudMax: n('cloudMax', 0, 100), relay })
      return { msg: 'Asetukset tallennettu.' }
    }
    return { err: 'Tuntematon toiminto.' }
  }
  const pendingCount = () => { const now = Date.now(); return colList('orders').filter(o => o.status === 'new').length + stays().reduce((n, s) => n + (s.heat || []).filter(r => r.status === 'new' && r.by !== 'arrival' && r.at > now - HOUR).length + (s.warm && !s.warm.done && s.from > now - DAY ? 1 : 0), 0) }

  // Sample data: one guest arriving tomorrow, so the page can be tried right away
  function seedSample() {
    const co = getDoc('settings', 'company')
    if (!co || !co.sample || getDoc('settings', 'staysample')) return
    const cab = colList('cabins').sort((a, b) => a._id.localeCompare(b._id)).find(c => !(c.guest && c.guest.to > Date.now())) || colList('cabins')[0]
    if (!cab) return
    const now = Date.now(), from = localTime(`${ymd(now + DAY)}T16:00`), to = localTime(`${ymd(now + 4 * DAY)}T11:00`)
    putDoc('stays', 'ssample', { name: 'Emma Wilson', cabin: cab._id, from, to, lang: 'en', guests: 2, phone: '', email: '', door: '', token: randomBytes(16).toString('hex'), at: now, by: 'Esimerkki', sample: true })
    putDoc('settings', 'staysample', { at: now })
  }

  return { byToken, page, manifest, post, tick, upcoming, staffPage, staffPost, pendingCount, seedSample, phase }
}
