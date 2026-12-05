// Contrast audit: every visible text (and input value / placeholder) against the colour behind
// it. Evaluate in the renderer; returns the worst offenders below `min` (WCAG ratio).
;(min = 3) => {
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c)
    if (!m) return null
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }
  }
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const over = (top, bot) => ({
    r: top.r * top.a + bot.r * (1 - top.a),
    g: top.g * top.a + bot.g * (1 - top.a),
    b: top.b * top.a + bot.b * (1 - top.a),
    a: 1
  })
  const stageDark = !!document.querySelector('.stage[data-tone="dark"]')
  const behind = (el) => {
    const layers = []
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor)
      if (c && c.a > 0) layers.push(c)
      if (c && c.a >= 0.99) break
      if (e.classList.contains('stage')) break
    }
    // Under everything: the scene (dark scenes are dark) or the paper
    const inStage = !!el.closest('.stage') && !el.closest('.study-reader')
    let base = inStage && stageDark ? { r: 16, g: 20, b: 28, a: 1 } : { r: 238, g: 241, b: 244, a: 1 }
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base)
    return base
  }
  const ratio = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x)
    return (l1 + 0.05) / (l2 + 0.05)
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && +s.opacity > 0.05 && s.display !== 'none'
  }
  const out = []
  const seen = new Set()
  const check = (el, fgCss, what) => {
    const fg = parse(fgCss)
    if (!fg || fg.a < 0.05) return
    const bg = behind(el)
    const r = ratio(over(fg, bg), bg)
    if (r >= min) return
    const key = el.className + what
    if (seen.has(key)) return
    seen.add(key)
    const path = []
    for (let e = el; e && e !== document.body && path.length < 3; e = e.parentElement)
      path.unshift(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''))
    out.push({ r: +r.toFixed(2), what, el: path.join(' > '), text: (el.value || el.placeholder || el.innerText || '').slice(0, 30) })
  }
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
      const s = getComputedStyle(el)
      if (el.value) check(el, s.webkitTextFillColor || s.color, 'value')
      if (el.placeholder) check(el, getComputedStyle(el, '::placeholder').color, 'placeholder')
      continue
    }
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    if (own) check(el, getComputedStyle(el).webkitTextFillColor || getComputedStyle(el).color, 'text')
  }
  return out.sort((a, b) => a.r - b.r).slice(0, 40)
}
