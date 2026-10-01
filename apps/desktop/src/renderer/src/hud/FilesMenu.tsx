import { useEffect, useRef, useState } from 'react'
import type { SessionFile } from '../../../shared/types'
import { useStore } from '../store/store'
import { ago } from './sessionText'
import { errText } from './tabs'

const size = (n: number): string =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(0)} KB`
      : `${(n / 1048576).toFixed(1)} MB`

/** The files in a chat / study page's folder: open one, or save a copy elsewhere. */
export function FilesMenu({ page }: { page: string }): React.JSX.Element {
  const [files, setFiles] = useState<SessionFile[] | null>(null)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // A finished turn may have made new files.
  const turns = useStore((s) => s.items.filter((i) => i.kind === 'result').length)

  useEffect(() => {
    void window.api.listSessionFiles(page).then(setFiles)
  }, [page, turns, open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  const fail = (err: unknown): void =>
    useStore.getState().pushToast({ label: 'FILE', detail: errText(err), tone: 'warn' })

  return (
    <div className="files-menu" ref={box}>
      <button
        className="btn-quiet"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title="Files made in this session"
      >
        Files <span className="files-count">{files?.length ?? 0}</span>
      </button>
      {open && (
        <div className="files-pop" role="menu">
          <div className="label files-pop-head">Files in this session</div>
          {!files?.length && <div className="files-empty">Nothing yet.</div>}
          {files?.map((f) => (
            <div className="files-row" key={f.path}>
              <span className="files-name" title={f.path}>
                {f.name}
              </span>
              <span className="files-meta">
                {size(f.size)} · {ago(f.mtime)}
              </span>
              <button
                className="btn-quiet"
                onClick={() => void window.api.openSessionFile(f.path).catch(fail)}
              >
                Open
              </button>
              <button
                className="btn-quiet"
                onClick={() => void window.api.saveSessionFileAs(f.path).catch(fail)}
              >
                Save as…
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
