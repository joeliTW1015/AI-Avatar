import type { MusicAction } from '../../../shared/types'
import { useStore } from '../store/store'
import { errText } from './tabs'

const ICONS: Record<string, string> = {
  play: 'M5 3.5v9l7.5-4.5z',
  pause: 'M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z',
  previous: 'M4 3.5h1.6v9H4zM13 3.5v9L6.3 8z',
  next: 'M10.4 3.5H12v9h-1.6zM3 3.5v9L9.7 8z',
  replay: 'M8 3a5 5 0 1 1-4.6 3.1l1.4.6A3.5 3.5 0 1 0 8 4.5V6.5L4.8 3.8 8 1z',
  shuffle:
    'M2 4.5h2.6l5 7H12v-1.6l2.5 2.3L12 14.5v-1.5H8.8l-5-7H2zM12 2v1.5H8.8L7.4 5.5 6.5 4.3 8 2.5h4V1l2.5 2.3L12 5.6zM2 11.5h1.8l1.4-2 .9 1.2L4.6 13H2z',
  order: 'M2 4h9v1.5H2zM2 7.3h9v1.5H2zM2 10.5h6V12H2zM12 8.5v5l3-2.5z'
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
        <button className="music-btn music-start" onClick={start} title="Play the music library">
          <Icon name="play" />
          {!compact && <span className="label">Music</span>}
        </button>
      </div>
    )

  const playing = !!music?.playing
  const shuffle = music?.mode === 'shuffle'
  const where = `${track.category || music?.scope || 'Library'} · ${(music?.index ?? 0) + 1}/${music?.length ?? 1}`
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
        {!compact && (
          <button className="music-btn" onClick={() => act('replay')} aria-label="Replay">
            <Icon name="replay" />
          </button>
        )}
        <button className="music-btn" onClick={() => act('next')} aria-label="Next">
          <Icon name="next" />
        </button>
        {!compact && (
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
        )}
      </span>
    </div>
  )
}
