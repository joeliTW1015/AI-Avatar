import { memo, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useStore, type LogItem } from '../store/store'
import { toolSummary } from './toolSummary'

type ToolItem = Extract<LogItem, { kind: 'tool' }>

const ToolCard = memo(function ToolCard({ item }: { item: ToolItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const state = item.result === undefined ? 'running' : item.isError ? 'error' : 'done'
  return (
    <div className="entry tool" data-state={state} data-nested={item.parentId ? '1' : '0'}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="tool-dot" />
        <span className="tool-name">{item.name}</span>
        <span className="tool-summary">{toolSummary(item.name, item.input)}</span>
        <span className="tool-toggle">{open ? '收合' : '展開'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div>
            <div className="label">Input</div>
            <pre>{JSON.stringify(item.input, null, 2)}</pre>
          </div>
          {item.result !== undefined && (
            <div>
              <div className="label">{item.isError ? 'Error' : 'Output'}</div>
              <pre className="result">{item.result || '（無輸出）'}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

const TextBlock = memo(function TextBlock({
  text,
  streaming
}: {
  text: string
  streaming: boolean
}) {
  return (
    <div className={`entry entry-text${streaming ? ' caret' : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  )
})

function Entry({ item }: { item: LogItem }): React.JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        <div className="entry entry-user">
          <div className="label">You</div>
          {item.text && <div className="entry-user-text">{item.text}</div>}
          {item.attachments && (
            <div className="entry-attachments">
              {item.attachments.map((a, i) =>
                a.preview ? (
                  <img key={i} className="entry-thumb" src={a.preview} alt={a.name} />
                ) : (
                  <span key={i} className="entry-file">
                    {a.kind === 'pdf' ? 'PDF' : a.kind === 'image' ? 'IMG' : 'FILE'} · {a.name}
                  </span>
                )
              )}
            </div>
          )}
        </div>
      )
    case 'text':
      return <TextBlock text={item.text} streaming={item.streaming} />
    case 'tool':
      return <ToolCard item={item} />
    case 'result':
      return (
        <div className="entry entry-result">
          {item.interrupted ? 'INTERRUPTED' : item.ok ? 'COMPLETE' : `FAILED · ${item.subtype}`} ·{' '}
          {(item.durationMs / 1000).toFixed(1)}s · ${item.costUsd.toFixed(3)}
        </div>
      )
    case 'error':
      return <div className="entry entry-error">{item.message}</div>
  }
}

export function LogPanel(): React.JSX.Element {
  const items = useStore((s) => s.items)
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items])

  return (
    <div
      className="log"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      {items.length === 0 ? (
        <div className="log-empty">
          <span className="label">No active task</span>
          <span>在下方輸入指令，開始這次工作。</span>
        </div>
      ) : (
        items.map((it) => <Entry key={it.id} item={it} />)
      )}
    </div>
  )
}
