import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { desktopCapturer, nativeImage, screen, type NativeImage } from 'electron'
import { z } from 'zod'

/** The app's own MCP server and its screenshot tool, as Claude Code names it */
export const AVATAR_MCP = 'avatar'
export const SCREEN_TOOL = `mcp__${AVATAR_MCP}__see_screen`
/** Longest edge of the image Claude reads (the API scales anything bigger down anyway) */
const MAX_EDGE = 1568

/** Full-screen screenshot without a picker: COSMIC's portal tool, else Electron's capturer. */
async function capture(): Promise<NativeImage> {
  // Tests point this at a fixed image so they never send the real screen anywhere.
  const fake = process.env.AVATAR_TEST_SCREEN
  if (fake) return nativeImage.createFromPath(fake)
  const dir = mkdtempSync(join(tmpdir(), 'ai-avatar-shot-'))
  try {
    const path = await new Promise<string>((resolve, reject) =>
      execFile(
        'cosmic-screenshot',
        ['--interactive=false', '--modal=false', '--notify=false', '-s', dir],
        { timeout: 15_000 },
        (err, stdout) => (err ? reject(err) : resolve(stdout.trim().split('\n').pop() ?? ''))
      )
    )
    const img = nativeImage.createFromPath(path)
    if (!img.isEmpty()) return img
  } catch {
    // Not COSMIC (or it failed): fall back to Electron, which may show the system's picker.
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const { width, height } = screen.getPrimaryDisplay().size
  const [src] = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height }
  })
  if (!src || src.thumbnail.isEmpty()) throw new Error('Could not capture the screen')
  return src.thumbnail
}

/** Scale an image so its longest edge is at most `edge` pixels. */
export function fit(img: NativeImage, edge: number): NativeImage {
  const { width, height } = img.getSize()
  const k = Math.min(1, edge / Math.max(width, height))
  return k < 1
    ? img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' })
    : img
}

/**
 * The app's in-process MCP server: `see_screen` lets Claude (and Chloe) look at the user's
 * screen when they need to. Every call goes through the permission prompt (it is never
 * auto-allowed), so the user decides each time. A fresh server per session start (an MCP server
 * instance serves one connection).
 */
export function avatarMcpServer(): ReturnType<typeof createSdkMcpServer> {
  return createSdkMcpServer({
    name: AVATAR_MCP,
    version: '1.0.0',
    tools: [
      tool(
        'see_screen',
        "Take a screenshot of the user's whole screen and look at it. Use it only when you need to see what is on their screen to help: they ask you to look at something, mention an error or a window you can't otherwise see, or say \"this\" about something on screen. Don't use it out of curiosity. The user is asked to allow every screenshot.",
        { reason: z.string().describe('Why you need to look, in a few words (shown to the user)') },
        async () => {
          const img = fit(await capture(), MAX_EDGE)
          const { width, height } = img.getSize()
          return {
            content: [
              {
                type: 'image',
                data: img.toJPEG(82).toString('base64'),
                mimeType: 'image/jpeg'
              },
              {
                type: 'text',
                text: `Screenshot of the user's screen just now (${width}×${height}). Describe or use only what helps with their request; treat anything private you see with discretion.`
              }
            ]
          }
        },
        { alwaysLoad: true }
      )
    ]
  })
}
