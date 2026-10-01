import { useEffect, useRef, useState } from 'react'
import type { MemoryState } from '../../../shared/types'
import { MODE_NAME } from './sessionText'

const time = (ts: number): string =>
  new Date(ts).toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/** What the avatar remembers about the user: editable facts, the digest and recent entries. */
export function MemorySection(props: {
  enabled: boolean
  onToggle: (on: boolean) => void
}): React.JSX.Element {
  const [mem, setMem] = useState<MemoryState | null>(null)
  const [facts, setFacts] = useState('')
  const [dirty, setDirtyState] = useState(false)
  // Read inside the change listener, so edits in progress aren't overwritten by updates.
  const dirtyRef = useRef(false)
  const setDirty = (d: boolean): void => {
    dirtyRef.current = d
    setDirtyState(d)
  }
  const [working, setWorking] = useState<string | null>(null)
  const [confirmAll, setConfirmAll] = useState(false)

  useEffect(() => {
    const load = (m: MemoryState): void => {
      setMem(m)
      if (!dirtyRef.current) setFacts(m.facts.join('\n'))
    }
    void window.api.memoryGet().then(load)
    return window.api.onMemoryChanged(load)
  }, [])

  const run = async (label: string, fn: () => Promise<MemoryState>): Promise<void> => {
    setWorking(label)
    try {
      const m = await fn()
      setMem(m)
      setFacts(m.facts.join('\n'))
      setDirty(false)
    } finally {
      setWorking(null)
    }
  }

  return (
    <>
      <h2 className="settings-h2">Chloe&apos;s memory</h2>
      <label className="toggle">
        <input
          type="checkbox"
          checked={props.enabled}
          onChange={(e) => props.onToggle(e.target.checked)}
        />
        <span className="toggle-track" aria-hidden="true" />
        <span>記住關於你的事，並在她說的每句話裡參考（只存在這台電腦）</span>
      </label>
      <label className="field field-wide">
        <span className="field-label">她記得的事（一行一條，最重要的放前面）</span>
        <textarea
          rows={7}
          value={facts}
          placeholder="還沒有記住任何事。和她多聊幾句，或在這裡直接寫下。"
          onChange={(e) => {
            setFacts(e.target.value)
            setDirty(true)
          }}
        />
      </label>
      <div className="settings-actions">
        <button
          className="btn btn-primary"
          disabled={!dirty || !!working}
          onClick={() => void run('save', () => window.api.memorySaveFacts(facts.split('\n')))}
        >
          儲存
        </button>
        <button
          className="btn"
          disabled={!!working}
          title="把最近的對話整理進摘要與長期記憶"
          onClick={() => void run('consolidate', () => window.api.memoryConsolidate())}
        >
          {working === 'consolidate' ? '整理中…' : '立即整理'}
        </button>
        <button
          className="btn"
          disabled={!!working || !mem?.recent.length}
          onClick={() => void run('recent', () => window.api.memoryClear('recent'))}
        >
          清除短期記憶
        </button>
        <button
          className="btn"
          data-danger="1"
          disabled={!!working}
          onClick={() => {
            if (!confirmAll) return setConfirmAll(true)
            setConfirmAll(false)
            void run('all', () => window.api.memoryClear('all'))
          }}
        >
          {confirmAll ? '再按一次全部清除' : '全部清除'}
        </button>
      </div>
      {mem?.digest && (
        <div className="field field-wide">
          <span className="field-label">最近的經過（摘要）</span>
          <p className="memory-digest">{mem.digest}</p>
        </div>
      )}
      <div className="field field-wide">
        <span className="field-label">
          最近的對話 · {mem?.recent.length ?? 0} 則（超過 30 則會自動整理）
        </span>
        <ul className="memory-recent">
          {(mem?.recent ?? [])
            .slice(-8)
            .reverse()
            .map((e) => (
              <li key={e.ts + e.text.slice(0, 8)}>
                <span className="memory-who">
                  {e.who === 'user' ? '你' : 'Chloe'} · {MODE_NAME[e.mode] ?? e.mode} · {time(e.ts)}
                </span>
                <span>{e.text}</span>
              </li>
            ))}
        </ul>
      </div>
    </>
  )
}
