---
name: avatar-feature-dev
description: Recipes for extending the AI Avatar Electron app — adding an IPC-backed feature (shared types → main handler → preload → renderer store/component), a new setting, a HUD panel or drawer in the Detroit-Become-Human light style, or anything touching the Claude Agent SDK session (models, effort, slash commands, attachments, sessions, MCP, skills, usage limits). Use this whenever you are about to add or change a feature in apps/desktop, wire a new button/panel/shortcut, or call a new Agent SDK API, so you follow the existing patterns instead of re-reading the whole codebase.
---

# Adding features to the AI Avatar app

Read only the files a recipe names; the map below replaces a codebase survey.

## Map (apps/desktop/src)

| area | files |
|---|---|
| contract | `shared/types.ts` — `ClaudeEvent`, `AvatarEvent`, `AppSettings`, `AppApi` (every IPC method); `shared/chatReply.ts` (parse `[emotion] speech\n字幕：subtitle`) |
| main entry | `main/index.ts` — window, `avatar://` protocol, `Runtime` (character+tts+narrator), all `ipcMain.handle` |
| Claude | `main/claude/session.ts` (Agent SDK query, streaming input, permissions, model/effort, usage, MCP, restartInPlace), `history.ts` (transcript → events), `attachments.ts`, `helper.ts` (`askOnce`, `WarmHelper` small-model calls) |
| other main | `settings.ts` (userData JSON, deep merge, `onChange`), `character.ts`, `extensions.ts` (skills/plugins scan, `claude mcp` CLI), `claudeConfig.ts` (CLAUDE.md/auto-memory with a path whitelist, hooks in settings*.json), `git.ts`, `services.ts` (spawns/stops TTS+STT start scripts), `usageLog.ts` (`usage.jsonl`, per-day totals), `narrator/*`, `tts/gptSovits.ts` (one-shot + sentence streaming), `voice/dictation.ts`; desktop notifications in `index.ts` (`notify`, only when unfocused) |
| preload | `preload/index.ts` — one line per `AppApi` method |
| renderer state | `renderer/src/store/store.ts` — zustand; `applyClaude(ev, src)` → pure `reduceLog()`; the visible session's log is top-level (`s.items`, `s.busy`…), the other in `s.stash[mode]`; `view` = work/chat, `switchView()`, `sessionBusy(s, m)`, `restartSession()` |
| layout | `App.tsx` — stage (`Stage`, `NavBar`, `.stage-right` Objective+Toasts, `Subtitle`, `.stage-strip` status+`Meters`) + panel (`SessionBar`, `LogPanel`, `InputBar`) + overlays |
| HUD | `hud/*.tsx`; overlays: `SettingsPanel`, `ExtensionsPanel` (MCP/Skills/Plugins + `ConfigTabs` Memory/Hooks), `PlanReview` (ExitPlanMode), `PermissionDial` (+ `DiffView`/`diffInput.ts` for file tools); drawers: `SessionsPanel`, `GitPanel`, `UsagePanel` (`.drawer`); `ServicesControl` (Settings → Voice) |
| 3D | `stage/viewer.ts` (three + three-vrm, OrbitControls, LED, gaze: occasional cursor glances, eye contact, mood glances), `led.ts` (temple LED: circling arc, per-status speed/flash), `menuLook.ts` (the game's main-menu shot: window-light background, lights, bloom/grade, framing constants, idle damping — `ui.stageLook`), `expressions.ts` (emotions, blink, visemes, micro-expressions), `lipSync.ts` (playback, streaming PCM, spectrum → aa/ih/ou/ee/oh), `speechStreams.ts` (say-chunk buffer), `gestures.ts` (procedural nod/shake/bow/lookDown + think pose), `Stage.tsx` |
| styles | `renderer/src/assets/main.css` — tokens at `:root` |

## Recipe: new IPC feature

1. `shared/types.ts`: add data types and the method to `AppApi` (+ a `ClaudeEvent` variant if main pushes updates).
2. Main: implement in the right module (new file if it's a new domain), register `ipcMain.handle('domain:verb', …)` in `index.ts` next to its siblings. Use `session.cwd` for project-relative work.
3. `preload/index.ts`: `method: (…) => ipcRenderer.invoke('domain:verb', …)`.
4. Renderer: call `window.api.method` from the component; for pushed events add a `case` to `applyClaude` in the store.
5. `npm run typecheck && npm run lint`, then verify with the `avatar-app-verify` skill.

Errors from `ipcMain.handle` reach the renderer as `Error invoking remote method '…': Error: msg`; strip that prefix before showing it (see `errText` in `ExtensionsPanel.tsx`).

## Recipe: new setting

Add the field to `AppSettings` (types) and `DEFAULT_SETTINGS` (`main/settings.ts`) — saved files are deep-merged over defaults, so old files keep working. Only values that differ from the defaults are written (`diff()`), so changing a default reaches users who never touched it; when you change a default that old full-copy files may still hold, add the old value to `migrate()`. Arrays replace, objects merge. React to changes in the `store.onChange` block in `index.ts`. UI goes in `SettingsPanel.tsx` using `Field`/`Toggle`/`Segmented`; `set(section, patch)` debounces saves.

## Recipe: panel or drawer

Copy the shape of `GitPanel.tsx` / `UsagePanel.tsx` (drawer) or `ExtensionsPanel.tsx` (full overlay): an outer component that returns null unless `store.xxxOpen`, an inner one holding state; Escape closes via a capture-phase keydown listener; add the open flag + setter to the store, a `NavBar` entry, a shortcut in `App.tsx`, and `!st.xxxOpen` to the Escape-interrupt guard.

## Style (DBH light, no gamification)

White/grey panels, 1px `--hairline` borders, one accent `--signal` blue; amber = working, red = alert.
Labels: `.label` (Barlow Condensed, uppercase, tracked). Code/paths: `--font-mono`. Buttons: `.btn`, `.btn-primary`, `.btn-quiet`, danger via `data-danger="1"`. Toggles: `.toggle` markup. Toasts: `store.pushToast({label: 'UPPERCASE', detail, tone})`. No XP/levels/achievements.

## Pitfalls that already bit

- **zustand selectors must return stable values**: `s.x ?? []` creates a new array every render → React error #185 (infinite loop). Use a module constant (`NO_PINS`).
- Lint forbids `setState` synchronously in effects and writing refs during render: derive state, key-remount (`<Stage key={characterRev}>`), or update refs inside `useEffect`.
- A module exporting a component must not export non-components (react-refresh); put helpers in a `.ts` file.
- Main is ESM (`"type": "module"`): use `import.meta.url`, preload is `index.mjs`.
- The CLI starts with the app (eager `session.start`) so capabilities are known; the SDK's `system/init` only arrives after the first prompt.
- Language: the app UI, prompts and Chloe's memory are English; only Settings and Extensions (and their sub-sections) are bilingual. Subtitles follow `voice.subtitleLang` (the canned lines' subtitles are Chinese on purpose).
- Model output formats: narrator JSON `{"lines":[{speech,subtitle,emotion}],"motion"}` (one emotion per sentence; `parseLine` also takes the old single form); chat replies `[emotion] text` + `Subtitle: …` per segment (`parseChatReply` → segments, accepts `字幕：` too). Each segment is spoken as its own line.
- Chat has its own `settings.chat.model/effort` (default `haiku`; empty = follow Claude Code); `claude:set-model/effort` take a mode, `ModelSwitch` follows the visible view.
- Two Claude sessions: `work` (project) and `chat` (`SessionProfile` in `session.ts`: `main/chat.ts` prompt as Chloe, cwd `<tmp>/ai-avatar-chat` wiped on New chat, acceptEdits, `persistSession:false`). Events go out as `claude:event (ev, src)`; `send/interrupt` take a mode; permissions route by `hasPending(reqId)`. Chat replies are spoken by `narrator.handleChat` (every final text block, queued by audio length).
- Chloe's memory (`main/memory.ts`, `userData/memory/<character>.json`): facts + digest + recent entries; `promptBlock()` goes into the summarizer system prompt (`{{memory}}`) and the chat prompt, `recentBlock()` into every summarizer event; >30 entries → Haiku folds them in. Model-written lines are remembered, canned ones aren't.
- Narrator speaks on its own: `welcome()` when the app opens (always smiling, no entrance animation) and idle remarks (`speakOn.idle`, `idleMinutes`, only while the window is focused, interval doubling).
- Character tone lives in `characters/<id>/persona.md` + the prompt template in `settings.ts`: hostess register most of the time, fourth-wall/self-aware about one line in four; emotions `happy`/`pensive`/`uneasy` drive expressions and gaze.
- Shortcuts in use: Ctrl+O sessions, Ctrl+G git, Ctrl+E extensions, Ctrl+U usage, Ctrl+, settings, Ctrl+M mic; PlanReview binds Ctrl+Enter.
- Pose layers (menu damping, head look, gestures) are offsets on normalized bones applied between `mixer.update` and `vrm.update`. The viewer restores the animation's own pose (`basePose`) before every mixer update: three.js skips writing a track whose value didn't change, so without the restore an offset sticks and accumulates while a track holds still (caused periodic jumps and a runaway arm). Trigger a gesture with `store.playGesture(name)`.

## Agent SDK notes (0.3.x)

- Streaming-input session; send `SDKUserMessage` with string or content blocks (image/document base64).
- Runtime switches: `setModel`, `applyFlagSettings({effortLevel})`, `setPermissionMode`, `interrupt`.
- `supportedCommands()` lists **all** skills even when `Options.skills` narrows them — filter disabled ones yourself.
- `usage_EXPERIMENTAL_…()` gives 5h/7d utilization (experimental; may change), plus `rate_limit_event` messages.
- `result.total_cost_usd` and `modelUsage` are **cumulative per query()**; `result.usage` is per turn. Per-turn cost = difference (`turnCostUsd`).
- `ExitPlanMode` reaches `canUseTool` with `input.plan` (markdown) and `input.planFilePath`. Approve into a mode with `updatedPermissions: [{type:'setMode', mode, destination:'session'}]`; deny `message` is shown to Claude as feedback.
- `listSessions()` / `getSessionMessages()` / `renameSession()` / `deleteSession()`; some sessions lack `cwd` — omit `dir` then.
- Small helper queries: `tools: []`, `settingSources: []`, `persistSession: false`, `thinking: {type:'disabled'}` (thinking makes Haiku ~4× slower). Frame user text explicitly (`<<<…>>>`) or Haiku starts doing the task instead of transforming it.
