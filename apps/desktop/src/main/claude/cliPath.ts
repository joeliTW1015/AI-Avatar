import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { app } from 'electron'

/**
 * The Claude Code binary bundled with the Agent SDK (its platform package). In the packaged app it
 * lives in app.asar.unpacked — a binary can't run from inside the asar archive — while the SDK's
 * own lookup would find the asar path, so the packaged app passes this path explicitly.
 */
export function bundledClaude(): string {
  const require = createRequire(import.meta.url)
  const pkg = require.resolve(
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`
  )
  return join(dirname(pkg), 'claude').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
}

/** Query options pointing the SDK at the bundled CLI (packaged app only; dev uses the SDK's lookup) */
export const cliOptions = (): { pathToClaudeCodeExecutable?: string } =>
  app.isPackaged ? { pathToClaudeCodeExecutable: bundledClaude() } : {}
