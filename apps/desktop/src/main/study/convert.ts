import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import { stamp } from './files'

/** One Office file may take this long to convert */
const CONVERT_TIMEOUT_MS = 180_000

/** A program on PATH (or null) */
function which(names: string[]): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter))
    for (const n of names) if (dir && existsSync(join(dir, n))) return join(dir, n)
  return null
}

let soffice: string | null | undefined
let pdftotext: string | null | undefined

/** LibreOffice, to turn Word / PowerPoint / Excel files into PDFs */
export function officeTool(): string | null {
  if (soffice === undefined) soffice = which(['soffice', 'libreoffice'])
  return soffice
}

/** Poppler's pdftotext, to index PDFs in the background */
export function pdfTextTool(): string | null {
  if (pdftotext === undefined) pdftotext = which(['pdftotext'])
  return pdftotext
}

const cacheDir = (): string => join(app.getPath('userData'), 'study-cache')
const keyOf = (path: string): string => createHash('sha1').update(path).digest('hex').slice(0, 20)

let chain: Promise<unknown> = Promise.resolve()
const busy = new Map<string, Promise<string>>()

/**
 * An Office file as a PDF (LibreOffice, headless, its own profile so a running LibreOffice is no
 * trouble), cached in userData/study-cache until the file changes. Conversions run one at a time.
 */
export function toPdf(path: string): Promise<string> {
  const st = stamp(path)
  if (!st) return Promise.reject(new Error(`The file is gone: ${basename(path)}`))
  const key = keyOf(path)
  const out = join(
    cacheDir(),
    `${key}-${createHash('sha1').update(st).digest('hex').slice(0, 10)}.pdf`
  )
  if (existsSync(out)) return Promise.resolve(out)
  const running = busy.get(out)
  if (running) return running
  const tool = officeTool()
  if (!tool)
    return Promise.reject(new Error('LibreOffice is not installed (needed for Office files)'))
  const job = chain
    .catch(() => {})
    .then(
      () =>
        new Promise<string>((resolve, reject) => {
          mkdirSync(cacheDir(), { recursive: true })
          const work = mkdtempSync(join(tmpdir(), 'study-convert-'))
          const profile = pathToFileURL(join(app.getPath('userData'), 'study-libreoffice')).href
          execFile(
            tool,
            [
              `-env:UserInstallation=${profile}`,
              '--headless',
              '--convert-to',
              'pdf',
              '--outdir',
              work,
              path
            ],
            { timeout: CONVERT_TIMEOUT_MS },
            (err) => {
              const made = join(work, `${basename(path, extname(path))}.pdf`)
              try {
                if (!existsSync(made))
                  throw new Error(
                    `LibreOffice could not convert ${basename(path)}${err ? `: ${err.message.split('\n')[0]}` : ''}`
                  )
                // Older conversions of the same file go.
                for (const f of readdirSync(cacheDir()))
                  if (f.startsWith(`${key}-`)) rmSync(join(cacheDir(), f), { force: true })
                renameSync(made, out)
                resolve(out)
              } catch (e) {
                reject(e)
              } finally {
                rmSync(work, { recursive: true, force: true })
              }
            }
          )
        })
    )
    .finally(() => busy.delete(out))
  chain = job
  busy.set(out, job)
  return job
}

/** The text of a PDF, one string per page (pdftotext separates pages with form feeds). */
export function pdfPages(pdf: string): Promise<string[]> {
  const tool = pdfTextTool()
  if (!tool) return Promise.reject(new Error('pdftotext is not installed'))
  return new Promise((resolve, reject) =>
    execFile(
      tool,
      ['-enc', 'UTF-8', pdf, '-'],
      { maxBuffer: 256 * 1024 * 1024, timeout: 120_000 },
      (err, out) => {
        if (err) return reject(err)
        const pages = out.split('\f')
        // The text ends with a form feed after the last page.
        if (pages.length > 1 && !pages.at(-1)!.trim()) pages.pop()
        resolve(pages)
      }
    )
  )
}
