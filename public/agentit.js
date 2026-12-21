// Copy buttons on the Agents page
document.addEventListener('click', e => {
  const b = e.target.closest('[data-copy]'); if (!b) return
  const t = b.closest('.cp').querySelector('textarea')
  const done = () => { const o = b.textContent; b.textContent = 'Kopioitu ✓'; setTimeout(() => { b.textContent = o }, 1600) }
  if (navigator.clipboard) navigator.clipboard.writeText(t.value).then(done, () => { t.select(); document.execCommand('copy'); done() })
  else { t.select(); document.execCommand('copy'); done() }
})
