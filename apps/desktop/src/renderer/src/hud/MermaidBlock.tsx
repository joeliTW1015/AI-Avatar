import { useEffect, useRef, useState } from 'react'
import { useDarkTheme } from '../theme'
import { CopyButton } from './CopyButton'
import { renderMermaid } from './mermaid'

/** How long the source must hold still before it is drawn (a reply still streaming in) */
const SETTLE_MS = 400

/**
 * A ```mermaid block drawn as a diagram, with the source one Copy away. Until it parses (or
 * while a reply is still typing it) the source shows as code; a lasting error is noted under it.
 */
export function MermaidBlock({ src }: { src: string }): React.JSX.Element {
  const dark = useDarkTheme()
  const box = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState<{ src: string; svg: string; dark: boolean } | null>(null)
  const [error, setError] = useState<{ src: string; text: string } | null>(null)

  useEffect(() => {
    let live = true
    const t = setTimeout(() => {
      const el = box.current
      if (!el) return
      renderMermaid(src, el).then(
        (svg) => {
          if (!live) return
          setDrawn({ src, svg, dark })
          setError(null)
        },
        (err: unknown) => {
          if (live) setError({ src, text: String((err as Error)?.message ?? err).split('\n')[0] })
        }
      )
    }, SETTLE_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [src, dark])

  // The last good drawing stays up while the source changes (streaming, theme switch).
  const failed = error?.src === src
  const showSvg = drawn && !failed
  return (
    <div className="md-code md-mermaid" ref={box}>
      <div className="md-code-head">
        <span className="md-code-lang">mermaid</span>
        <CopyButton text={src} />
      </div>
      {showSvg ? (
        <div className="md-mermaid-svg" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
      ) : (
        <pre>
          <code>{src}</code>
        </pre>
      )}
      {failed && <div className="md-mermaid-error">Diagram error: {error.text}</div>}
    </div>
  )
}
