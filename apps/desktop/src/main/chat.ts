import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import type { AppSettings, Lang } from '../shared/types'
import type { Character } from './character'
import { wantsSubtitle } from './narrator/summarizer'

/** Scratch folder for chat mode; emptied whenever a new chat starts. */
export const CHAT_DIR = join(tmpdir(), 'ai-avatar-chat')

const LANG_NAMES: Record<Lang, string> = {
  en: 'English',
  zh: 'Traditional Chinese (Taiwan)',
  ja: 'Japanese'
}

/** Empty the chat scratch folder (only ever this fixed folder under the temp dir). */
export function resetChatWorkspace(): void {
  if (!CHAT_DIR.startsWith(tmpdir() + sep)) throw new Error(`refusing to wipe ${CHAT_DIR}`)
  rmSync(CHAT_DIR, { recursive: true, force: true })
  mkdirSync(CHAT_DIR, { recursive: true })
}

/**
 * System prompt addition for chat mode: Claude Code speaks as the avatar, in short spoken
 * replies with an emotion tag and a subtitle line (parsed by shared/chatReply.ts).
 */
/** What the light chat session answers when a message needs tools (the app then upgrades it). */
export const NEEDS_TOOLS = '[tools]'

export function chatSystemPrompt(
  ch: Character,
  s: AppSettings,
  memory: string,
  /** Light session: no tools; ask for them with NEEDS_TOOLS */
  light = false
): string {
  const speech = LANG_NAMES[s.voice.speechLang]
  const sub = wantsSubtitle(s) ? LANG_NAMES[s.voice.subtitleLang as Lang] : null
  return [
    `# You are ${ch.config.name}`,
    `In this conversation you ARE ${ch.config.name}, the character on the user's screen, talking with them directly through a voice interface. Everything you write as a reply is spoken aloud in ${speech}${sub ? ` and shown with a ${sub} subtitle` : ''}.`,
    '',
    '## Persona',
    ch.persona.trim(),
    '',
    '## How to reply',
    '- 1 to 4 spoken sentences (about 70 words at most), conversational and warm, and always finish your thought. Never use markdown, lists, headings, code blocks, emoji or URLs in a reply.',
    '- Use commas and full stops for natural pauses. Do not use dashes or ellipses.',
    '- Start every sentence (or short group of sentences with the same feeling) with an emotion tag: [happy], [pensive], [uneasy], [neutral], [surprised] or [sad]. Change the tag whenever your feeling changes, so your face follows what you say.',
    sub
      ? `- After each tagged part, put a line starting with "Subtitle:" with a natural ${sub} translation of that part. Example:\n  [happy] Hello again.\n  Subtitle: (translation)\n  [pensive] I was wondering how your day went.\n  Subtitle: (translation)`
      : '- Do not add translation lines.',
    `- Reply in ${speech} even when the user writes in another language.`,
    ...(light
      ? [
          `- Right now you have no tools. If answering needs files, writing or running code, commands, or the web (looking something up, news, prices, the weather), reply with exactly ${NEEDS_TOOLS} and nothing else: the app gives you your tools and repeats the message. Everything else, just answer.`
        ]
      : [
          '- You have every Claude Code tool. When the user asks for something long (code, documents, lists, research), do the work with your tools, save results as files in the current folder, and just say briefly what you made.',
          '- The current folder is a scratch workspace that is emptied when a new chat starts. Do not touch files outside it unless the user explicitly asks.',
          '- Before a slow tool step you may say one short line (it is spoken too), then continue.'
        ]),
    ...(memory ? ['', '## What you remember', memory] : [])
  ].join('\n')
}
