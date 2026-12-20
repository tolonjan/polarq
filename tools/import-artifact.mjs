// Turns the PolarQ artifact page (one index.html) into public/app.html for the
// standalone server. Run: node tools/import-artifact.mjs <artifact index.html>
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = process.argv[2]
if (!src) { console.error('Anna artifactin index.html-polku'); process.exit(1) }
let html = readFileSync(src, 'utf8')
const must = (from, to) => {
  if (!html.includes(from)) throw new Error('Kohtaa ei löytynyt: ' + from.slice(0, 60))
  html = html.replace(from, to)
}

// Head: PWA links, server-filled user info, and the runtime shim before the app script.
must('<title>PolarQ</title>', `<title>PolarQ</title>
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#090d17">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="PolarQ">
<link rel="apple-touch-icon" href="/icons/polarq-app-icon-180.png">
<!--PQ_USER-->
<script src="/pq.js"></script>`)

// Remember where the user came from, before the app routes (back button).
must("addEventListener('hashchange', route);", "let pqBackHash = '';\naddEventListener('hashchange', e => { try { const o = new URL(e.oldURL).hash; if (o && !/^#(opas|kohde-|kelkka-)/i.test(o)) pqBackHash = o; } catch (err) {} });\naddEventListener('hashchange', route);")

// Tag addresses point at this server, not at the artifact.
html = html.replace(/const APP_URL = '[^']*';/, "const APP_URL = location.origin + '/';")
// The claude.ai artifact link on the landing page is not meaningful here.
html = html.replaceAll('https://claude.ai/artifact/B5NTvaiuy1nooEQ9TTJc4J', '/')

// A clear "Takaisin" bar on every guide screen except the home screen (Janne 2026-12-20).
must("  return `<div class=\"phonewrap\"><div class=\"phone\"><div class=\"scr\">${body}</div>${nav}</div></div>`;",
  "  const back = me && ui.screen !== 'home' ? `<button type=\"button\" class=\"pq-back\" data-act=\"goback\"><span aria-hidden=\"true\">←</span> ${h(backLabel())}</button>` : '';\n" +
  "  return `<div class=\"phonewrap\"><div class=\"phone\"><div class=\"scr\">${back}${body}</div>${nav}</div></div>`;")
must('/* ---------- keep in-progress work across page reloads ---------- */', `/* ---------- back button (standalone app) ---------- */
const PQ_VIEW_NAMES = { '#kohteet': 'Kohteet', '#johto': 'Johto', '#vastuu': 'Vastuuhenkilö', '#huolto': 'Huolto', '#asiakas': 'Asiakas', '#ravintola': 'Ravintola', '#raportti': 'Raportit', '#tagit': 'Tagit' };
function pqUnitBack() { const s = ui.screen; return (s === 'act' || s === 'acheck') ? (ui.act && ui.act.id) || ui.unit || null : null; }
function backLabel() {
  const u = pqUnitBack();
  if (u) return 'Takaisin: ' + unitName(u);
  if (['asset', 'sled', 'cabin'].includes(ui.screen) && pqBackHash) return 'Takaisin: ' + (PQ_VIEW_NAMES[pqBackHash] || (/^#ryhma-/.test(pqBackHash) ? 'Kohdelista' : 'edelliseen'));
  return 'Takaisin';
}
A.goback = function () {
  const u = pqUnitBack();
  if (u && unitOf(u)) { A.openunit(u); scrollTo(0, 0); return; }
  if (['asset', 'sled', 'cabin'].includes(ui.screen) && pqBackHash) { const t = pqBackHash; pqBackHash = ''; ui.screen = 'home'; location.hash = t; return; }
  ui.screen = 'home'; scrollTo(0, 0);
};

/* ---------- keep in-progress work across page reloads ---------- */`)
must('</style>', `.pq-back{display:inline-flex;align-items:center;gap:8px;align-self:flex-start;min-height:44px;padding:0 16px;margin:0 0 14px;border-radius:999px;border:1px solid var(--line);background:#141b29cc;color:var(--ink);font-weight:700;font-size:15px;cursor:pointer}
.pq-back:hover{background:#1c2537}
.pq-back span{color:var(--acc);font-size:18px;line-height:1}
</style>`)

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.html')
writeFileSync(out, html)
console.log('Kirjoitettu', out, html.length, 'tavua')
