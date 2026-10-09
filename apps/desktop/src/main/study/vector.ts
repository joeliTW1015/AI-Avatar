import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow } from 'electron'
import type { AppSession } from '../../shared/types'

/** Folder in a study session's own folder holding PNG renders of the vector pictures (the tutor can only look at raster images) */
export const RENDER_DIR = '.render'

/** Longest side of a render (the model downsizes anything beyond ~1568 px anyway) */
const LONG_SIDE = 1400
const MAX_BYTES = 20 * 1024 * 1024
const FALLBACK = 1000

/** PNG path of a vector picture's render in a session's folder */
export const renderPath = (s: AppSession, rel: string): string =>
  join(s.cwd, RENDER_DIR, ...(s.folder ? rel.split('/') : [rel.split('/').pop() ?? rel])) + '.png'

/** One render at a time: each needs a window */
let chain: Promise<unknown> = Promise.resolve()

/**
 * Rasterize an SVG file to a PNG on a white background. It is drawn through an <img>, so the
 * file's scripts never run and it cannot load anything from outside.
 */
export function renderSvg(path: string): Promise<Buffer> {
  const job = chain.then(() => draw(path))
  chain = job.catch(() => undefined)
  return job
}

async function draw(path: string): Promise<Buffer> {
  if (statSync(path).size > MAX_BYTES) throw new Error('The SVG is too large to render')
  const dir = await mkdtemp(join(tmpdir(), 'avatar-svg-'))
  const win = new BrowserWindow({
    show: false,
    width: LONG_SIDE,
    height: LONG_SIDE,
    useContentSize: true,
    // Offscreen: a hidden window never answers capturePage
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true
    }
  })
  try {
    const page = join(dir, 'view.html')
    writeFileSync(
      page,
      `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"><img id="i" src="${pathToFileURL(path).toString()}" style="display:block">`
    )
    await win.loadFile(page)
    const size: { w: number; h: number } = await win.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const img = document.getElementById('i')
        const done = () => {
          let w = img.naturalWidth || ${FALLBACK}
          let h = img.naturalHeight || ${FALLBACK}
          const k = ${LONG_SIDE} / Math.max(w, h)
          w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k))
          img.style.width = w + 'px'; img.style.height = h + 'px'
          resolve({ w, h })
        }
        img.decode().then(done, done)
      })`)
    win.setContentSize(size.w, size.h)
    // Let the resized picture paint before the shot.
    await new Promise((r) => setTimeout(r, 300))
    const shot = await Promise.race([
      win.webContents.capturePage({ x: 0, y: 0, width: size.w, height: size.h }),
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error('The SVG render timed out')), 10_000)
      )
    ])
    // The shot is in device pixels: scale it back to the intended size
    const got = shot.getSize()
    const png = (
      got.width > LONG_SIDE || got.height > LONG_SIDE
        ? shot.resize({
            width: Math.round(got.width * (LONG_SIDE / Math.max(got.width, got.height)))
          })
        : shot
    ).toPNG()
    if (!png.length) throw new Error('The SVG could not be drawn')
    return png
  } finally {
    win.destroy()
    void rm(dir, { recursive: true, force: true })
  }
}

/** Whether the render exists and is not older than the picture */
export function renderFresh(s: AppSession, rel: string, path: string): boolean {
  const have = statSync(renderPath(s, rel), { throwIfNoEntry: false })
  const src = statSync(path, { throwIfNoEntry: false })
  return !!have && !!src && have.mtimeMs >= src.mtimeMs
}

/** The render of a vector picture in the session's folder, made when missing or older than the file */
export async function ensureRender(s: AppSession, rel: string, path: string): Promise<void> {
  if (renderFresh(s, rel, path)) return
  const out = renderPath(s, rel)
  const png = await renderSvg(path)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, png)
}

/** A vector picture's render is gone with the file. */
export function dropRender(s: AppSession, rel: string): void {
  rmSync(renderPath(s, rel), { force: true })
}
