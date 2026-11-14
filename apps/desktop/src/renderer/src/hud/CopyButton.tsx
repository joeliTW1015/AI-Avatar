import { useState } from 'react'
import { copyText } from './copy'

/** Copies `text`; says Copied for a moment */
export function CopyButton({
  text,
  label = 'Copy'
}: {
  text: string
  label?: string
}): React.JSX.Element {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="btn-quiet md-copy"
      data-done={done ? '1' : '0'}
      onClick={() =>
        void copyText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        })
      }
    >
      {done ? 'Copied' : label}
    </button>
  )
}
