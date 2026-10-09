import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { useStore } from '../store/store'
import { stageRef } from '../stage/stageRef'
import { lookFor } from '../stage/scenes'
import type { Adjustable } from '../stage/backdrop'
import type { Placement } from '../stage/splat'
import { errText } from './tabs'
import {
  isSplatScene,
  sceneName,
  type BuiltinSceneId,
  type SceneId,
  type SceneView,
  type SplatSceneId
} from '../../../shared/scenes'

const UP = new THREE.Vector3(0, 1, 0)
const DEG = 180 / Math.PI
/** Drag and nudge steps (Shift: a quarter) */
const TURN_PER_PX = 0.004
const MOVE_PER_PX = 0.01
const WHEEL_M = 0.003
const PHOTO_TURN_PER_PX = 0.0004
const PHOTO_TILT_PER_PX = 0.002
const MAX_TILT = 0.6

const deg = (rad: number): string => `${Math.round((((rad * DEG) % 360) + 540) % 360) - 180}°`
const metres = (m: number): string => `${m >= 0 ? '+' : ''}${m.toFixed(2)} m`

/** Turn a scan about her (she stands at the origin): the whole placement rotates. */
function turned(p: Placement, by: number): Placement {
  const pos = new THREE.Vector3(...p.position).applyAxisAngle(UP, by)
  return { ...p, yaw: p.yaw + by, position: pos.toArray() }
}

/** Scale a scan about her, so the spot she stands on stays under her. */
function scaled(p: Placement, to: number): Placement {
  const k = to / p.scale
  return { ...p, scale: to, position: p.position.map((v) => v * k) as Placement['position'] }
}

function moved(p: Placement, [x, y, z]: [number, number, number]): Placement {
  const [px, py, pz] = p.position
  return { ...p, position: [px + x, py + y, pz + z] }
}

/** Put a change on the stage */
function showLive(a: Adjustable): void {
  const v = stageRef.viewer
  if (a.kind === 'splat') v?.setPlacement(a.placement)
  else v?.setView(a.center, a.pitch)
}

/**
 * The Adjust panel: where she stands in a 3D scan and which way she faces, or how a 360° photo
 * is turned and tilted behind her. Changes show live; Save keeps them (scene.json / settings).
 */
export function SceneAdjust(): React.JSX.Element | null {
  const id = useStore((s) => s.sceneAdjust)
  return id ? <AdjustPanel key={id} id={id} /> : null
}

function AdjustPanel({ id }: { id: SceneId }): React.JSX.Element {
  const close = (): void => useStore.getState().setSceneAdjust(null)
  const splats = useStore((s) => s.splatScenes)
  const [start, setStart] = useState<Adjustable | null>(null)
  const [now, setNow] = useState<Adjustable | null>(null)
  const [busy, setBusy] = useState(false)
  const [gaveUp, setGaveUp] = useState(false)
  const nowRef = useRef<Adjustable | null>(null)

  // Wait for the scene to finish coming in (it may have just been picked).
  useEffect(() => {
    let tries = 0
    const timer = window.setInterval(() => {
      const a = stageRef.viewer?.adjustable()
      if (a && a.id === id) {
        window.clearInterval(timer)
        setStart(a)
        setNow(a)
      } else if (++tries > 150) {
        window.clearInterval(timer)
        setGaveUp(true)
      }
    }, 100)
    return () => window.clearInterval(timer)
  }, [id])

  /** Show a change at once and remember it */
  const show = (a: Adjustable): void => {
    nowRef.current = a
    setNow(a)
    showLive(a)
  }
  const change = (f: (a: Adjustable) => Adjustable): void => {
    const a = nowRef.current
    if (a) show(f(a))
  }

  // Drags and the wheel on the stage adjust instead of moving the camera.
  useEffect(() => {
    const v = stageRef.viewer
    if (!start || !v) return
    nowRef.current = start
    const change = (f: (a: Adjustable) => Adjustable): void => {
      const a = nowRef.current
      if (!a) return
      const next = f(a)
      nowRef.current = next
      setNow(next)
      showLive(next)
    }
    v.beginAdjust({
      drag: (dx, dy, button, fine) => {
        const k = fine ? 0.25 : 1
        change((a) => {
          if (a.kind === 'photo')
            return {
              ...a,
              center: a.center - dx * PHOTO_TURN_PER_PX * k,
              pitch: Math.max(-MAX_TILT, Math.min(MAX_TILT, a.pitch + dy * PHOTO_TILT_PER_PX * k))
            }
          if (button === 0) return { ...a, placement: turned(a.placement, dx * TURN_PER_PX * k) }
          const m = MOVE_PER_PX * k
          return { ...a, placement: moved(a.placement, [dx * m, -dy * m, 0]) }
        })
      },
      wheel: (dy, fine) =>
        change((a) =>
          a.kind === 'splat'
            ? { ...a, placement: moved(a.placement, [0, 0, -dy * WHEEL_M * (fine ? 0.25 : 1)]) }
            : a
        )
    })
    return () => v.endAdjust()
  }, [start])

  const cancel = (): void => {
    if (start) show(start)
    close()
  }

  // Escape cancels (before the app's own Escape handling).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const fail = (err: unknown): void =>
    useStore.getState().pushToast({ label: 'BACKGROUND', detail: errText(err), tone: 'alert' })

  const save = async (): Promise<void> => {
    const a = nowRef.current
    if (!a) return close()
    setBusy(true)
    try {
      if (a.kind === 'splat') {
        const { flip, position, yaw, scale } = a.placement
        await window.api.scenesUpdate(id as SplatSceneId, { flip, position, yaw, scale })
        const v = stageRef.viewer
        await v?.refreshSceneLight()
        // A new picture for its card.
        const jpeg = await v?.captureThumb()
        if (jpeg)
          await window.api.scenesThumb(id as SplatSceneId, new Uint8Array(await jpeg.arrayBuffer()))
      } else {
        const base = lookFor(id)
        const views = (useStore.getState().settings?.ui.sceneViews ?? []).filter((x) => x.id !== id)
        const same =
          Math.abs(a.center - (base.center ?? 0.5)) < 1e-4 &&
          Math.abs(a.pitch - (base.pitch ?? 0)) < 1e-4
        const next: SceneView[] = same
          ? views
          : [...views, { id: id as BuiltinSceneId, center: a.center, pitch: a.pitch }]
        await window.api.updateSettings({ ui: { sceneViews: next } })
      }
      close()
    } catch (err) {
      fail(err)
      setBusy(false)
    }
  }

  /** Photos: back to the look's own angle. Scans: placed afresh (saved, then reloaded). */
  const reset = async (): Promise<void> => {
    const a = nowRef.current
    if (!a) return
    if (a.kind === 'photo') {
      const base = lookFor(id)
      return show({ ...a, center: base.center ?? 0.5, pitch: base.pitch ?? 0 })
    }
    try {
      await window.api.scenesUpdate(id as SplatSceneId, {
        position: undefined,
        yaw: undefined,
        scale: undefined
      })
      useStore.getState().reloadScene()
      close()
    } catch (err) {
      fail(err)
    }
  }

  const nudge = (row: string, sign: 1 | -1, fine: boolean): void => {
    const k = sign * (fine ? 0.2 : 1)
    change((a) => {
      if (a.kind === 'photo')
        return row === 'turn'
          ? { ...a, center: a.center + k * (5 / 360) }
          : { ...a, pitch: Math.max(-MAX_TILT, Math.min(MAX_TILT, a.pitch + k * 0.035)) }
      const p = a.placement
      switch (row) {
        case 'turn':
          return { ...a, placement: turned(p, k * (5 / DEG)) }
        case 'x':
          return { ...a, placement: moved(p, [k * 0.1, 0, 0]) }
        case 'y':
          return { ...a, placement: moved(p, [0, k * 0.1, 0]) }
        case 'z':
          return { ...a, placement: moved(p, [0, 0, k * 0.1]) }
        case 'scale':
          return { ...a, placement: scaled(p, Math.max(0.05, p.scale * (1 + k * 0.1))) }
        default:
          return a
      }
    })
  }

  const row = (key: string, label: string, value: string): React.JSX.Element => (
    <div className="adjust-row" key={key}>
      <span className="label">{label}</span>
      <span className="adjust-value">{value}</span>
      <button type="button" className="btn-quiet" onClick={(e) => nudge(key, -1, e.shiftKey)}>
        −
      </button>
      <button type="button" className="btn-quiet" onClick={(e) => nudge(key, 1, e.shiftKey)}>
        +
      </button>
    </div>
  )

  const name = sceneName(id, splats)
  return (
    <div className="scene-adjust" role="dialog" aria-label={`Adjust ${name}`}>
      <div className="adjust-head">
        <span className="label">Adjust background</span>
        <span className="adjust-name">{name}</span>
      </div>
      {!now ? (
        <p className="field-hint">{gaveUp ? 'This background can’t be adjusted.' : 'Loading…'}</p>
      ) : now.kind === 'splat' ? (
        <>
          {row('turn', 'Turn', deg(now.placement.yaw))}
          {row('x', 'Left · Right', metres(now.placement.position[0]))}
          {row('z', 'Near · Far', metres(now.placement.position[2]))}
          {row('y', 'Down · Up', metres(now.placement.position[1]))}
          {row('scale', 'Scale', `${now.placement.scale.toFixed(2)}×`)}
          <label className="adjust-row adjust-flip">
            <span className="label">Flip</span>
            <input
              type="checkbox"
              checked={now.placement.flip}
              onChange={() =>
                change((a) =>
                  a.kind === 'splat'
                    ? { ...a, placement: { ...a.placement, flip: !a.placement.flip } }
                    : a
                )
              }
            />
          </label>
          <p className="field-hint">拖曳舞台：左鍵轉向、右鍵平移、滾輪前後；Shift 微調</p>
        </>
      ) : (
        <>
          {row('turn', 'Turn', `${Math.round((((now.center * 360) % 360) + 360) % 360)}°`)}
          {row('tilt', 'Tilt', deg(now.pitch))}
          <p className="field-hint">拖曳舞台：左右轉動、上下傾斜；Shift 微調</p>
        </>
      )}
      <div className="adjust-foot">
        <button
          type="button"
          className="btn btn-quiet"
          disabled={!now || busy || isSplatScene(id) !== (now?.kind === 'splat')}
          onClick={() => void reset()}
        >
          {now?.kind === 'splat' ? 'Auto place' : 'Reset'}
        </button>
        <span className="adjust-gap" />
        <button type="button" className="btn" onClick={cancel} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!now || busy}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
