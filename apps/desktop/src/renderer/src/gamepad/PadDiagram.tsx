import type { PadFrame } from './controller'
import { PadGlyph } from './PadGlyph'

/** Where each button sits on the drawing (px, in a 340 × 176 box) */
const SPOTS: { button: number; x: number; y: number }[] = [
  { button: 6, x: 34, y: 0 },
  { button: 4, x: 34, y: 34 },
  { button: 7, x: 278, y: 0 },
  { button: 5, x: 278, y: 34 },
  { button: 8, x: 128, y: 70 },
  { button: 16, x: 158, y: 70 },
  { button: 9, x: 188, y: 70 },
  { button: 3, x: 278, y: 68 },
  { button: 2, x: 252, y: 94 },
  { button: 1, x: 304, y: 94 },
  { button: 0, x: 278, y: 120 }
]

function Stick({
  x,
  y,
  lit,
  button
}: {
  x: number
  y: number
  lit: boolean
  button: number
}): React.JSX.Element {
  return (
    <div
      className="pad-stick"
      data-lit={lit ? '1' : '0'}
      title={button === 10 ? 'Left stick (L3)' : 'Right stick (R3)'}
    >
      <span className="pad-stick-dot" style={{ transform: `translate(${x * 9}px, ${y * 9}px)` }} />
    </div>
  )
}

/**
 * A live drawing of the controller for Settings: every button lights up while it is pressed and
 * the sticks show where they point.
 */
export function PadDiagram({ frame }: { frame: PadFrame | null }): React.JSX.Element {
  const on = (i: number): boolean => (frame?.buttons[i] ?? 0) > (i === 6 || i === 7 ? 0.3 : 0.5)
  const [lx, ly, rx, ry] = frame?.axes ?? [0, 0, 0, 0]
  return (
    <div className="pad-diagram" data-live={frame ? '1' : '0'}>
      <div className="pad-body" />
      {SPOTS.map((s) => (
        <span key={s.button} className="pad-spot" style={{ left: s.x, top: s.y }}>
          <PadGlyph button={s.button} lit={on(s.button)} size={28} />
        </span>
      ))}
      <span className="pad-spot" style={{ left: 30, top: 74 }}>
        <Stick x={lx} y={ly} lit={on(10)} button={10} />
      </span>
      <span className="pad-spot" style={{ left: 212, top: 116 }}>
        <Stick x={rx} y={ry} lit={on(11)} button={11} />
      </span>
      <span className="pad-spot pad-dpad" style={{ left: 86, top: 112 }}>
        <svg
          viewBox="0 0 28 28"
          width="40"
          height="40"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
        >
          <path d="M11 3h6v8h8v6h-8v8h-6v-8H3v-6h8z" />
          {[
            [12, 'M11 3h6v8h-6z'],
            [13, 'M11 17h6v8h-6z'],
            [14, 'M3 11h8v6H3z'],
            [15, 'M17 11h8v6h-8z']
          ].map(([b, d]) => (
            <path
              key={b}
              d={d as string}
              className="pad-dpad-arm"
              data-lit={on(b as number) ? '1' : '0'}
            />
          ))}
        </svg>
      </span>
    </div>
  )
}
