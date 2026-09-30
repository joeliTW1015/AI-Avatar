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
    <div className="palette" role="listbox" aria-label="斜線指令">
      <div className="palette-head label">Commands · ↑↓ 選擇 · Enter 執行 · Esc 關閉</div>
      {props.items.length === 0 && <div className="palette-empty">沒有符合的指令</div>}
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
                title={pinned ? '取消釘選' : '釘選為快捷鍵'}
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
