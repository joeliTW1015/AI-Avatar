import { useEffect, useState } from 'react'
import { useStore } from '../store/store'
import { errText } from './tabs'
import { play } from './sfx'

/** The user's own to-do list: add items, tick them off. Chloe comments on both; clearing the
 *  list is the mission-successful moment. */
export function TodoPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.todosOpen)
  return open ? <Panel /> : null
}

function Panel(): React.JSX.Element {
  const todos = useStore((s) => s.userTodos)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const close = (): void => useStore.getState().setTodosOpen(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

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
    <div className="timer-panel todo-panel" role="dialog" aria-label="To-do list">
      <header className="timer-head">
        <span className="label">To-do</span>
        <span className="todo-count">{open.length ? `${open.length} open` : 'all clear'}</span>
        <button className="float-x" onClick={close} aria-label="Close">
          ×
        </button>
      </header>
      <div className="timer-body">
        <form
          className="todo-add"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <input
            className="timer-name"
            autoFocus
            value={text}
            maxLength={200}
            placeholder="What needs doing?"
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn btn-primary" disabled={!text.trim()} type="submit">
            Add
          </button>
        </form>
        {error && <div className="timer-error">{error}</div>}
        {todos.length === 0 && <div className="todo-empty">Nothing on the list yet.</div>}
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
        {done.length > 0 && (
          <>
            <div className="todo-done-head">
              <span className="label">Done</span>
              <button className="btn-quiet" onClick={() => void window.api.todosClearDone()}>
                Clear
              </button>
            </div>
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
          </>
        )}
      </div>
    </div>
  )
}
