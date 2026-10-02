import { useEffect, useState } from 'react'
import type { RewindResult, RewindTarget } from '../../../shared/types'
import { logOf, rewindTo, useStore, type LogItem } from '../store/store'
import { Decode } from './Decode'

type UserItem = Extract<LogItem, { kind: 'user' }>

const errText = (err: unknown): string =>
  String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

/**
 * Rewind to just before a user message: restore the files Claude changed since then (from the
 * CLI's checkpoints), fork the conversation there, or both. Opens with a dry run of the files.
 */
export function RewindDialog(): React.JSX.Element | null {
  const item = useStore((s) => {
    return logOf(s, s.activeTab).items.find(
      (i): i is UserItem => i.kind === 'user' && i.id === s.rewindItem
    )
  })
  if (!item?.uuid) return null
  return <RewindPanel key={item.id} item={item} />
}

function RewindPanel({ item }: { item: UserItem }): React.JSX.Element {
  const [preview, setPreview] = useState<RewindResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const close = (): void => useStore.getState().setRewindItem(null)

  useEffect(() => {
    let live = true
    window.api
      .rewind({ uuid: item.uuid!, prevUuid: item.prevUuid, what: 'code', dryRun: true })
      .then((r) => live && setPreview(r))
      .catch((err) => live && setError(errText(err)))
    return () => {
      live = false
    }
  }, [item])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const run = async (what: RewindTarget): Promise<void> => {
    setWorking(true)
    try {
      await rewindTo(item.id, what)
      close()
    } catch (err) {
      setError(errText(err))
      setWorking(false)
    }
  }

  const files = preview?.files ?? []
  const codeOk = !!preview && !preview.error && files.length > 0
  const summary = !preview
    ? 'Checking files…'
    : preview.error
      ? `Files can't be restored: ${preview.error}`
      : files.length
        ? `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${preview.insertions} −${preview.deletions}`
        : 'No file changes since this message'

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="Rewind">
      <div className="rewind">
        <header className="settings-head">
          <div>
            <div className="label settings-eyebrow">
              <Decode text="Rewind" />
            </div>
            <h1 className="settings-title">Go back to before this message</h1>
          </div>
        </header>
        <div className="rewind-body">
          <blockquote className="rewind-quote">{item.text}</blockquote>
          <div className="label">Code</div>
          <div className="rewind-summary" data-state={preview?.error ? 'error' : 'ok'}>
            {summary}
          </div>
          {files.length > 0 && (
            <ul className="rewind-files">
              {files.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          <p className="rewind-note">
            A conversation rewind forks a new conversation before this message and puts the message
            back in the input box. The original conversation stays in Sessions.
          </p>
          {error && <p className="rewind-error">{error}</p>}
        </div>
        <footer className="plan-actions rewind-foot">
          <button className="btn" onClick={close} disabled={working}>
            Cancel
          </button>
          <span className="plan-spacer" />
          <button className="btn" onClick={() => void run('code')} disabled={working || !codeOk}>
            Code only
          </button>
          <button className="btn" onClick={() => void run('conversation')} disabled={working}>
            Conversation only
          </button>
          <button
            className="btn btn-primary"
            onClick={() => void run('both')}
            disabled={working || !codeOk}
          >
            Code &amp; conversation
          </button>
        </footer>
      </div>
    </div>
  )
}
