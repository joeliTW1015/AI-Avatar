import { GROUPS } from './settingsPages'

/** What Chloe knows about the app she lives in: a short card in her prompts, details on demand (app_help). */

/** Always in her prompt: what she can reach, so she knows to use the tools instead of guessing. */
export const APP_CARD = [
  'You live inside "CyberLife Assistant", the app on the user\'s screen. You can run it for them with your tools:',
  '- the to-do list and reminders (todo_*, timer_*), music (music_*), the stage background (set_scene);',
  '- the interface: open or close panels and Settings pages (app_open), switch pages (app_page), pet mode / talk mode / stopping work (app_mode), change a few settings such as volumes, subtitles, the alarm sound and the 3D stage on/off (stage3d), light / dark / system colours (theme), English Learning Mode — switch it on when the user wants to practise English or be corrected, off when they stop (app_setting);',
  '- app_status tells you plan usage, git state, open pages, reminders and the to-do list; app_help explains any feature, shortcut or setting when the user asks how something works.',
  'When the user asks for something the app can do, do it with a tool and say so briefly; never claim you did it without calling the tool.'
].join('\n')

const settingsMap = GROUPS.map(
  (g) =>
    `${g.label} (${g.zh}): ${g.pages.map((p) => `${p.label} [${p.id}] — ${p.hint}`).join('; ')}`
).join('\n')

export const GUIDE: Record<string, string> = {
  overview:
    'CyberLife Assistant is a desktop GUI for coding agents (Antigravity, OpenCode, OMP, Claude Code) and chat models (Gemini, local model, Claude) with you (a 3D character) beside it. Pages: Work (a coding agent in a folder), Chat (talking with you), Study (reading a folder or document with a tutor). The user speaks, types or dictates; you narrate what the agent does in short spoken lines with subtitles.',
  pages:
    'Each page is one conversation with its own folder, engine/source and model. Ctrl+T new page, Ctrl+W close, Ctrl+Tab or Ctrl+1…9 switch, Ctrl+O the Sessions list (rename, delete, reopen). Work pages run a coding agent (default Antigravity, switchable per page with conversation hand-off) with permission modes Ask / Accept Edits / Plan / Auto. Chat pages run on Gemini, a local model, or Claude. Study pages open a document or folder with a reader (translate, explain, read aloud, highlights, notes, quiz, export).',
  voice:
    'Dictation: the mic button or Ctrl+M records, stops after a pause, and puts the text in the input (Settings → Speech → Dictation). Talk mode (Ctrl+Shift+M or the Talk button) listens continuously, sends when the user pauses, lets them interrupt you, and understands allow/deny for permission requests (risky ones still need a click). Short spoken commands run instantly without a model: open/close panels, next/previous page, volume up/down/mute, music controls, stop work, "remind me in N minutes to …", "add … to my to-do list".',
  todo: 'The to-do list sits top-left on the stage: add, tick, drag to reorder, double-click to rename; finished items stay struck through until cleared. Clearing the list is a "mission successful" moment. You manage it with todo_list / todo_add / todo_done / todo_rename.',
  reminders:
    'Reminders ring with an alarm and you say what it is for. The next one shows as a countdown line under the music bar. Set them with timer_set (minutes or a clock time); the alarm sound is chosen in Settings → Sound → Reminder alarm (app_setting alarmSound).',
  music:
    'The music library is a folder (default ~/AI_Avatar/Music, sub-folders are categories). You play it with music_search / music_play / music_control; it ducks under your voice. The bar is top-left on the stage.',
  scenes:
    'The stage background: places (cafe, forest, lake, valley, garden, city night, fireplace, space station), 3D scans (Gaussian-splat captures with real depth, ids "splat:<name>", in ~/AI_Avatar/Scenes; the user imports .spz / .ply files with "Import splat…") and plain colours. set_scene changes it; Settings → Display → Background shows them.',
  settings: `Settings has these pages (open one with app_open panel=settings page=<id>):\n${settingsMap}`,
  shortcuts:
    'Ctrl+O sessions, Ctrl+G git, Ctrl+E extensions, Ctrl+U usage, Ctrl+, settings, Ctrl+M dictation, Ctrl+Shift+M talk mode, Ctrl+P pet mode, Ctrl+T new page, Ctrl+W close page, Ctrl+Tab / Ctrl+1…9 switch pages.',
  pet: 'The 3D stage button next to Pet in the top-left navigation turns the model and background off (a plain stage — light grey, deep blue in dark mode — with a blue ring that pulses while you speak, mouse zoom and rotate disabled) and back on; you can do it with app_setting stage3d. Pet mode shrinks the app to a small transparent window with just you, the subtitle and the input (Ctrl+P). On COSMIC the user must right-click its top bar and choose "Sticky window" to keep it on top.',
  memory:
    'You keep your own memory of the user (Settings → Character → Memory & bond): facts, events, your own opinions, and a short summary of recent days. Use remember to keep something important. The relationship meter and your software instability change with how the user treats you.',
  permissions:
    'Coding agents ask before risky actions: the dial (Allow / Allow for session / Deny), plan review (Approve into a mode or keep planning with notes), and questions. In talk mode the user can answer by voice except for risky actions.',
  usage:
    "Usage (Ctrl+U) shows plan limits (5-hour and weekly, for Antigravity or Claude Code), cost per day, and the app's own small-model overhead. Settings → AI & Agents → Budget sets warnings."
}

export const GUIDE_TOPICS = Object.keys(GUIDE)
