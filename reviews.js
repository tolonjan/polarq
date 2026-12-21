// Guest reviews: the feedback page after a stay, sharing good reviews on Google or TripAdvisor,
// weak reviews to management first (see the Vieraiden palvelu agent), and a review box
// that the company puts at the bottom of its own website.
import { randomBytes } from 'node:crypto'

const TZ = 'Europe/Helsinki'
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const dmy = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric' }).format(t)
export const REVIEW_DEFAULTS = { showMin: 4, shareMin: 4, google: '', tripadvisor: '', facebook: '', max: 6 }
const SITES = [['google', 'Google'], ['tripadvisor', 'Tripadvisor'], ['facebook', 'Facebook']]
const IN = { google: 'Googlessa', tripadvisor: 'Tripadvisorissa', facebook: 'Facebookissa' }
const okUrl = u => /^https:\/\/[^\s"'<>]{4,300}$/.test(String(u || ''))

export function setupReviews({ getDoc, putDoc, colList, onWeak }) {
  const cfg = () => ({ ...REVIEW_DEFAULTS, ...(getDoc('settings', 'reviews') || {}) })
  const company = () => (getDoc('settings', 'company') || {}).name || ''

  /* ---------- the guest's feedback page ---------- */
  function form(shell, token, err = '') {
    if (!getDoc('fblink', token)) return null
    return shell('Palaute', `<form class="card narrow" method="post"><h1>Miten onnistuimme?</h1><p class="muted">How did we do? · Wie waren wir?</p>${err ? `<p class="err">${esc(err)}</p>` : ''}
<div class="stars">${[5, 4, 3, 2, 1].map(n => `<input type="radio" name="stars" id="s${n}" value="${n}" required><label for="s${n}" title="${n}">★</label>`).join('')}</div>
<label>Kommentti (valinnainen) · Comment<textarea name="text" rows="4" maxlength="1000"></textarea></label>
<label>Etunimesi (valinnainen) · First name<input name="name" maxlength="30" autocomplete="given-name"></label>
<label class="chk"><input type="checkbox" name="publish" value="1"><span><b>Arvioni saa näyttää ${esc(company() || 'yrityksen')} nettisivuilla</b><small>Näytetään kommentti, tähdet ja etunimi. · You may show my review on your website.</small></span></label>
<button>Lähetä · Send</button></form>`)
  }
  function submit(token, f) {
    const l = getDoc('fblink', token); if (!l) return { err: 'Linkki ei ole voimassa.' }
    const stars = Number(f.get('stars'))
    if (!(stars >= 1 && stars <= 5)) return { err: 'Valitse tähdet. · Choose the stars.' }
    const id = 'f' + randomBytes(6).toString('hex')
    const fb = { stars, text: String(f.get('text') || '').trim().slice(0, 1000), name: String(f.get('name') || '').trim().split(/\s+/)[0].slice(0, 30), publish: f.get('publish') === '1', what: l.what, link: token, at: Date.now() }
    putDoc('feedback', id, fb)
    if (stars < cfg().shareMin && onWeak) onWeak()
    return { id, fb }
  }
  function thanks(shell, fb) {
    const c = cfg(), links = SITES.filter(([k]) => okUrl(c[k]))
    if (fb.stars >= c.shareMin && links.length) return shell('Kiitos', `<div class="card narrow"><h1>Kiitos! 🙏</h1><p>Ilahduttaa, että viihdyit. Auttaisitko muita löytämään meidät ja jakaisit arviosi myös täällä? · Would you share your review?</p>
${fb.text ? `<div class="cp"><div class="cph"><b>Kommenttisi</b><button type="button" class="sec small" data-copy>Kopioi</button></div><textarea readonly rows="3">${esc(fb.text)}</textarea></div>` : ''}
<div class="sendrow">${links.map(([k, n]) => `<a class="btn${k === 'google' ? '' : ' sec'}" href="${esc(c[k])}" target="_blank" rel="noopener">Arvioi ${IN[k]}</a>`).join('')}</div></div><script src="/agentit.js"></script>`)
    if (fb.stars < c.shareMin) return shell('Kiitos', '<div class="card narrow"><h1>Kiitos palautteesta</h1><p>Olemme pahoillamme, ettei kaikki mennyt hyvin. Palautteesi meni suoraan johdolle, ja otamme sen tosissamme. · Thank you, your feedback went straight to our management.</p></div>')
    return shell('Kiitos', '<div class="card narrow"><h1>Kiitos! 🙏</h1><p>Thank you! Danke!</p></div>')
  }

  /* ---------- reviews for the website ---------- */
  function publicList() {
    const c = cfg(), all = colList('feedback')
    const shown = all.filter(f => f.publish && !f.hidden && f.stars >= c.showMin && f.text).sort((a, b) => b.at - a.at).slice(0, c.max)
    const avg = all.length ? Math.round(all.reduce((a, f) => a + f.stars, 0) / all.length * 10) / 10 : null
    return { company: company(), average: avg, count: all.length, showMin: c.showMin, reviews: shown.map(f => ({ stars: f.stars, text: f.text, name: f.name || '', what: f.what || '', date: dmy(f.at) })) }
  }

  /* ---------- staff page /arviot ---------- */
  function page({ shell, origin, msg = '', err = '' }) {
    const c = cfg(), all = colList('feedback').sort((a, b) => b.at - a.at), pub = publicList()
    const embed = `<div id="polarq-arviot"></div>\n<script src="${origin}/arviot.js" async></script>`
    return shell('Arviot', `<p><a href="/#johto">← Takaisin</a></p><h1>Vieraiden arviot</h1>
<p class="muted">Vieras saa palautelinkin oleskelun jälkeen. Hyvä arvio ohjataan jakamaan Googleen tai Tripadvisoriin. Heikko arvio menee ensin johdolle Agentit-sivulle.</p>
${msg ? `<p class="ok" role="status">${esc(msg)}</p>` : ''}${err ? `<p class="err" role="alert">${esc(err)}</p>` : ''}
<div class="card"><h2>${pub.average ? `${String(pub.average).replace('.', ',')} / 5 ★` : 'Ei vielä arvioita'}</h2><p class="muted">${pub.count} arviota · nettisivulla näkyy ${pub.reviews.length}</p></div>
<div class="card"><h2>Arviot nettisivun alareunaan</h2><p class="muted">Liitä tämä koodi nettisivusi alaosaan, esimerkiksi WordPressin alatunnisteeseen (Custom HTML -lohko). Laatikko päivittyy itsestään.</p>
<div class="cp"><div class="cph"><b>Upotuskoodi</b><button type="button" class="sec small" data-copy>Kopioi</button></div><textarea readonly rows="3">${esc(embed)}</textarea></div>
<p class="muted">Näytetään arviot, joilla on vähintään ${c.showMin} tähteä ja joihin vieras on antanut julkaisuluvan. Laatikossa kerrotaan tämä ja kaikkien arvioiden keskiarvo, jotta esitys on kuluttajansuojalain mukaisesti läpinäkyvä.</p>
<p><a class="btn sec small" href="/arviot/esikatselu" target="_blank">Esikatsele</a></p></div>
<form class="card" method="post" action="/arviot"><input type="hidden" name="op" value="cfg"><h2>Asetukset</h2>
<div class="row">${SITES.map(([k, n]) => `<label>${n}-arvion linkki<input name="${k}" type="url" value="${esc(c[k])}" placeholder="https://"><small>${k === 'google' ? 'Google Business Profile → Pyydä arvioita → kopioi linkki' : 'Valinnainen'}</small></label>`).join('')}</div>
<div class="row"><label>Nettisivulla vähintään (tähteä)<input name="showMin" type="number" min="1" max="5" value="${c.showMin}"></label><label>Pyydä jakamaan, kun vähintään (tähteä)<input name="shareMin" type="number" min="1" max="5" value="${c.shareMin}"></label><label>Arvioita nettisivulla enintään<input name="max" type="number" min="1" max="20" value="${c.max}"></label></div>
<button>Tallenna</button></form>
<h2 style="margin-top:26px">Kaikki arviot</h2>
${all.length ? all.map(f => `<div class="card rev${f.stars < c.shareMin ? ' weak' : ''}"><div class="cph"><b>${'★'.repeat(f.stars)}${'☆'.repeat(5 - f.stars)}</b><small>${esc(f.what || '')} · ${dmy(f.at)}${f.name ? ' · ' + esc(f.name) : ''}</small></div>${f.text ? `<p>${esc(f.text)}</p>` : ''}
<small>${f.publish ? (f.hidden ? 'Piilotettu nettisivulta' : f.stars >= c.showMin && f.text ? '✓ Näkyy nettisivulla' : 'Julkaisulupa, mutta ei näy (tähdet tai kommentti puuttuu)') : 'Ei julkaisulupaa'}${f.handledBy ? ` · käsitteli ${esc(f.handledBy)}` : ''}</small>
${f.publish ? `<form method="post" action="/arviot"><input type="hidden" name="op" value="${f.hidden ? 'show' : 'hide'}"><input type="hidden" name="id" value="${esc(f._id)}"><button class="sec small">${f.hidden ? 'Näytä nettisivulla' : 'Piilota nettisivulta'}</button></form>` : ''}</div>`).join('') : '<p class="muted">Ei vielä arvioita.</p>'}
<script src="/agentit.js"></script>`)
  }
  function post(op, f) {
    if (op === 'cfg') {
      const c = cfg(), n = (k, lo, hi) => { const x = Math.round(Number(f.get(k))); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : c[k] }
      const out = { showMin: n('showMin', 1, 5), shareMin: n('shareMin', 1, 5), max: n('max', 1, 20) }
      for (const [k, name] of SITES) { const u = String(f.get(k) || '').trim(); if (u && !okUrl(u)) return { err: `${name}-linkin pitää alkaa https://` } ; out[k] = u }
      putDoc('settings', 'reviews', { ...(getDoc('settings', 'reviews') || {}), ...out }); return { msg: 'Tallennettu.' }
    }
    const id = String(f.get('id') || ''), fb = getDoc('feedback', id)
    if (!fb) return { err: 'Arviota ei löytynyt.' }
    if (op === 'hide' || op === 'show') { putDoc('feedback', id, { ...fb, hidden: op === 'hide' }); return { msg: op === 'hide' ? 'Arvio piilotettu nettisivulta.' : 'Arvio näkyy nettisivulla.' } }
    return { err: 'Tuntematon toiminto.' }
  }

  function seedSample() {
    const co = getDoc('settings', 'company')
    if (!co || !co.sample || getDoc('settings', 'reviewsample')) return
    const day = 86400000, now = Date.now()
    const s = [
      [5, 'Upea huskysafari! Opas Aino oli aivan mahtava ja koirat ihania. Ehdottomasti tulemme uudelleen.', 'Laura', 'Huskysafari', 4],
      [5, 'The cabin was warm and spotless, and the northern lights from the glass igloo were unforgettable.', 'James', 'mökki Kaamos', 6],
      [4, 'Hieno porosafari ja hyvä ruoka kodassa. Lämmin juoma olisi ollut kiva jo matkalla.', 'Mikko', 'Porosafari', 9],
      [5, 'Alles perfekt organisiert, sehr freundliches Team. Danke!', 'Anna', 'Moottorikelkkasafari', 12]
    ]
    s.forEach(([stars, text, name, what, d], i) => putDoc('feedback', 'fbs' + i, { stars, text, name, what, publish: true, at: now - d * day, sample: true }))
    const f = getDoc('feedback', 'fb1'); if (f) putDoc('feedback', 'fb1', { ...f, publish: true, name: 'Sarah' })
    putDoc('settings', 'reviewsample', { at: now, sample: true })
  }

  return { form, submit, thanks, publicList, page, post, seedSample, cfg }
}

// The script a company puts on its own website. It draws the review box at the place of
// <div id="polarq-arviot"> (or at the end of the page) inside a shadow root, so the site's styles stay untouched.
export const WIDGET = `(function(){
var me=document.currentScript,base=me?new URL(me.src).origin:'';
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
fetch(base+'/api/arviot').then(function(r){return r.json()}).then(function(d){
 if(!d.reviews||!d.reviews.length)return;
 var en=!/^fi/i.test(document.documentElement.lang||navigator.language||'fi');
 var host=document.getElementById('polarq-arviot');if(!host){host=document.createElement('div');document.body.appendChild(host)}
 var root=host.attachShadow?host.attachShadow({mode:'open'}):host;
 var st=el('style');st.textContent=':host{display:block}.w{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:inherit;max-width:1100px;margin:24px auto;padding:0 16px}.h{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:12px}.h b{font-size:20px}.s{color:#f5a623;letter-spacing:2px}.a{color:#f5a623;font-weight:700}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}.c{border:1px solid rgba(127,127,127,.3);border-radius:14px;padding:14px 16px;background:rgba(127,127,127,.06)}.c p{margin:6px 0}.m{opacity:.7;font-size:13px}.n{opacity:.65;font-size:12px;margin-top:10px}';
 var w=el('div','w'),h=el('div','h');
 h.appendChild(el('b',null,(en?'What our guests say':'Vieraidemme kokemuksia')));
 if(d.average){var a=el('span','a','\\u2605 '+String(d.average).replace('.',en?'.':',')+' / 5');h.appendChild(a);h.appendChild(el('span','m',d.count+(en?' reviews':' arviota')))}
 w.appendChild(h);var g=el('div','g');
 d.reviews.forEach(function(r){var c=el('div','c');c.appendChild(el('div','s',Array(r.stars+1).join('\\u2605')+Array(6-r.stars).join('\\u2606')));c.appendChild(el('p',null,'\\u201c'+r.text+'\\u201d'));c.appendChild(el('div','m',[r.name,r.what,r.date].filter(Boolean).join(' \\u00b7 ')));g.appendChild(c)});
 w.appendChild(g);w.appendChild(el('div','n',en?('Reviews collected from our guests after their visit. Showing reviews of '+d.showMin+'\\u20135 stars that guests allowed us to publish; the average includes all reviews.'):('Arviot on kerätty vierailta käynnin jälkeen. N\\u00e4yt\\u00e4mme julkaisuluvan antaneiden vieraiden '+d.showMin+'\\u20135 t\\u00e4hden arviot; keskiarvossa ovat mukana kaikki arviot.')));
 root.appendChild(st);root.appendChild(w)
}).catch(function(){})
})();`
