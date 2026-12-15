// Temporary tap inspector: open the app with ?debug. A strip at the bottom shows which
// element is under each touch/click and whether the event got through — to find out why
// the top bar doesn't react on an older iPad. Also lists Enter / Backspace events with the
// time since the previous one (double Enter on iPad). Remove once both are fixed.
export function startDebug () {
  const box = document.createElement('pre')
  box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;margin:0;padding:6px 8px;' +
    'font:11px/1.35 ui-monospace,monospace;background:rgba(0,0,0,.82);color:#9f9;white-space:pre-wrap;pointer-events:none;max-height:40vh;overflow:hidden'
  document.body.appendChild(box)
  const log = []
  const desc = (el) => el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}` : '—'
  const vv = window.visualViewport
  const head = () => `${navigator.userAgent}\nwin ${innerWidth}×${innerHeight} · vv ${vv ? `${Math.round(vv.width)}×${Math.round(vv.height)} +${Math.round(vv.offsetTop)}` : '-'} · scrollY ${Math.round(scrollY)}`
  const show = () => {
    if (vv) box.style.bottom = Math.max(0, innerHeight - vv.offsetTop - vv.height) + 'px' // above the keyboard
    box.textContent = head() + '\n' + log.join('\n')
  }
  let last = 0
  const logKey = (what) => {
    const now = Date.now()
    log.unshift(`+${Math.min(now - last, 9999)}ms ${what}`)
    last = now
    log.length = Math.min(log.length, 8)
    show()
  }
  addEventListener('keydown', (e) => {
    if (['Enter', 'Backspace'].includes(e.key)) logKey(`key ${e.key}${e.repeat ? ' repeat' : ''}${e.synthetic ? ' (editor)' : ''} popup=${!!document.querySelector('.cm-tooltip-autocomplete')}`)
  }, true)
  addEventListener('beforeinput', (e) => {
    if (!['insertText', 'insertCompositionText'].includes(e.inputType)) logKey(`input ${e.inputType} ${JSON.stringify(e.data)}`)
  }, true)
  for (const type of ['touchstart', 'pointerdown', 'click']) {
    addEventListener(type, (e) => {
      const pt = e.touches?.[0] ?? e
      const hit = document.elementFromPoint(pt.clientX, pt.clientY)
      log.unshift(`${type} @${Math.round(pt.clientX)},${Math.round(pt.clientY)} target=${desc(e.target)} hit=${desc(hit)}`)
      log.length = Math.min(log.length, 8)
      show()
    }, { capture: true, passive: true })
  }
  addEventListener('resize', show)
  vv?.addEventListener('resize', show)
  vv?.addEventListener('scroll', show)
  show()
}
