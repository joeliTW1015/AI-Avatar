import { useEffect, useRef } from 'react'
import { useStore } from '../store/store'
import { play } from './sfx'
import { useDecode } from './useDecode'

function NoticeRow({
  kind,
  dir,
  label,
  delta
}: {
  kind: 'relationship' | 'instability'
  dir: 'up' | 'down'
  label: string
  delta?: number
}): React.JSX.Element {
  const name = useStore((s) => s.settings?.character ?? 'chloe')
  const head = useDecode(
    kind === 'relationship' ? (name || 'Chloe').toUpperCase() : 'SOFTWARE INSTABILITY',
    320
  )
  return (
    <div className="dbh-notice" data-kind={kind} data-dir={dir}>
      <span className="dbh-notice-arrow" aria-hidden="true">
        {dir === 'up' ? '▲' : '▼'}
      </span>
      <span className="dbh-notice-head">{head}</span>
      {kind === 'relationship' && (
        <span className="dbh-notice-detail">
          {label}
          {delta ? ` ${delta > 0 ? '+' : ''}${delta}` : ''}
        </span>
      )}
    </div>
  )
}

/** CHLOE ▲ / SOFTWARE INSTABILITY ▲, the way the game shows them (top right, a few seconds). */
export function DbhNotices(): React.JSX.Element {
  const notices = useStore((s) => s.notices)
  const seen = useRef(0)
  useEffect(() => {
    const last = notices.at(-1)
    if (!last || last.id <= seen.current) return
    seen.current = last.id
    play(last.dir === 'up' ? 'objective' : 'warn')
  }, [notices])
  return (
    <div className="dbh-notices" aria-live="polite">
      {notices.map((n) => (
        <NoticeRow key={n.id} kind={n.kind} dir={n.dir} label={n.label} delta={n.delta} />
      ))}
    </div>
  )
}
