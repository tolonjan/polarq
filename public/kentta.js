// Photo capture for field pages: shrink on the phone, upload, keep the ids in a hidden field.
document.querySelectorAll('[data-photos]').forEach(box => {
  const hidden = box.querySelector('input[type=hidden]'), file = box.querySelector('input[type=file]'), thumbs = box.querySelector('.thumbs')
  const btn = box.querySelector('.camera'), label = btn.firstChild.textContent
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return
    btn.firstChild.textContent = '⏳ Lähetetään… '
    try {
      const img = await createImageBitmap(f)
      const s = Math.min(1, 1600 / Math.max(img.width, img.height))
      const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82))
      const r = await fetch('/api/blob', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob, credentials: 'same-origin' })
      if (!r.ok) throw new Error(r.status)
      const { id } = await r.json()
      hidden.value = hidden.value ? hidden.value + ',' + id : id
      const t = document.createElement('img'); t.src = URL.createObjectURL(blob); t.alt = 'Lisätty kuva'; thumbs.appendChild(t)
      const nd = box.closest('form') && box.closest('form').querySelector('[name=nodamage]'); if (nd) nd.checked = false
    } catch (e) { alert('Kuvan lähetys epäonnistui. Yritä uudelleen.') }
    btn.firstChild.textContent = label; file.value = ''
  })
})
document.querySelectorAll('textarea[name=damage]').forEach(t => t.addEventListener('input', () => { const nd = t.form.querySelector('[name=nodamage]'); if (nd && t.value.trim()) nd.checked = false }))
