import type { CommandInfo } from '../../../shared/types'

export function CommandPalette(props: {
  items: CommandInfo[]
  active: number
  pinned: string[]
  onPick: (c: CommandInfo) => void
  onHover: (i: number) => void
  onTogglePin: (name: string) => void
}): React.JSX.Element {
  return (
    <div className="palette" role="listbox" aria-label="Slash commands">
      <div className="palette-head label">Commands · ↑↓ choose · Enter run · Esc close</div>
      {props.items.length === 0 && <div className="palette-empty">No matching commands</div>}
      <div className="palette-list">
        {props.items.map((c, i) => {
          const pinned = props.pinned.includes(c.name)
          return (
            <div
              key={c.name}
              role="option"
              aria-selected={i === props.active}
              className="palette-item"
              onMouseEnter={() => props.onHover(i)}
              onMouseDown={(e) => {
                e.preventDefault() // keep focus in the textarea
                props.onPick(c)
              }}
            >
              <span className="palette-name">
                /{c.name}
                {c.argumentHint && <span className="palette-arg"> {c.argumentHint}</span>}
              </span>
              <span className="palette-desc">{c.description}</span>
              <button
                className="palette-pin"
                data-on={pinned ? '1' : '0'}
                title={pinned ? 'Unpin' : 'Pin as a quick command'}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  props.onTogglePin(c.name)
                }}
              >
                {pinned ? '★' : '☆'}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
