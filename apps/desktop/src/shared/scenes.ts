/** Stage backgrounds: what each one is called (main's tool, Settings) — the look is in stage/scenes.ts */

export const BUILTIN_SCENE_IDS = [
  'window-light',
  'cafe',
  'forest',
  'lake',
  'valley',
  'garden',
  'city-night',
  'fireplace',
  'space-station',
  'color-white',
  'color-graphite',
  'color-ice',
  'color-sand',
  'color-midnight',
  'color-mint'
] as const

export type BuiltinSceneId = (typeof BUILTIN_SCENE_IDS)[number]
/** A 3D scan (Gaussian splats) in ~/AI_Avatar/Scenes/<slug>/ */
export type SplatSceneId = `splat:${string}`
export type SceneId = BuiltinSceneId | SplatSceneId

export interface SceneInfo {
  id: BuiltinSceneId
  name: string
  /** Chinese name, and words people use for it */
  zh: string
  /** 3D place, or a plain colour backdrop */
  group: 'place' | 'color'
  /** A dark background: the stage HUD switches to light text */
  dark?: true
}

export const SCENES: SceneInfo[] = [
  { id: 'window-light', name: 'Window light', zh: '窗光（預設、主選單）', group: 'place' },
  { id: 'cafe', name: 'Café', zh: '咖啡廳', group: 'place' },
  { id: 'forest', name: 'Misty forest', zh: '森林、松林、霧', group: 'place' },
  { id: 'lake', name: 'Lakeside', zh: '湖畔、湖邊', group: 'place' },
  { id: 'valley', name: 'Mountain dawn', zh: '山谷、山、清晨', group: 'place' },
  { id: 'garden', name: 'Garden', zh: '花園、庭園（底特律變人的花園）', group: 'place' },
  { id: 'city-night', name: 'City night', zh: '城市夜景、落地窗', group: 'place', dark: true },
  { id: 'fireplace', name: 'Fireplace', zh: '火爐、溫暖的家、客廳', group: 'place', dark: true },
  {
    id: 'space-station',
    name: 'Space station',
    zh: '太空站、宇宙、太空',
    group: 'place',
    dark: true
  },
  { id: 'color-white', name: 'Studio white', zh: '白色、攝影棚', group: 'color' },
  { id: 'color-graphite', name: 'Graphite', zh: '石墨灰、深灰', group: 'color', dark: true },
  { id: 'color-ice', name: 'Ice blue', zh: '冰藍、藍色', group: 'color' },
  { id: 'color-sand', name: 'Warm sand', zh: '暖沙、米色', group: 'color' },
  { id: 'color-midnight', name: 'Midnight', zh: '午夜藍、深色', group: 'color', dark: true },
  { id: 'color-mint', name: 'Mint', zh: '薄荷綠、綠色', group: 'color' }
]

/** A splat scene as main lists it (scene.json + what is in its folder) */
export interface SplatScene {
  id: SplatSceneId
  name: string
  /** Chinese name, and words people use for it */
  zh?: string
  dark?: boolean
  /** When thumb.jpg was written (0: none yet) — also busts the image cache */
  thumb: number
  /** Who made it and its license (CC-BY scans must credit the author) */
  credit?: string
}

/**
 * How a splat scene sits behind her (scene.json). Missing values are worked out on the first
 * load and written back; the file can be edited by hand.
 */
export interface SplatPlacement {
  /** The splat file in the scene's folder */
  file: string
  /** Turned 180° about X (most captures are y-down) */
  flip?: boolean
  position?: [number, number, number]
  /** Turn about the vertical axis (rad), after the flip */
  yaw?: number
  scale?: number
  /** Colour behind the splats, where the capture has holes ('#rrggbb') */
  backdrop?: string
}

export type SplatMeta = Omit<SplatScene, 'id' | 'thumb'> & SplatPlacement

/** rad: Spark's LoD format (services/scenes/build-lod.sh), streamed */
export const SPLAT_EXTS = ['spz', 'ply', 'splat', 'ksplat', 'sog', 'rad'] as const

/** A 360° photo turned to the user's liking (Settings ui.sceneViews; missing = the look's own) */
export interface SceneView {
  id: BuiltinSceneId
  /** Point of the photo behind her (0…1 across) */
  center?: number
  /** How far down to look (rad) */
  pitch?: number
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/

export const isSplatScene = (v: unknown): v is SplatSceneId =>
  typeof v === 'string' && v.startsWith('splat:') && SLUG.test(v.slice(6))

export const splatSlug = (id: SplatSceneId): string => id.slice(6)

export const isSceneId = (v: unknown): v is SceneId =>
  (typeof v === 'string' && (BUILTIN_SCENE_IDS as readonly string[]).includes(v)) || isSplatScene(v)

export const isDarkScene = (id: SceneId, splats: SplatScene[] = []): boolean =>
  isSplatScene(id)
    ? !!splats.find((s) => s.id === id)?.dark
    : !!SCENES.find((s) => s.id === id)?.dark

export const sceneName = (id: SceneId, splats: SplatScene[] = []): string =>
  (isSplatScene(id) ? splats : SCENES).find((s) => s.id === id)?.name ?? id
