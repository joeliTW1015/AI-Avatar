import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { repoRoot } from './character'
import { cleanEnv } from './terminal'
import {
  SPLAT_EXTS,
  isSplatScene,
  splatSlug,
  type SplatMeta,
  type SplatScene,
  type SplatSceneId
} from '../shared/scenes'

/** 3D scans (Gaussian splats) behind her: ~/AI_Avatar/Scenes/<slug>/{scene.<ext>, scene.json, thumb.jpg} */
export function splatsRoot(): string {
  if (process.env.AVATAR_SPLATS_DIR) return resolve(process.env.AVATAR_SPLATS_DIR)
  return join(homedir(), 'AI_Avatar', 'Scenes')
}

const isSplatFile = (name: string): boolean =>
  (SPLAT_EXTS as readonly string[]).includes(extname(name).slice(1).toLowerCase())

/** Bigger than this (or a .zip download) is turned into a streamed LoD .rad on import */
const LOD_BYTES = 200 * 1024 * 1024

/** Spark's build-lod, built once by services/scenes/build-lod.sh --setup */
const lodTool = (): string =>
  join(
    process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
    'ai-avatar/spark/rust/target/release/build-lod'
  )

/** File names → a folder name: lower case, dashes, at most 48 characters */
const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'scan'

export class SplatLibrary {
  readonly root = splatsRoot()

  private dir(id: SplatSceneId): string {
    if (!isSplatScene(id)) throw new Error(`Not a 3D scan: ${id}`)
    const dir = join(this.root, splatSlug(id))
    const r = relative(this.root, dir)
    if (!r || r.startsWith('..') || isAbsolute(r)) throw new Error(`Not a 3D scan: ${id}`)
    return dir
  }

  /** scene.json, or what it would say for a folder with only a splat file in it */
  async meta(id: SplatSceneId): Promise<SplatMeta | null> {
    const dir = this.dir(id)
    let saved: Partial<SplatMeta> = {}
    try {
      saved = JSON.parse(await readFile(join(dir, 'scene.json'), 'utf8')) as Partial<SplatMeta>
    } catch {
      // No scene.json (yet): a splat file dropped into the folder by hand.
    }
    let file = saved.file
    if (!file || !existsSync(join(dir, basename(file)))) {
      const names = await readdir(dir).catch(() => [] as string[])
      file = names.find(isSplatFile)
    }
    if (!file) return null
    return { ...saved, name: saved.name || splatSlug(id), file: basename(file) }
  }

  async list(): Promise<SplatScene[]> {
    const names = await readdir(this.root).catch(() => [] as string[])
    const out: SplatScene[] = []
    for (const slug of names.sort()) {
      const id: SplatSceneId = `splat:${slug}`
      if (!isSplatScene(id)) continue
      const m = await this.meta(id).catch(() => null)
      if (!m) continue
      const thumb = await stat(join(this.dir(id), 'thumb.jpg')).catch(() => null)
      out.push({
        id,
        name: m.name,
        ...(m.zh ? { zh: m.zh } : {}),
        ...(m.dark ? { dark: true } : {}),
        ...(m.credit ? { credit: m.credit } : {}),
        thumb: Math.round(thumb?.mtimeMs ?? 0)
      })
    }
    return out
  }

  async exists(id: SplatSceneId): Promise<boolean> {
    return !!(await this.meta(id).catch(() => null))
  }

  /**
   * Bring a splat file in as a new scene, named after the file: copied as it is, or — for big
   * files and .zip downloads — turned into a streamed LoD .rad by build-lod.sh (minutes).
   */
  async import(path: string): Promise<SplatScene> {
    const ext = extname(path).toLowerCase()
    const zip = ext === '.zip'
    if (!zip && !isSplatFile(path)) throw new Error(`Not a splat file: ${basename(path)}`)
    const name = basename(path, extname(path)).replace(/ *\(\d+\)$/, '')
    const base = slugOf(name)
    let slug = base
    for (let i = 2; existsSync(join(this.root, slug)); i++) slug = `${base}-${i}`
    const dir = join(this.root, slug)
    if (zip || (ext !== '.rad' && statSync(path).size > LOD_BYTES)) {
      if (!existsSync(lodTool()))
        throw new Error(
          'Big scans need Spark’s LoD tool: run services/scenes/build-lod.sh --setup once (installs Rust)'
        )
      await this.buildLod(path, slug, name)
    } else {
      await mkdir(dir, { recursive: true })
      const file = `scene${ext}`
      await copyFile(path, join(dir, file))
      await writeFile(join(dir, 'scene.json'), JSON.stringify({ name, file }, null, 2) + '\n')
    }
    const id: SplatSceneId = `splat:${slug}`
    const scene = (await this.list()).find((s) => s.id === id)
    if (!scene) throw new Error(`Could not import ${basename(path)}`)
    return scene
  }

  private buildLod(path: string, slug: string, name: string): Promise<void> {
    const script = join(repoRoot(), 'services/scenes/build-lod.sh')
    return new Promise((resolve, reject) =>
      execFile(
        script,
        [path, slug, name],
        { env: { ...cleanEnv(), AVATAR_SPLATS_DIR: this.root }, maxBuffer: 16 * 1024 * 1024 },
        (err, _out, stderr) =>
          err ? reject(new Error(stderr.trim().split('\n').pop() || err.message)) : resolve()
      )
    )
  }

  /** Merge into scene.json (undefined values are dropped, so placement can be reset). */
  async update(id: SplatSceneId, patch: Partial<SplatMeta>): Promise<SplatMeta> {
    const m = await this.meta(id)
    if (!m) throw new Error(`Unknown 3D scan: ${id}`)
    const next = { ...m, ...patch }
    await writeFile(join(this.dir(id), 'scene.json'), JSON.stringify(next, null, 2) + '\n')
    return next
  }

  async saveThumb(id: SplatSceneId, jpeg: Uint8Array): Promise<void> {
    await writeFile(join(this.dir(id), 'thumb.jpg'), jpeg)
  }

  async remove(id: SplatSceneId): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true })
  }
}
