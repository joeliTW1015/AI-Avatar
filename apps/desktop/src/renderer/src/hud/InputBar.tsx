import { useEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, CommandInfo } from '../../../shared/types'
import { activePage, useStore } from '../store/store'
import { readingPrefix } from '../study/ask'
import { CommandPalette } from './CommandPalette'
import { filterCommands, LOCAL_COMMANDS, runLocalCommand } from './commands'
import { MicButton } from './MicButton'
import { TalkButton } from './TalkButton'

const MAX_PASTED_IMAGE = 5 * 1024 * 1024
/** Stable fallback: a fresh [] in a store selector would re-render forever. */
const NO_PINS: string[] = []

function readBlobAsAttachment(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve({
        kind: 'image',
        name: file.name || `pasted-${Date.now()}.png`,
        size: file.size,
        mediaType: file.type,
        data: url.slice(url.indexOf(',') + 1)
      })
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function InputBar(): React.JSX.Element {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const busy = useStore((s) => s.busy)
  const view = useStore((s) => activePage(s)?.mode ?? 'work')
  const autoSend = useStore((s) => s.settings?.dictation.autoSend ?? false)
  const learning = useStore((s) => s.settings?.chat.englishLearning ?? false)
  const commands = useStore((s) => s.commands)
  const pinned = useStore((s) => s.settings?.ui.pinnedCommands ?? NO_PINS)
  const ref = useRef<HTMLTextAreaElement>(null)
  const allCommands = useMemo(
    () => [
      ...LOCAL_COMMANDS,
      ...commands.filter((c) => !LOCAL_COMMANDS.some((l) => l.name === c.name))
    ],
    [commands]
  )

  // Text handed over from elsewhere (a conversation rewind puts the message back here).
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (!s.draft || s.draft === prev.draft) return
        setText(s.draft.text)
        ref.current?.focus()
      }),
    []
  )

  // Grow with the text. Empty stays one row: an empty textarea's scrollHeight counts a wrapped
  // placeholder (the long "Working…" one), which used to leave a two-row box behind.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = (): void => {
      el.style.height = 'auto'
      if (el.value) el.style.height = `${el.scrollHeight}px`
    }
    fit()
    // Re-fit when the width changes (window or panel resized, buttons appearing).
    let width = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [text])

  // The palette follows a leading "/word" until a space is typed or it is dismissed.
  const slash = /^\/(\S*)$/.exec(text)
  const paletteOpen = !!slash && dismissed !== text
  const items = paletteOpen ? filterCommands(allCommands, slash![1], pinned) : []
  const activeIndex = Math.min(active, Math.max(0, items.length - 1))

  const submit = (value: string, files: Attachment[]): void => {
    const t = value.trim()
    if (!t && !files.length) return
    setText('')
    setAttachments([])
    setActive(0)
    if (!files.length && runLocalCommand(t)) return
    // Study questions say where the reader is (slash commands go as typed).
    const st = useStore.getState()
    const page = activePage(st)
    const text =
      page?.mode === 'study' && !t.startsWith('/') ? readingPrefix(page, st.studyPos) + t : t
    void window.api.send(text, files.length ? files : undefined)
  }

  // Commands whose arguments are all optional run immediately; required ones wait for input.
  const needsArgs = (c: CommandInfo): boolean => {
    const hint = c.argumentHint.trim()
    return !!hint && !hint.startsWith('[') && !/optional/i.test(hint)
  }

  const pick = (c: CommandInfo): void => {
    if (needsArgs(c)) {
      setText(`/${c.name} `)
      ref.current?.focus()
    } else {
      submit(`/${c.name}`, attachments)
    }
  }

  const togglePin = (name: string): void => {
    const next = pinned.includes(name) ? pinned.filter((n) => n !== name) : [...pinned, name]
    void window.api.updateSettings({ ui: { pinnedCommands: next } })
  }

  const addFiles = async (files: File[]): Promise<void> => {
    const loaded: Attachment[] = []
    for (const f of files) {
      const path = window.api.getPathForFile(f)
      if (path) loaded.push(await window.api.readAttachment(path))
      else if (f.type.startsWith('image/') && f.size <= MAX_PASTED_IMAGE)
        loaded.push(await readBlobAsAttachment(f))
    }
    if (loaded.length) setAttachments((a) => [...a, ...loaded])
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (paletteOpen && items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        setActive((activeIndex + d + items.length) % items.length)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        pick(items[activeIndex])
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        setText(`/${items[activeIndex].name} `)
        return
      }
    }
    if (paletteOpen && e.key === 'Escape') {
      e.preventDefault()
      e.nativeEvent.stopPropagation() // don't also interrupt Claude
      setDismissed(text)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit(text, attachments)
    }
  }

  const canSend = !!text.trim() || attachments.length > 0
  const pinnedCommands = pinned.map(
    (name) => commands.find((c) => c.name === name) ?? { name, description: '', argumentHint: '' }
  )

  return (
    <div
      className="input-bar"
      data-dragging={dragging ? '1' : '0'}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void addFiles([...e.dataTransfer.files])
      }}
    >
      {view === 'chat' && (
        <div className="quick-commands">
          <button
            className="quick-command learning-toggle"
            data-on={learning ? '1' : '0'}
            aria-pressed={learning}
            title="Dictation is kept as you said it, and Chloe corrects your grammar and word choice"
            onClick={() => void window.api.updateSettings({ chat: { englishLearning: !learning } })}
          >
            英文學習模式 English Learning Mode · {learning ? 'ON' : 'OFF'}
          </button>
        </div>
      )}
      {pinnedCommands.length > 0 && (
        <div className="quick-commands" aria-label="Pinned commands">
          {pinnedCommands.map((c) => (
            <button
              key={c.name}
              className="quick-command"
              title={c.description || `/${c.name}`}
              disabled={busy}
              onClick={() => submit(`/${c.name}`, attachments)}
            >
              /{c.name}
            </button>
          ))}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="attachments">
          {attachments.map((a, i) => (
            <div className="attachment" key={`${a.name}-${i}`} data-kind={a.kind}>
              {a.kind === 'image' && a.data ? (
                <img src={`data:${a.mediaType};base64,${a.data}`} alt="" />
              ) : (
                <span className="attachment-kind">{a.kind === 'pdf' ? 'PDF' : 'FILE'}</span>
              )}
              <span className="attachment-name" title={a.path ?? a.name}>
                {a.name}
              </span>
              <button
                className="attachment-remove"
                aria-label={`Remove ${a.name}`}
                onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="input-shell">
        {paletteOpen && (
          <CommandPalette
            items={items}
            active={activeIndex}
            pinned={pinned}
            onPick={pick}
            onHover={setActive}
            onTogglePin={togglePin}
          />
        )}
        <div className="input-tools">
          <button
            className="tool-btn"
            title="Slash commands"
            onClick={() => {
              setText('/')
              setDismissed(null)
              ref.current?.focus()
            }}
          >
            /
          </button>
          <button
            className="tool-btn"
            title="Attach files or images (or drop / paste them)"
            onClick={async () => {
              const picked = await window.api.pickAttachments()
              if (picked.length) setAttachments((a) => [...a, ...picked])
            }}
          >
            +
          </button>
          <MicButton
            onText={(t) => {
              const next = text.trim() ? `${text.trimEnd()} ${t}` : t
              if (autoSend) submit(next, attachments)
              else {
                setText(next)
                ref.current?.focus()
              }
            }}
          />
          <TalkButton />
        </div>
        <textarea
          ref={ref}
          rows={1}
          value={text}
          autoFocus
          placeholder={
            view === 'chat'
              ? busy
                ? 'Chloe is replying…'
                : 'Talk to Chloe'
              : view === 'study'
                ? busy
                  ? 'Explaining…'
                  : 'Ask about the document · / for commands'
                : busy
                  ? 'Working — you can type the next instruction'
                  : 'What should Claude do? Type / for commands'
          }
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const files = [...e.clipboardData.files]
            if (files.length) {
              e.preventDefault()
              void addFiles(files)
            }
          }}
        />
        {busy && !canSend ? (
          <button className="send" data-kind="stop" onClick={() => window.api.interrupt()}>
            Stop
          </button>
        ) : (
          <button className="send" onClick={() => submit(text, attachments)} disabled={!canSend}>
            Send
          </button>
        )}
      </div>
      <div className="input-hint">
        <span className="label">Enter send · / commands · Ctrl+M voice · drop or paste files</span>
        <span className="label">Esc stop</span>
      </div>
    </div>
  )
}
