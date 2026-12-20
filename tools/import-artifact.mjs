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

// Tag addresses point at this server, not at the artifact.
html = html.replace(/const APP_URL = '[^']*';/, "const APP_URL = location.origin + '/';")
// The claude.ai artifact link on the landing page is not meaningful here.
html = html.replaceAll('https://claude.ai/artifact/B5NTvaiuy1nooEQ9TTJc4J', '/')

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.html')
writeFileSync(out, html)
console.log('Kirjoitettu', out, html.length, 'tavua')
