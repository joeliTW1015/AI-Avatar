import { useState } from 'react'
import { useStore } from '../store/store'
import { errText } from './tabs'
import { play } from './sfx'

/** The user's own to-do list, always on the stage (top-left): add items, tick them off. Chloe
 *  comments on both; clearing the list is the mission-successful moment. */
export function TodoDock(): React.JSX.Element {
  const todos = useStore((s) => s.userTodos)
  const wantOpen = useStore((s) => s.todosOpen)
  // The briefing card lists the same items: fold the dock while it is up.
  const briefing = useStore((s) => !!s.briefing)
  const expanded = wantOpen && !briefing
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const open = todos.filter((t) => !t.doneAt)
  const done = todos.filter((t) => t.doneAt).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))

  const add = async (): Promise<void> => {
    if (!text.trim()) return
    setError(null)
    try {
      await window.api.todosAdd(text)
      setText('')
      play('tab')
    } catch (err) {
      setError(errText(err))
    }
  }

  const toggle = (id: string, wasDone: boolean): void => {
    // Ticking the last open item plays the mission result instead of the tick.
    const last = !wasDone && open.length === 1
    if (!last) play(wasDone ? 'unlisten' : 'objective')
    void window.api.todosToggle(id)
  }

  return (
    <section
      className="dbh-card todo-dock"
      data-open={expanded ? '1' : undefined}
      aria-label="To-do list"
    >
      <header className="todo-head">
        <span className="label">To-do</span>
        <span className="todo-count" data-clear={open.length ? undefined : '1'}>
          {open.length ? `${open.length} open` : 'all clear'}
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
      {expanded && (
        <div className="todo-body">
          {open.length > 0 && (
            <ul className="todo-list">
              {open.map((t) => (
                <li key={t.id}>
                  <button
                    className="todo-box"
                    role="checkbox"
                    aria-checked="false"
                    aria-label={`Done: ${t.text}`}
                    onClick={() => toggle(t.id, false)}
                  />
                  <span className="todo-text">{t.text}</span>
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
              ))}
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
              className="todo-input"
              value={text}
              maxLength={200}
              placeholder="Add a task…"
              aria-label="New task"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
            />
            <button className="todo-add-btn" disabled={!text.trim()} type="submit" title="Add">
              +
            </button>
          </form>
          {error && <div className="timer-error">{error}</div>}
          {done.length > 0 && (
            <details className="todo-done">
              <summary>
                <span className="label">Done {done.length}</span>
                <button
                  className="btn-quiet"
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.todosClearDone()
                  }}
                >
                  Clear
                </button>
              </summary>
              <ul className="todo-list" data-done="1">
                {done.map((t) => (
                  <li key={t.id}>
                    <button
                      className="todo-box"
                      role="checkbox"
                      aria-checked="true"
                      aria-label={`Not done: ${t.text}`}
                      onClick={() => toggle(t.id, true)}
                    />
                    <span className="todo-text">{t.text}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
