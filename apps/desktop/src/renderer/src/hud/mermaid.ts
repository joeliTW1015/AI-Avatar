/* Mermaid diagrams (```mermaid blocks) drawn as SVG. The library is big, so it is loaded the
   first time a diagram shows up; renders run one at a time because the config is global. */

type Mermaid = typeof import('mermaid').default

let lib: Promise<Mermaid> | null = null
let chain: Promise<unknown> = Promise.resolve()
let seq = 0

const load = (): Promise<Mermaid> =>
  (lib ??= import('mermaid').then((m) => {
    m.default.initialize({ startOnLoad: false })
    return m.default
  }))

/** A token's value where the diagram sits (the stage swaps tokens for dark scenes) */
const token = (el: Element, name: string, fallback: string): string =>
  getComputedStyle(el).getPropertyValue(name).trim() || fallback

/** Theme colours from the app's tokens, so diagrams follow light / dark */
function themeOf(el: Element): Record<string, string> {
  const ink = token(el, '--ink', '#1c2430')
  const surface = token(el, '--surface', '#ffffff')
  const paper = token(el, '--paper', '#eef1f4')
  const line = token(el, '--hairline', '#c9d1da')
  const signal = token(el, '--signal', '#2f8fd8')
  const muted = token(el, '--graphite', '#66717f')
  return {
    background: paper,
    fontFamily: token(el, '--font-body', 'sans-serif'),
    fontSize: '14px',
    primaryColor: surface,
    primaryTextColor: ink,
    primaryBorderColor: signal,
    secondaryColor: paper,
    secondaryTextColor: ink,
    secondaryBorderColor: line,
    tertiaryColor: paper,
    tertiaryTextColor: ink,
    tertiaryBorderColor: line,
    mainBkg: surface,
    nodeBorder: signal,
    nodeTextColor: ink,
    textColor: ink,
    titleColor: ink,
    lineColor: muted,
    edgeLabelBackground: paper,
    clusterBkg: paper,
    clusterBorder: line,
    noteBkgColor: surface,
    noteTextColor: ink,
    noteBorderColor: line,
    actorBkg: surface,
    actorBorder: signal,
    actorTextColor: ink,
    actorLineColor: muted,
    signalColor: ink,
    signalTextColor: ink,
    labelBoxBkgColor: surface,
    labelBoxBorderColor: line,
    labelTextColor: ink,
    loopTextColor: ink
  }
}

/** Draw a diagram as SVG markup, coloured for where `el` sits; throws on a syntax error. */
export function renderMermaid(src: string, el: Element): Promise<string> {
  const run = async (): Promise<string> => {
    const m = await load()
    m.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      look: 'classic', // flat 1px boxes, like the rest of the HUD
      themeVariables: themeOf(el)
    })
    const { svg } = await m.render(`mermaid-${++seq}`, src)
    return svg
  }
  const out = chain.then(run, run)
  chain = out.catch(() => {})
  return out
}
