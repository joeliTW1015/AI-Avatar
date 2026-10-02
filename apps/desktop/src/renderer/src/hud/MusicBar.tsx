import { useCallback, useRef, useState } from 'react'
import type { MusicAction } from '../../../shared/types'
import { useStore } from '../store/store'
import { errText } from './tabs'
import { MusicPicker } from './MusicPicker'
import { hasPlayer, seek, useMusicClock } from './musicClock'

const ICONS: Record<string, string> = {
  play: 'M5 3.5v9l7.5-4.5z',
  pause: 'M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z',
  previous: 'M4 3.5h1.6v9H4zM13 3.5v9L6.3 8z',
  next: 'M10.4 3.5H12v9h-1.6zM3 3.5v9L9.7 8z',
  replay: 'M8 3a5 5 0 1 1-4.6 3.1l1.4.6A3.5 3.5 0 1 0 8 4.5V6.5L4.8 3.8 8 1z',
  shuffle:
    'M2 4.5h2.6l5 7H12v-1.6l2.5 2.3L12 14.5v-1.5H8.8l-5-7H2zM12 2v1.5H8.8L7.4 5.5 6.5 4.3 8 2.5h4V1l2.5 2.3L12 5.6zM2 11.5h1.8l1.4-2 .9 1.2L4.6 13H2z',
  order: 'M2 4h9v1.5H2zM2 7.3h9v1.5H2zM2 10.5h6V12H2zM12 8.5v5l3-2.5z',
  library:
    'M2 3h8v1.5H2zM2 6.3h8v1.5H2zM2 9.5h5V11H2zM13 2.5v7.2a2 2 0 1 1-1.5-1.9V2.5zM10.5 2.5H14V4h-3.5z'
}

function Icon({ name }: { name: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d={ICONS[name]} fill="currentColor" />
    </svg>
  )
}

const act = (a: MusicAction): void =>
  void window.api.musicControl(a).catch((err) => toastError(err))

function toastError(err: unknown): void {
  useStore.getState().pushToast({ label: 'MUSIC', detail: errText(err), tone: 'alert' })
}

const start = (): void => void window.api.musicPlay({}).catch((err) => toastError(err))

const clock = (s: number): string => {
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

/** Where the track is: click or drag to jump (the drag only moves the bar; letting go seeks). */
function MusicProgress(): React.JSX.Element | null {
  const { t, d } = useMusicClock()
  const [drag, setDrag] = useState<number | null>(null)
  // Pointer down and up can arrive before a re-render: the state alone would miss the drag.
  const dragging = useRef(false)
  const bar = useRef<HTMLDivElement>(null)
  if (!hasPlayer()) return null
  const at = (x: number): number => {
    const r = bar.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (x - r.left) / r.width)) * d
  }
  const shown = drag ?? t
  const pct = d ? (shown / d) * 100 : 0
  return (
    <div className="music-progress">
      <div
        ref={bar}
        className="music-track"
        role="slider"
        tabIndex={0}
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(d)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={`${clock(shown)} of ${clock(d)}`}
        data-dragging={drag !== null ? '1' : undefined}
        onPointerDown={(e) => {
          if (!d) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          setDrag(at(e.clientX))
        }}
        onPointerMove={(e) => dragging.current && setDrag(at(e.clientX))}
        onPointerUp={(e) => {
          if (!dragging.current) return
          dragging.current = false
          seek(at(e.clientX))
          setDrag(null)
        }}
        onPointerCancel={() => {
          dragging.current = false
          setDrag(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault()
            seek(t + (e.key === 'ArrowRight' ? 5 : -5))
          }
        }}
      >
        <span className="music-track-fill" style={{ width: `${pct}%` }} />
        <span className="music-track-knob" style={{ left: `${pct}%` }} />
      </div>
    </div>
  )
}

/** Replay and shuffle/in-order: kept out of the bar, shown beside the picker's search. */
function MusicExtras(): React.JSX.Element {
  const shuffle = useStore((s) => s.music?.mode === 'shuffle')
  return (
    <>
      <button
        className="music-btn"
        onClick={() => act('replay')}
        aria-label="Replay"
        title="Replay"
      >
        <Icon name="replay" />
      </button>
      <button
        className="music-btn"
        aria-pressed={shuffle}
        onClick={() =>
          void window.api
            .musicSetMode(shuffle ? 'order' : 'shuffle')
            .catch((err) => toastError(err))
        }
        aria-label={shuffle ? 'Shuffle (click for in order)' : 'In order (click for shuffle)'}
        title={shuffle ? 'Shuffle' : 'In order'}
      >
        <Icon name={shuffle ? 'shuffle' : 'order'} />
      </button>
    </>
  )
}

/** The library button and its pop-up picker */
function PickButton(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button
        className="music-btn music-pick-btn"
        aria-pressed={open}
        aria-label="Choose music"
        title="Choose music"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="library" />
      </button>
      {open && <MusicPicker onClose={close} extras={<MusicExtras />} />}
    </>
  )
}

/**
 * Now playing, with the transport buttons: on the stage (under the nav) and, compact, in the
 * pet's bar. Chloe drives the same player through her tools.
 */
export function MusicBar({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const music = useStore((s) => s.music)
  const track = music?.track

  if (!track)
    return (
      <div className={`music-bar${compact ? ' music-compact' : ''}`} data-idle="1">
        <button
          className="music-btn music-start"
          onClick={start}
          title="Play the music library"
          aria-label="Play the music library"
        >
          <Icon name="play" />
        </button>
        {!compact && <PickButton />}
      </div>
    )

  const playing = !!music?.playing
  const where = `${music?.scope || track.category || 'Library'} · ${(music?.index ?? 0) + 1}/${music?.length ?? 1}`
  return (
    <div
      className={`music-bar${compact ? ' music-compact' : ''}`}
      data-playing={playing ? '1' : undefined}
      title={`${track.title} — ${where}`}
    >
      <span className="music-eq" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {!compact && (
        <span className="music-meta">
          <span className="label">{where}</span>
          <span className="music-title">{track.title}</span>
        </span>
      )}
      <span className="music-ctl">
        {!compact && (
          <button className="music-btn" onClick={() => act('previous')} aria-label="Previous">
            <Icon name="previous" />
          </button>
        )}
        <button
          className="music-btn music-main"
          onClick={() => act(playing ? 'pause' : 'resume')}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          <Icon name={playing ? 'pause' : 'play'} />
        </button>
        <button className="music-btn" onClick={() => act('next')} aria-label="Next">
          <Icon name="next" />
        </button>
        {!compact && <PickButton />}
      </span>
      {!compact && <MusicProgress />}
    </div>
  )
}
