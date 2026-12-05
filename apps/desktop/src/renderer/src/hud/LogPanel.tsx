import { memo, useEffect, useRef, useState } from 'react'
import { formatDuration } from '../../../shared/format'
import { parseChatReply, splitChatReply } from '../../../shared/chatReply'
import { activePage, useStore, type LogItem } from '../store/store'
import { CyberLifeLogo } from './CyberLifeLogo'
import { DiffView } from './DiffView'
import { diffForTool } from './diffInput'
import { toolLabel, toolSummary } from './toolSummary'
import { errText } from './tabs'
import { Markdown } from './Markdown'
import { stampText } from './timeText'

type ToolItem = Extract<LogItem, { kind: 'tool' }>

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

/** The file a finished write landed in, when it is inside the page's own folder */
function madeFile(item: ToolItem, folder: string | null): string | null {
  if (!folder || !WRITE_TOOLS.has(item.name) || item.result === undefined || item.isError)
    return null
  const p = item.input.file_path ?? item.input.notebook_path
  return typeof p === 'string' && p.startsWith(folder.replace(/\/?$/, '/')) ? p : null
}

/** A file Chloe (or the tutor) made: open it, or save a copy somewhere else. */
function FileCard({ path, folder }: { path: string; folder: string }): React.JSX.Element {
  const [saved, setSaved] = useState<string | null>(null)
  const name = path.slice(folder.replace(/\/?$/, '/').length)
  const fail = (err: unknown): void =>
    useStore.getState().pushToast({ label: 'FILE', detail: errText(err), tone: 'warn' })
  return (
    <div className="entry file-card">
      <span className="file-card-icon" aria-hidden="true">
        {name.split('.').pop()?.slice(0, 4).toUpperCase() || 'FILE'}
      </span>
      <span className="file-card-name" title={path}>
        {name}
        {saved && <span className="file-card-saved">Saved to {saved}</span>}
      </span>
      <button
        className="btn-quiet"
        onClick={() => void window.api.openSessionFile(path).catch(fail)}
      >
        Open
      </button>
      <button
        className="btn"
        onClick={() =>
          void window.api
            .saveSessionFileAs(path)
            .then((to) => to && setSaved(to))
            .catch(fail)
        }
      >
        Save as…
      </button>
    </div>
  )
}

const ToolCard = memo(function ToolCard({ item }: { item: ToolItem }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const state = item.result === undefined ? 'running' : item.isError ? 'error' : 'done'
  return (
    <div className="entry tool" data-state={state} data-nested={item.parentId ? '1' : '0'}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="tool-dot" />
        <span className="tool-name">{toolLabel(item.name)}</span>
        <span className="tool-summary">{toolSummary(item.name, item.input)}</span>
        <span className="tool-toggle">{open ? 'Hide' : 'Show'}</span>
      </button>
      {item.images?.map((src, i) => (
        <img key={i} className="tool-image" src={src} alt="What Claude looked at" />
      ))}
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

/** When a message was sent, shown while the pointer is over it (nothing for unknown times) */
function EntryTime({ at }: { at: number }): React.JSX.Element | null {
  if (!at) return null
  return (
    <time
      className="entry-time"
      dateTime={new Date(at).toISOString()}
      title={new Date(at).toLocaleString()}
    >
      {stampText(at)}
    </time>
  )
}

const TextBlock = memo(function TextBlock({
  text,
  streaming,
  at
}: {
  text: string
  streaming: boolean
  at: number
}) {
  return (
    <div className={`entry entry-text${streaming ? ' caret' : ''}`}>
      <EntryTime at={at} />
      <Markdown text={text} />
    </div>
  )
})

/** Chat mode: the avatar's reply as spoken text plus its subtitle, without the emotion tag. */
const ChatReply = memo(function ChatReply({
  text,
  streaming,
  by,
  at
}: {
  text: string
  streaming: boolean
  /** The character who wrote it (older replies: unknown, shown as the current one) */
  by?: string
  at: number
}): React.JSX.Element {
  const current = useStore((s) => s.characterName)
  const who = by ?? current
  // The light chat session asking for its tools (main upgrades it and asks again).
  if (/^\s*\[(t(o(o(ls?)?)?)?)?\]?\s*$/.test(text) && text.includes('['))
    return <div className="entry entry-result">Getting tools ready…</div>
  const segments = parseChatReply(text)
  const { written } = splitChatReply(text)
  return (
    <div className={`entry entry-chloe${streaming ? ' caret' : ''}`}>
      <div className="entry-head">
        <span className="label">{who}</span>
        <EntryTime at={at} />
      </div>
      {segments.map((sg, i) => (
        <div className="entry-chloe-seg" key={i}>
          <div className="entry-chloe-speech">{sg.speech}</div>
          {sg.subtitle && <div className="entry-chloe-sub">{sg.subtitle}</div>}
        </div>
      ))}
      {/* Commands, code, tables and math: shown as written, never spoken or translated */}
      {written && (
        <div className="entry-text entry-chloe-written">
          <Markdown text={written} />
        </div>
      )}
    </div>
  )
})

function Entry({
  item,
  chat,
  idle,
  folder
}: {
  item: LogItem
  chat: boolean
  /** No turn is running (rewinding is possible) */
  idle: boolean
  /** Chat / study pages: their own folder (files made there get a card) */
  folder: string | null
}): React.JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        <div className="entry entry-user">
          <div className="entry-user-head">
            <span className="label">{item.remote ? 'You · Claude app' : 'You'}</span>
            <EntryTime at={item.at} />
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
        <ChatReply text={item.text} streaming={item.streaming} by={item.by} at={item.at} />
      ) : (
        <TextBlock text={item.text} streaming={item.streaming} at={item.at} />
      )
    case 'tool': {
      const file = madeFile(item, folder)
      return file && folder ? (
        <>
          <ToolCard item={item} />
          <FileCard path={file} folder={folder} />
        </>
      ) : (
        <ToolCard item={item} />
      )
    }
    case 'result':
      return <ResultLine item={item} />
    case 'error':
      return <div className="entry entry-error">{item.message}</div>
    case 'limit':
      return <LimitCard item={item} />
  }
}

/** A usage limit stopped the turn: wait for the reset, optionally continuing by itself. */
function LimitCard({ item }: { item: Extract<LogItem, { kind: 'limit' }> }): React.JSX.Element {
  const reset = item.resetsAt ? new Date(item.resetsAt) : null
  const when = reset
    ? reset.toLocaleString([], {
        ...(reset.toDateString() === new Date().toDateString() ? {} : { weekday: 'short' }),
        hour: '2-digit',
        minute: '2-digit'
      })
    : null
  const name =
    item.window === 'five_hour' ? '5-hour' : item.window === 'seven_day' ? 'Weekly' : 'Plan'
  return (
    <div className="entry entry-limit">
      <span className="label">{name} usage limit reached</span>
      <span className="entry-limit-text">
        {when ? `Usage returns around ${when}.` : 'Usage returns after the window resets.'}
      </span>
      <button
        className={item.auto ? 'btn' : 'btn btn-primary'}
        onClick={() => useStore.getState().setLimitAuto(item.id, !item.auto)}
      >
        {item.auto
          ? 'Continuing when usage returns — cancel'
          : 'Continue automatically when usage returns'}
      </button>
    </div>
  )
}

const kTokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

/** End of a turn: outcome, time, cost and context size; an expensive turn is marked amber. */
function ResultLine({ item }: { item: Extract<LogItem, { kind: 'result' }> }): React.JSX.Element {
  const limit = useStore((s) => s.settings?.budget.expensiveTurnUsd ?? 0)
  const pricey = limit > 0 && item.costUsd >= limit
  return (
    <div
      className="entry entry-result"
      data-pricey={pricey ? '1' : undefined}
      title={pricey ? `More than $${limit} for one turn` : undefined}
    >
      {item.interrupted ? 'INTERRUPTED' : item.ok ? 'COMPLETE' : `FAILED · ${item.subtype}`} ·{' '}
      {formatDuration(item.durationMs)} · ${item.costUsd.toFixed(3)}
      {item.contextUsed !== undefined && ` · ctx ${kTokens(item.contextUsed)}`}
    </div>
  )
}

export function LogPanel(): React.JSX.Element {
  const items = useStore((s) => s.items)
  const chat = useStore((s) => activePage(s)?.mode === 'chat')
  const who = useStore((s) => s.characterName)
  // Only Claude Code work pages rewind (file checkpoints and forks belong to project work).
  const work = useStore((s) => {
    const p = activePage(s)
    return (p?.mode ?? 'work') === 'work' && (p?.backend ?? 'claude') === 'claude'
  })
  const busy = useStore((s) => s.busy)
  const folder = useStore((s) => {
    const p = activePage(s)
    return p && p.mode !== 'work' ? p.cwd : null
  })
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const toBottom = (): void => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }
  useEffect(() => {
    if (stick.current) toBottom()
  }, [items])

  // Coming back to a page starts at the latest message, whatever the last page's scroll said.
  const pageId = useStore((s) => s.activeTab)
  useEffect(() => {
    stick.current = true
    toBottom()
  }, [pageId])

  // Rendered Markdown, code highlighting and images settle after the entries mount, growing the
  // log below the view: while following, keep following.
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => stick.current && toBottom())
    const watch = (): void => {
      ro.disconnect()
      for (const child of el.children) ro.observe(child)
    }
    watch()
    const mo = new MutationObserver(watch)
    mo.observe(el, { childList: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [])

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
          <CyberLifeLogo variant="mark" className="log-empty-mark" />
          <span className="label">{chat ? 'Conversation' : 'No active task'}</span>
          <span>
            {chat
              ? `Say hello to ${who}. They look things up and can make files; they go to this chat’s folder.`
              : 'Type an instruction below to start.'}
          </span>
        </div>
      ) : (
        items.map((it) => (
          <Entry key={it.id} item={it} chat={chat} idle={!busy && work} folder={folder} />
        ))
      )}
    </div>
  )
}
