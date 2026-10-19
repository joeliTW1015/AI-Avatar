import { useRef, useState } from 'react'
import { useStore } from '../store/store'
import type { TodoEntry } from '../../../shared/types'
import { errText } from './tabs'
import { play } from './sfx'
import { MicButton } from './MicButton'

/** The pointer must travel this far before a press becomes a drag (a click stays a click) */
const DRAG_PX = 4
/** How near the list's edge the pointer scrolls it, and how fast (px per frame) */
const EDGE_PX = 28
const SCROLL_PX = 7
/** The dragged row eases into its slot for this long before the new order is saved */
const SETTLE_MS = 160
/** More tasks than this and the progress strip is one bar instead of one segment per task */
const MAX_SEGMENTS = 24

const pad = (n: number): string => String(n).padStart(2, '0')

/** What a drag in progress looks like: the row follows the pointer by `dy`, the rows it passes
 *  make room (`to` = the place it would land) */
interface Drag {
  id: string
  from: number
  to: number
  dy: number
  /** Its own height: how far the rows it passes move */
  h: number
  settling: boolean
}

/** Row geometry measured when the drag starts (list coordinates, so scrolling does not matter;
 *  unrounded, so the row lands on the exact pixel) */
interface Geo {
  ids: string[]
  tops: number[]
  heights: number[]
  y0: number
  scroll0: number
}

/**
 * The user's own to-do list, always on the stage (top-left): add items (typed or dictated), tick
 * them off, drag any row (finished ones too) to reorder. Chloe comments on adding and finishing;
 * clearing the list is the mission-successful moment. Finished tasks stay on the list, struck
 * through, until they are cleared (or 14 days pass).
 */
export function TodoDock(): React.JSX.Element {
  const todos = useStore((s) => s.userTodos)
  const wantOpen = useStore((s) => s.todosOpen)
  const autoSend = useStore((s) => s.settings?.dictation.autoSend ?? false)
  // The briefing card lists the same items: fold the dock while it is up.
  const briefing = useStore((s) => !!s.briefing)
  const expanded = wantOpen && !briefing
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const rowEls = useRef(new Map<string, HTMLLIElement>())

  // The order the user just made, shown until the saved list arrives (it is for `base` only)
  const [local, setLocal] = useState<{ base: TodoEntry[]; ids: string[] } | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // Double-click a task to reword it in place
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const skipBlur = useRef(false)
  const [fresh, setFresh] = useState<{ id: string; kind: 'added' | 'done' } | null>(null)
  const press = useRef<{ id: string; pointerId: number; x: number; y: number } | null>(null)
  const geo = useRef<Geo | null>(null)
  const lastY = useRef(0)
  const raf = useRef(0)

  const byId = new Map(todos.map((t) => [t.id, t]))
  const rows = local && local.base === todos ? local.ids.flatMap((id) => byId.get(id) ?? []) : todos
  const open = todos.filter((t) => !t.doneAt)
  const doneCount = todos.length - open.length

  const flash = (id: string, kind: 'added' | 'done'): void => {
    setFresh({ id, kind })
    setTimeout(() => setFresh((f) => (f?.id === id ? null : f)), 900)
  }

  const add = async (value = text): Promise<void> => {
    if (!value.trim()) return
    setError(null)
    try {
      const item = await window.api.todosAdd(value)
      setText('')
      flash(item.id, 'added')
      play('tab')
    } catch (err) {
      setError(errText(err))
    }
  }

  const finishEdit = async (save: boolean): Promise<void> => {
    const e = editing
    setEditing(null)
    if (!save || !e) return
    const was = todos.find((t) => t.id === e.id)?.text
    if (!e.value.trim() || e.value.trim() === was) return
    setError(null)
    try {
      await window.api.todosRename(e.id, e.value)
      play('tab')
    } catch (err) {
      setError(errText(err))
    }
  }

  const toggle = (id: string, wasDone: boolean): void => {
    // Ticking the last open item plays the mission result instead of the tick.
    const last = !wasDone && open.length === 1
    if (!last) play(wasDone ? 'unlisten' : 'objective')
    if (!wasDone) flash(id, 'done')
    void window.api.todosToggle(id)
  }

  /** Save a new order (shown at once; the saved list replaces it when it arrives) */
  const commit = (ids: string[]): void => {
    if (ids.every((id, i) => id === rows[i]?.id)) return
    setLocal({ base: todos, ids })
    play('drop')
    void window.api.todosReorder(ids)
  }

  /** Alt+↑ / Alt+↓ on a row moves it one place */
  const nudge = (e: React.KeyboardEvent, i: number): void => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const j = e.key === 'ArrowUp' ? i - 1 : i + 1
    if (j < 0 || j >= rows.length) return
    const ids = rows.map((t) => t.id)
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    commit(ids)
  }

  /** Where the dragged row is now, and which place it would land in */
  const track = (): void => {
    const g = geo.current
    const list = listRef.current
    const p = press.current
    if (!g || !list || !p) return
    const from = g.ids.indexOf(p.id)
    const last = g.ids.length - 1
    // The row stays inside the list (a row dragged past the end would stretch the scroll area)
    const min = g.tops[0] - g.tops[from]
    const max = g.tops[last] + g.heights[last] - g.tops[from] - g.heights[from]
    const dy = Math.min(max, Math.max(min, lastY.current - g.y0 + list.scrollTop - g.scroll0))
    // A row makes room once the dragged row's leading edge crosses its middle, so pushed to
    // either end it always takes the first or last place (whatever the rows' heights)
    const top = g.tops[from] + dy
    const bottom = top + g.heights[from]
    let to = 0
    g.ids.forEach((_, j) => {
      const mid = g.tops[j] + g.heights[j] / 2
      if (j < from ? mid <= top : j > from && mid < bottom) to++
    })
    setDrag((d) => (d && !d.settling ? { ...d, dy, to } : d))
  }

  /** While the pointer rests near an edge of the list, it scrolls */
  const edgeScroll = (): void => {
    const list = listRef.current
    if (list && press.current) {
      const r = list.getBoundingClientRect()
      const y = lastY.current
      if (y < r.top + EDGE_PX) list.scrollTop -= SCROLL_PX
      else if (y > r.bottom - EDGE_PX) list.scrollTop += SCROLL_PX
      track()
      raf.current = requestAnimationFrame(edgeScroll)
    }
  }

  const onDown = (e: React.PointerEvent<HTMLLIElement>, id: string): void => {
    if (
      e.button !== 0 ||
      rows.length < 2 ||
      (e.target as Element).closest('button, input, textarea')
    )
      return
    press.current = { id, pointerId: e.pointerId, x: e.clientX, y: e.clientY }
    lastY.current = e.clientY
  }

  const onMove = (e: React.PointerEvent<HTMLLIElement>): void => {
    const p = press.current
    if (!p || p.pointerId !== e.pointerId) return
    lastY.current = e.clientY
    if (!geo.current) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_PX) return
      const list = listRef.current
      const ids = rows.map((t) => t.id)
      const els = ids.map((x) => rowEls.current.get(x))
      if (!list || els.some((el) => !el)) return
      const listTop = list.getBoundingClientRect().top - list.scrollTop
      const rects = els.map((el) => el!.getBoundingClientRect())
      geo.current = {
        ids,
        tops: rects.map((r) => r.top - listTop),
        heights: rects.map((r) => r.height),
        y0: p.y,
        scroll0: list.scrollTop
      }
      e.currentTarget.setPointerCapture(e.pointerId)
      const from = ids.indexOf(p.id)
      play('pick')
      setDrag({ id: p.id, from, to: from, dy: 0, h: geo.current.heights[from], settling: false })
      raf.current = requestAnimationFrame(edgeScroll)
    }
    track()
  }

  const onUp = (e: React.PointerEvent<HTMLLIElement>): void => {
    const p = press.current
    if (!p || p.pointerId !== e.pointerId) return
    const g = geo.current
    press.current = null
    geo.current = null
    cancelAnimationFrame(raf.current)
    if (!g || !drag) return
    // Ease into the slot, then save: the row lands exactly where the list will put it
    const { from, to } = drag
    const landTop = from < to ? g.tops[to] + g.heights[to] - g.heights[from] : g.tops[to]
    setDrag({ ...drag, dy: landTop - g.tops[from], settling: true })
    const ids = g.ids.filter((x) => x !== p.id)
    ids.splice(to, 0, p.id)
    setTimeout(() => {
      commit(ids)
      setDrag(null)
    }, SETTLE_MS)
  }

  /** How far row `i` is pushed to make room for the dragged one */
  const shift = (i: number): number => {
    if (!drag) return 0
    if (i === drag.from) return drag.dy
    if (drag.from < drag.to && i > drag.from && i <= drag.to) return -drag.h
    if (drag.from > drag.to && i >= drag.to && i < drag.from) return drag.h
    return 0
  }

  /** The place row `i` shows while a drag is in progress: the number it will have once dropped */
  const place = (i: number): number => {
    if (!drag) return i
    if (i === drag.from) return drag.to
    return i + Math.sign(shift(i))
  }

  const status = todos.length === 0 ? 'EMPTY' : open.length === 0 ? 'ALL CLEAR' : null

  return (
    <section
      className="dbh-card todo-dock"
      data-open={expanded ? '1' : undefined}
      aria-label="To-do list"
    >
      <header className="todo-head">
        <span className="todo-glyph" aria-hidden="true" />
        <span className="label">To-do</span>
        <span
          className="todo-count"
          data-clear={status ? (todos.length ? 'done' : 'empty') : undefined}
          title={`${open.length} open, ${doneCount} done`}
        >
          {status ?? (
            <>
              <b>{pad(doneCount)}</b>/{pad(todos.length)}
            </>
          )}
        </span>
        {!briefing && (
          <button
            className="todo-fold"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse to-do list' : 'Expand to-do list'}
            title={expanded ? 'Collapse' : 'Expand'}
            onClick={() => useStore.getState().setTodosOpen(!wantOpen)}
          >
            <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
              <path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </button>
        )}
      </header>
      {todos.length > 0 && (
        <div className="todo-progress" aria-hidden="true">
          {todos.length <= MAX_SEGMENTS ? (
            // Finished first: the strip fills from the left however the list is ordered
            todos.map((_, i) => <span key={i} data-on={i < doneCount ? '1' : undefined} />)
          ) : (
            <span className="todo-bar" style={{ width: `${(doneCount / todos.length) * 100}%` }} />
          )}
        </div>
      )}
      {expanded && (
        <div className="todo-body">
          {rows.length > 0 && (
            <ul className="todo-list" ref={listRef} data-sorting={drag ? '1' : undefined}>
              {rows.map((t, i) => {
                const dy = shift(i)
                return (
                  <li
                    key={t.id}
                    ref={(el) => {
                      if (el) rowEls.current.set(t.id, el)
                      else rowEls.current.delete(t.id)
                    }}
                    data-done={t.doneAt ? '1' : undefined}
                    data-fresh={fresh?.id === t.id ? fresh.kind : undefined}
                    data-sortable={rows.length > 1 ? '1' : undefined}
                    data-dragging={
                      drag?.id === t.id ? (drag.settling ? 'settling' : '1') : undefined
                    }
                    style={dy ? { transform: `translateY(${dy}px)` } : undefined}
                    onPointerDown={(e) => onDown(e, t.id)}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                  >
                    <span className="todo-idx" aria-hidden="true">
                      <span className="todo-no">{pad(place(i) + 1)}</span>
                      <svg className="todo-grip" viewBox="0 0 8 12" width="8" height="12">
                        <path
                          d="M1 1h2M5 1h2M1 4h2M5 4h2M1 7h2M5 7h2M1 10h2M5 10h2"
                          stroke="currentColor"
                          strokeWidth="1.4"
                        />
                      </svg>
                    </span>
                    <button
                      className="todo-box"
                      role="checkbox"
                      aria-checked={!!t.doneAt}
                      aria-label={`${t.doneAt ? 'Not done' : 'Done'}: ${t.text}`}
                      title="Alt+↑ / Alt+↓ or drag to reorder"
                      onClick={() => toggle(t.id, !!t.doneAt)}
                      onKeyDown={(e) => nudge(e, i)}
                    />
                    {editing?.id === t.id ? (
                      <textarea
                        className="todo-edit"
                        value={editing.value}
                        maxLength={200}
                        rows={1}
                        autoFocus
                        aria-label="Task name"
                        onFocus={(e) => {
                          skipBlur.current = false
                          e.currentTarget.select()
                        }}
                        // A task is one line: pasted line breaks become spaces
                        onChange={(e) =>
                          setEditing({ id: t.id, value: e.target.value.replace(/\s*\n\s*/g, ' ') })
                        }
                        onBlur={() => {
                          if (skipBlur.current) skipBlur.current = false
                          else void finishEdit(true)
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.key === 'Enter' || e.key === 'Escape') {
                            e.preventDefault()
                            skipBlur.current = true
                            void finishEdit(e.key === 'Enter')
                          }
                        }}
                      />
                    ) : (
                      <span
                        className="todo-text"
                        title="Double-click to rename"
                        onDoubleClick={() => setEditing({ id: t.id, value: t.text })}
                      >
                        {t.text}
                      </span>
                    )}
                    <button
                      className="float-x"
                      title="Remove"
                      onClick={() => {
                        play('close')
                        void window.api.todosRemove(t.id)
                      }}
                    >
                      ×
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {todos.length === 0 && <div className="todo-empty">Nothing on the list yet.</div>}
          <form
            className="todo-add"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <input
              ref={inputRef}
              className="todo-input"
              value={text}
              maxLength={200}
              placeholder="Add a task…"
              aria-label="New task"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
            />
            <MicButton
              shortcut={false}
              onText={(t) => {
                // Dictation ends a sentence with a full stop: not part of a task
                const spoken = t.replace(/[.。!！\s]+$/, '')
                const next = text.trim() ? `${text.trimEnd()} ${spoken}` : spoken
                if (autoSend) void add(next)
                else {
                  setText(next)
                  inputRef.current?.focus()
                }
              }}
            />
            <button className="todo-add-btn" disabled={!text.trim()} type="submit" title="Add">
              +
            </button>
          </form>
          {error && <div className="timer-error">{error}</div>}
          {doneCount > 0 && (
            <button className="todo-clear" onClick={() => void window.api.todosClearDone()}>
              Clear {doneCount} done
            </button>
          )}
        </div>
      )}
    </section>
  )
}
