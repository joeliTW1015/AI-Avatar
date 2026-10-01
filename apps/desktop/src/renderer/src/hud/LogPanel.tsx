import { memo, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { formatDuration } from '../../../shared/format'
import { parseChatReply } from '../../../shared/chatReply'
import { useStore, type LogItem } from '../store/store'
import { DiffView } from './DiffView'
import { diffForTool } from './diffInput'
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
        <span className="tool-toggle">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <ToolInput name={item.name} input={item.input} />
          {item.result !== undefined && (
            <div>
              <div className="label">{item.isError ? 'Error' : 'Output'}</div>
              <pre className="result">{item.result || '(no output)'}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

function ToolInput({
  name,
  input
}: {
  name: string
  input: Record<string, unknown>
}): React.JSX.Element {
  // The log has no "before" for Write (the file has changed since), so it reads as all new.
  const diffs = diffForTool(name, input)
  return diffs ? (
    <DiffView diffs={diffs} />
  ) : (
    <div>
      <div className="label">Input</div>
      <pre>{JSON.stringify(input, null, 2)}</pre>
    </div>
  )
}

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

/** Chat mode: the avatar's reply as spoken text plus its subtitle, without the emotion tag. */
const ChatReply = memo(function ChatReply({
  text,
  streaming
}: {
  text: string
  streaming: boolean
}): React.JSX.Element {
  // The light chat session asking for its tools (main upgrades it and asks again).
  if (/^\s*\[(t(o(o(ls?)?)?)?)?\]?\s*$/.test(text) && text.includes('['))
    return <div className="entry entry-result">Getting tools ready…</div>
  const segments = parseChatReply(text)
  return (
    <div className={`entry entry-chloe${streaming ? ' caret' : ''}`}>
      <div className="label">Chloe</div>
      {segments.map((sg, i) => (
        <div className="entry-chloe-seg" key={i}>
          <div className="entry-chloe-speech">{sg.speech}</div>
          {sg.subtitle && <div className="entry-chloe-sub">{sg.subtitle}</div>}
        </div>
      ))}
    </div>
  )
})

function Entry({
  item,
  chat,
  idle
}: {
  item: LogItem
  chat: boolean
  /** No turn is running (rewinding is possible) */
  idle: boolean
}): React.JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        <div className="entry entry-user">
          <div className="entry-user-head">
            <span className="label">You</span>
            {!chat && idle && item.uuid && (
              <button
                className="btn-quiet entry-rewind"
                title="Go back to before this message"
                onClick={() => useStore.getState().setRewindItem(item.id)}
              >
                Rewind
              </button>
            )}
          </div>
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
      return chat ? (
        <ChatReply text={item.text} streaming={item.streaming} />
      ) : (
        <TextBlock text={item.text} streaming={item.streaming} />
      )
    case 'tool':
      return <ToolCard item={item} />
    case 'result':
      return (
        <div className="entry entry-result">
          {item.interrupted ? 'INTERRUPTED' : item.ok ? 'COMPLETE' : `FAILED · ${item.subtype}`} ·{' '}
          {formatDuration(item.durationMs)} · ${item.costUsd.toFixed(3)}
        </div>
      )
    case 'error':
      return <div className="entry entry-error">{item.message}</div>
  }
}

export function LogPanel(): React.JSX.Element {
  const items = useStore((s) => s.items)
  const chat = useStore((s) => s.view === 'chat')
  const busy = useStore((s) => s.busy)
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
          <span className="label">{chat ? 'Conversation' : 'No active task'}</span>
          <span>
            {chat
              ? 'Say hello to Chloe. She can use tools too; files go to a scratch folder.'
              : 'Type an instruction below to start.'}
          </span>
        </div>
      ) : (
        items.map((it) => <Entry key={it.id} item={it} chat={chat} idle={!busy} />)
      )}
    </div>
  )
}
