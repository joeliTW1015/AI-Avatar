import { activePage, useStore } from '../store/store'
import { toolLabel } from './toolSummary'

/** Tools that look at things: the scan runs faster while they work */
const LOOKING = /^(Read|Grep|Glob|WebSearch|WebFetch|LS|NotebookRead)$/

/**
 * While Claude works, the stage behind her shows a faint hexagonal mesh with a scan line passing
 * over it, like the game's reconstruction scenes, and a small readout of what is being done. It
 * folds away when the work ends. Pure CSS / SVG (no extra WebGL cost); off under reduced motion.
 */
export function WorkFx(): React.JSX.Element | null {
  const busy = useStore((s) => s.busy)
  const study = useStore((s) => activePage(s)?.mode === 'study')
  // The newest tool of the active page (a string, so the selector stays stable)
  const tool = useStore((s) => {
    for (let i = s.items.length - 1; i >= 0; i--) {
      const it = s.items[i]
      if (it.kind === 'tool' && !it.parentId) return it.name
    }
    return ''
  })
  if (study) return null
  const looking = LOOKING.test(tool)
  return (
    <div
      className="workfx"
      data-on={busy ? '1' : undefined}
      data-fast={looking ? '1' : undefined}
      aria-hidden="true"
    >
      <svg className="workfx-mesh" width="100%" height="100%">
        <defs>
          <pattern id="workfx-hex" width="84" height="48.5" patternUnits="userSpaceOnUse">
            {[
              [0, 0],
              [84, 0],
              [0, 48.5],
              [84, 48.5],
              [42, 24.25]
            ].map(([x, y]) => (
              <path
                key={`${x}-${y}`}
                d={`M${x - 28} ${y} L${x - 14} ${y - 24.25} L${x + 14} ${y - 24.25} L${x + 28} ${y} L${x + 14} ${y + 24.25} L${x - 14} ${y + 24.25} Z`}
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
              />
            ))}
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#workfx-hex)" />
      </svg>
      <div className="workfx-scan" />
      <div className="workfx-label">
        {tool ? `ANALYZING · ${toolLabel(tool).toUpperCase()}` : 'ANALYZING'}
        <span className="workfx-cursor" />
      </div>
    </div>
  )
}
