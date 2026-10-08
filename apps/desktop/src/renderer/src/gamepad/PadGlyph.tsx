import { buttonName } from '../../../shared/gamepad'

/** Face button tints (Xbox colours, softened for the light UI) */
const FACE: Record<number, string> = { 0: '#3fa34d', 1: '#d8433a', 2: '#2f8fd8', 3: '#d99a10' }

/**
 * A controller button drawn as a small line icon (28 px grid, DBH line style): face buttons as
 * tinted rings with their letter, bumpers, triggers, sticks, the D-pad with its arm filled, and
 * the View / Menu / Home buttons.
 */
export function PadGlyph({
  button,
  lit = false,
  size = 24
}: {
  button: number
  /** Pressed: filled in the accent colour */
  lit?: boolean
  size?: number
}): React.JSX.Element {
  const label = (t: string, y = 15.5, fs = 9): React.JSX.Element => (
    <text x="14" y={y} textAnchor="middle" fontSize={fs} className="pad-glyph-text">
      {t}
    </text>
  )
  let body: React.JSX.Element
  if (button <= 3) {
    body = (
      <>
        <circle cx="14" cy="14" r="10" style={{ stroke: FACE[button] }} className="pad-fill" />
        {label(buttonName(button), 17.5, 11)}
      </>
    )
  } else if (button === 4 || button === 5) {
    body = (
      <>
        <path d="M4 18v-5a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v5z" className="pad-fill" />
        {label(buttonName(button), 16.5, 8)}
      </>
    )
  } else if (button === 6 || button === 7) {
    body = (
      <>
        <path d="M7 24V10a7 7 0 0 1 14 0v14z" className="pad-fill" />
        {label(buttonName(button), 18.5, 8)}
      </>
    )
  } else if (button === 8) {
    body = (
      <>
        <circle cx="14" cy="14" r="10" className="pad-fill" />
        <rect x="8.5" y="9.5" width="8" height="6" rx="1" />
        <rect x="11.5" y="12.5" width="8" height="6" rx="1" />
      </>
    )
  } else if (button === 9) {
    body = (
      <>
        <circle cx="14" cy="14" r="10" className="pad-fill" />
        <path d="M9.5 10.5h9M9.5 14h9M9.5 17.5h9" />
      </>
    )
  } else if (button === 10 || button === 11) {
    body = (
      <>
        <circle cx="14" cy="14" r="10" className="pad-fill" />
        <circle cx="14" cy="14" r="5.5" />
        {label(button === 10 ? 'L' : 'R', 17, 8)}
      </>
    )
  } else if (button >= 12 && button <= 15) {
    const arm = {
      12: 'M11 3h6v8h-6z',
      13: 'M11 17h6v8h-6z',
      14: 'M3 11h8v6H3z',
      15: 'M17 11h8v6h-8z'
    }[button]
    body = (
      <>
        <path d="M11 3h6v8h8v6h-8v8h-6v-8H3v-6h8z" />
        <path d={arm} className="pad-arm" />
      </>
    )
  } else {
    body = (
      <>
        <circle cx="14" cy="14" r="10" className="pad-fill" />
        <path d="M14 8.5l5 4v6h-3.5v-4h-3v4H9v-6z" />
      </>
    )
  }
  return (
    <svg
      className="pad-glyph"
      data-lit={lit ? '1' : '0'}
      viewBox="0 0 28 28"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      strokeLinecap="round"
      role="img"
      aria-label={buttonName(button)}
    >
      {body}
    </svg>
  )
}
