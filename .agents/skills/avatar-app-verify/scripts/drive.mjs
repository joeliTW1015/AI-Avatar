#!/usr/bin/env node
// Drive the built AI Avatar Electron app with Playwright and run a list of steps.
//
//   node drive.mjs '<steps JSON array>'
//
// Env:
//   SHOTS=/tmp/ai-avatar-shots   where screenshots go
//   AVATAR_CWD=<dir>             project folder the app opens (default: repo root)
//   EXTRA_ARGS="--flag …"        extra Chromium/Electron switches (e.g. fake microphone)
//   VERBOSE=1                    also print all renderer console output
//
// Build first: npx --prefix apps/desktop electron-vite build (the driver runs out/, not the dev server).
// See ../SKILL.md for the step reference and recipes.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const appDir = resolve(repo, 'apps/desktop')
const require = createRequire(resolve(appDir, 'package.json'))
const { _electron: electron } = require('playwright-core')

const SHOTS = process.env.SHOTS ?? '/tmp/ai-avatar-shots'
mkdirSync(SHOTS, { recursive: true })
const steps = JSON.parse(process.argv[2] ?? '[]')
const verbose = !!process.env.VERBOSE
const noise = /vaapi|dbus|Autofill|Debugger|inspector|VRMLookAtQuaternionProxy|THREE\.Clock/

const app = await electron.launch({
  args: [...(process.env.EXTRA_ARGS ? process.env.EXTRA_ARGS.split(' ') : []), appDir],
  cwd: appDir,
  env: { ...process.env, AVATAR_CWD: process.env.AVATAR_CWD ?? repo }
})
app.process().stderr.on('data', (d) => {
  const s = String(d)
  if (!noise.test(s) && (verbose || /error|narrator|\[claude\]/i.test(s))) process.stdout.write('[main] ' + s)
})
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
page.on('console', (m) => {
  const t = m.text()
  if (t.startsWith('AVATAR') || (m.type() === 'error' && !noise.test(t)) || verbose)
    console.log('[renderer]', t.slice(0, 400))
})
await page.waitForSelector('canvas', { timeout: 30000 })
// Log avatar speech/emotion events so narration can be checked without screenshots.
await page.evaluate(() =>
  window.api.onAvatarEvent((e) =>
    console.log('AVATAR', e.t, e.speech ? `${e.speech} | ${e.subtitle ?? '-'}` : (e.emotion ?? e.detail), e.audio ? `audio:${e.audio.byteLength}` : '')
  )
)

/**
 * "face" / "mouth" / "eyes": a box around the avatar's head, computed from where the head bone
 * projects on screen, so face shots match whatever size the window manager gave the window.
 */
async function regionCrop(kind) {
  return page.evaluate((kind) => {
    const v = window.__viewer
    const c = v.canvas.getBoundingClientRect()
    const box = { face: [0.13, 0.16, 0.2], mouth: [0.05, -0.005, 0.06], eyes: [0.09, 0.085, -0.015] }[kind]
    const at = (dx, dy) => {
      const p = v.head.clone().add({ x: dx, y: dy, z: 0, isVector3: true }).project(v.camera)
      return [((p.x + 1) / 2 * c.width + c.x) / innerWidth, ((1 - p.y) / 2 * c.height + c.y) / innerHeight]
    }
    const [x0, y0] = at(-box[0], box[1])
    const [x1, y1] = at(box[0], -box[2])
    const cl = (x) => Math.min(1, Math.max(0, x))
    return [cl(x0), cl(y0), cl(x1), cl(y1)]
  }, kind)
}

async function shot(name, crop, scale = 'css') {
  if (typeof crop === 'string') crop = await regionCrop(crop)
  // crop: [x0, y0, x1, y1] as fractions of the window, to keep images (and tokens) small.
  let clip
  if (crop) {
    const [w, h] = await page.evaluate(() => [innerWidth, innerHeight])
    clip = { x: crop[0] * w, y: crop[1] * h, width: (crop[2] - crop[0]) * w, height: (crop[3] - crop[1]) * h }
  }
  const path = `${SHOTS}/${name}.png`
  await page.screenshot({ path, clip, scale })
  console.log('shot', path)
}

for (const s of steps) {
  try {
    if (s.wait) await page.waitForTimeout(s.wait)
    if (s.type !== undefined) {
      await page.fill('textarea', s.type)
      await page.keyboard.press('Enter')
    }
    if (s.fill) await page.fill(s.fill[0], s.fill[1])
    if (s.key) await page.keyboard.press(s.key)
    if (s.click) await page.click(s.click)
    // [["move", x, y, steps?], ["down"], ["up"], ["dblclick", x, y], ["wait", ms]] in CSS px
    if (s.mouse)
      for (const [op, a, b, c] of s.mouse) {
        if (op === 'move') await page.mouse.move(a, b, { steps: c ?? 1 })
        else if (op === 'down' || op === 'up') await page.mouse[op]()
        else if (op === 'dblclick') await page.mouse.dblclick(a, b)
        else if (op === 'wait') await page.waitForTimeout(a)
      }
    if (s.waitFor) await page.waitForSelector(s.waitFor, { timeout: s.timeout ?? 120000 })
    if (s.approveUntilResult || s.denyUntilResult) {
      const end = Date.now() + (s.timeout ?? 180000)
      // Results from earlier turns stay in the log; wait for a new one.
      const before = (await page.$$('.entry-result')).length
      while (Date.now() < end && (await page.$$('.entry-result')).length <= before) {
        if (await page.$('.dial')) {
          if (s.denyUntilResult) await page.keyboard.press('ArrowDown')
          await page.keyboard.press('Enter')
          console.log(s.denyUntilResult ? 'denied' : 'approved')
        }
        await page.waitForTimeout(400)
      }
    }
    if (s.dictateFile) {
      const b64 = readFileSync(s.dictateFile).toString('base64')
      const r = await page.evaluate(async (b64) => {
        const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const t0 = performance.now()
        const r = await window.api.transcribe(b.buffer)
        return JSON.stringify({ ...r, ms: Math.round(performance.now() - t0) })
      }, b64)
      console.log('dictate', r)
    }
    if (s.eval) console.log('eval', await page.evaluate(s.eval))
    // Main-process eval: an expression over the electron module, e.g. "({ app }) => app.getName()"
    if (s.mainEval) console.log('mainEval', await app.evaluate(new Function('electron', `return (${s.mainEval})(electron)`)))
    if (s.shot) await shot(s.shot, s.crop, s.scale)
  } catch (err) {
    console.log('step failed', JSON.stringify(s).slice(0, 120), '→', String(err.message).split('\n')[0])
  }
}
await app.close()
