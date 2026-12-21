// Eläinlääkärin kumppanilinkki: salainen linkki yhteen terveyshuomioon.
// Eläinlääkäri näkee eläimen, oireet ja kuvan ilman tunnuksia, voi ottaa
// tapauksen hoitoon, kirjoittaa hoito-ohjeen ja merkitä sen hoidetuksi.
import { randomBytes } from 'node:crypto'

const DAY = 86400000
const TZ = 'Europe/Helsinki'
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const when = t => new Intl.DateTimeFormat('fi-FI', { timeZone: TZ, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(t)

export const isVetFault = f => !!f && f.kind === 'asset' && (f.items || []).some(i => /^Terveyshuomio/.test(i))

export function setupVetLink({ getDoc, putDoc, colList }) {
  // One link per fault. Created by the animal agent before the message is sent.
  function ensure(faultId) {
    const old = colList('vlink').find(l => l.fault === faultId)
    if (old) return old._id
    const token = randomBytes(9).toString('hex')
    putDoc('vlink', token, { fault: faultId, at: Date.now() })
    return token
  }
  // A link works while the case is open and for 7 days after it is done.
  function open(token) {
    const l = getDoc('vlink', token)
    if (!l || Date.now() - l.at > 90 * DAY) return null
    const f = getDoc('faults', l.fault)
    if (!f || (f.status === 'done' && Date.now() - (f.doneAt || f.vetDoneAt || 0) > 7 * DAY)) return null
    return { l, f, a: getDoc('assets', f.sled) || {} }
  }
  const animal = (a, id) => `${a.name || id}${a.name ? ` (${id})` : ''}`
  const typeName = a => (getDoc('types', a.type) || {}).name || ''

  function page(shell, token, msg = '', err = '') {
    const x = open(token)
    if (!x) return null
    const { f, a } = x, co = (getDoc('settings', 'company') || {}).name || ''
    const st = f.status === 'done' ? ['Hoidettu ✓', 'ok'] : f.vetAckAt ? ['Hoidossa', 'warn'] : ['Odottaa eläinlääkäriä', 'risk']
    const notes = (f.vetNotes || []).map(n => `<li><b>${esc(when(n.at))}</b> ${esc(n.text)}</li>`).join('')
    const body = `<div class="card narrow vet">
<p class="muted">${esc(co)} · eläinlääkärin linkki</p>
<h1>${esc(animal(a, f.sled))}</h1>
<p>${esc(typeName(a))}${a.breed ? ' · ' + esc(a.breed) : ''}${a.born ? ' · s. ' + esc(a.born) : ''}</p>
<p class="vst ${st[1]}">${st[0]}</p>
${msg ? `<p class="ok">${esc(msg)}</p>` : ''}${err ? `<p class="err">${esc(err)}</p>` : ''}
<h2>Havainto</h2>
<ul>${(f.items || []).map(i => `<li>${esc(i.replace(/^Terveyshuomio:\s*/, ''))}</li>`).join('')}</ul>
${f.note ? `<p>${esc(f.note).replace(/\n/g, '<br>')}</p>` : ''}
<p class="muted">Ilmoitti ${esc(f.by || '')} ${esc(when(f.at))}${f.sev === 'high' ? ' · eläin on lepotauolla' : ' · eläin saa toistaiseksi työskennellä'}</p>
${f.photoId ? `<p><img class="vimg" src="/elainlaakari/${esc(token)}/kuva" alt="Kuva eläimestä"></p>` : ''}
${notes ? `<h2>Hoito-ohjeet</h2><ul>${notes}</ul>` : ''}
${f.status === 'done' ? '' : `<form method="post" class="vform">
${f.vetAckAt ? '' : '<button name="op" value="ack" class="big">Otan hoitoon</button>'}
<label>Hoito-ohje henkilökunnalle<textarea name="note" rows="4" maxlength="1500" placeholder="Esim. haava puhdistetaan kahdesti päivässä, lepoa 3 päivää"></textarea></label>
<label>Saako eläin työskennellä?<select name="run"><option value="">Ei muutosta</option><option value="no">Ei, lepoon</option><option value="yes">Kyllä</option></select></label>
<div class="sendrow"><button name="op" value="note" class="sec">Lähetä ohje</button><button name="op" value="done">Hoidettu, sulje tapaus</button></div>
</form>`}
</div>`
    return shell('Eläinlääkäri', body)
  }

  function post(token, form) {
    const x = open(token)
    if (!x) return { err: 'Linkki ei ole voimassa.' }
    const { l, f, a } = x
    if (f.status === 'done') return { msg: 'Tapaus on jo hoidettu.' }
    const op = String(form.get('op') || ''), text = String(form.get('note') || '').trim().slice(0, 1500), run = String(form.get('run') || '')
    const vet = (getDoc('settings', 'staff') || {}).vet || 'Eläinlääkäri', now = Date.now()
    const nf = { ...f }
    if (!nf.vetAckAt) { nf.vetAckAt = now; nf.status = 'working'; nf.assignee = nf.assignee || vet }
    if (text) {
      nf.vetNotes = [...(f.vetNotes || []), { at: now, text }]
      nf.note = `${f.note ? f.note + '\n\n' : ''}Eläinlääkäri ${when(now)}: ${text}`
    }
    if (op === 'note' && !text && !run) return { err: 'Kirjoita ohje ennen lähettämistä.' }
    if (op === 'done') { nf.status = 'done'; nf.doneAt = now; nf.vetDoneAt = now; nf.doneBy = vet }
    putDoc('faults', l.fault, nf)
    if (run && getDoc('assets', f.sled)) putDoc('assets', f.sled, { ...a, state: run === 'no' ? 'bad' : 'ok' })
    return { msg: op === 'done' ? 'Kiitos! Tapaus on merkitty hoidetuksi.' : op === 'ack' && !text ? 'Kiitos! Henkilökunta näkee, että tapaus on hoidossa.' : 'Kiitos! Ohje näkyy nyt henkilökunnalle.' }
  }

  // Photo is only served through a valid link.
  const photoId = token => { const x = open(token); return x && x.f.photoId || null }

  return { ensure, open, page, post, photoId }
}
