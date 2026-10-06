import { useEffect, useMemo, useRef } from 'react'
import { useStore, type Notice } from '../store/store'
import { playClip } from './sfx'

/** A change this big (merged within 90 s) gets the game's filled double chevron */
const BIG = 3

/** The game's low-poly panel: a slanted parallelogram of four grey triangles. */
function Facets({ dark }: { dark?: boolean }): React.JSX.Element {
  return (
    <svg
      className="dbhn-facets"
      viewBox="0 0 300 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polygon points="0,0 120,0 60,100" data-f={dark ? '3' : '1'} />
      <polygon points="120,0 60,100 180,100" data-f="2" />
      <polygon points="120,0 240,0 180,100" data-f={dark ? '4' : '3'} />
      <polygon points="240,0 180,100 300,100" data-f={dark ? '3' : '2'} />
    </svg>
  )
}

/** ▲ as the game draws it: filled and doubled for a big change, then a thin outline. */
function Chevron({ dir, big }: { dir: 'up' | 'down'; big: boolean }): React.JSX.Element {
  return (
    <svg className="dbhn-chevron" data-dir={dir} data-big={big ? '1' : '0'} viewBox="0 0 40 44">
      {big && (
        <g className="dbhn-chev-solid">
          <polygon points="0,22 20,4 40,22 40,32 20,14 0,32" />
          <polygon points="0,36 20,18 40,36 40,44 20,28 0,44" />
        </g>
      )}
      <polyline className="dbhn-chev-line" points="2,30 20,13 38,30" />
    </svg>
  )
}

/** CHLOE ▲ · FRIENDLY (relationship change) */
function RelationshipNotice({ n, name }: { n: Notice; name: string }): React.JSX.Element {
  const big = Math.abs(n.delta ?? 0) >= BIG
  return (
    <div className="dbhn" data-kind="relationship" data-dir={n.dir}>
      <Facets />
      <div className="dbhn-name">
        {name}
        <Chevron dir={n.dir} big={big} />
      </div>
      <div className="dbhn-bar">
        {n.label}
        {n.delta ? (
          <span className="dbhn-delta">{`${n.delta > 0 ? '+' : ''}${n.delta}`}</span>
        ) : null}
      </div>
    </div>
  )
}

function Lock(): React.JSX.Element {
  return (
    <svg className="dbhn-lock" viewBox="0 0 16 20" aria-hidden="true">
      <path className="dbhn-lock-shackle" d="M4 9 V5.5 a4 4 0 0 1 8 0 V9" />
      <rect x="1.5" y="9" width="13" height="10" rx="1" />
    </svg>
  )
}

/** The relationship status itself changed: the game's path unlock (blue better, red worse). */
function StatusNotice({ n, name }: { n: Notice; name: string }): React.JSX.Element {
  return (
    <div className="dbhn" data-kind="status" data-dir={n.dir}>
      <Facets />
      <div className="dbhn-name">{name}</div>
      <div className="dbhn-bar">{n.label}</div>
      <div className="dbhn-path">
        <span>{n.dir === 'up' ? 'Path unlocked' : 'Path closed'}</span>
        <Lock />
      </div>
    </div>
  )
}

/** Something new she knows about the user: the status strip's look, with the lock opening. */
function MemoryNotice({ n }: { n: Notice }): React.JSX.Element {
  return (
    <div className="dbhn" data-kind="status" data-dir="up" title={n.detail}>
      <Facets />
      <div className="dbhn-name">MEMORY</div>
      <div className="dbhn-bar">New fact</div>
      <div className="dbhn-path">
        <span>{n.label}</span>
        <Lock />
      </div>
    </div>
  )
}

const GLITCH = 'SOFTWAREINSTABILITY'

/** A small seeded random (mulberry32): the same notice always scatters the same way. */
function rng(seed: number): () => number {
  let a = Math.imul(seed + 1, 2654435761)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** SOFTWARE INSTABILITY ▲ with the scattered-letter glitch behind it. */
function InstabilityNotice({ n }: { n: Notice }): React.JSX.Element {
  const letters = useMemo(() => {
    const r = rng(n.id)
    return Array.from({ length: 7 }, (_, i) => ({
      ch: GLITCH[(i * 5 + Math.floor(r() * GLITCH.length)) % GLITCH.length],
      x: 4 + i * 13 + r() * 6,
      y: r() < 0.5 ? 2 + r() * 18 : 58 + r() * 20,
      d: Math.round(r() * 3)
    }))
  }, [n.id])
  return (
    <div className="dbhn" data-kind="instability" data-dir={n.dir}>
      <div className="dbhn-sweep" />
      <Facets dark />
      <div className="dbhn-glitch" aria-hidden="true">
        {letters.map((l, i) => (
          <span key={i} style={{ left: `${l.x}%`, top: `${l.y}%` }} data-d={l.d}>
            {l.ch}
          </span>
        ))}
      </div>
      <div className="dbhn-title">
        <span className="thin">Software</span> <b>Instability</b>
        <Chevron dir={n.dir} big={false} />
      </div>
    </div>
  )
}

/** The game's relationship / instability notices, top right, a few seconds each. */
export function DbhNotices(): React.JSX.Element {
  const notices = useStore((s) => s.notices)
  const name = useStore((s) => (s.settings?.character || 'chloe').toUpperCase())
  const seen = useRef(0)
  useEffect(() => {
    const last = notices.at(-1)
    if (!last || last.id <= seen.current) return
    seen.current = last.id
    const up = last.dir === 'up'
    if (last.kind === 'instability') playClip('instability', 'glitch')
    else if (last.kind === 'memory') playClip('unlock', 'unlock')
    else if (last.kind === 'status') playClip(up ? 'path-good' : 'path-bad', up ? 'unlock' : 'warn')
    else
      playClip(
        `rel-${up ? 'up' : 'down'}-${Math.abs(last.delta ?? 0) >= BIG ? 'big' : 'small'}`,
        up ? 'objective' : 'warn'
      )
  }, [notices])
  return (
    <div className="dbh-notices" aria-live="polite">
      {notices.map((n) =>
        n.kind === 'instability' ? (
          <InstabilityNotice key={n.id} n={n} />
        ) : n.kind === 'memory' ? (
          <MemoryNotice key={n.id} n={n} />
        ) : n.kind === 'status' ? (
          <StatusNotice key={n.id} n={n} name={name} />
        ) : (
          <RelationshipNotice key={n.id} n={n} name={name} />
        )
      )}
    </div>
  )
}
