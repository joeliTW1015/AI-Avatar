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
| main entry | `main/index.ts` — windows, tray, `avatar://` protocol, `Runtime` (character+tts+narrator), all `ipcMain.handle`; `send()` routes events (below); `main/pet.ts` pet window |
| Claude | `main/claude/workTabs.ts` (project tabs: one `ClaudeSession` each, active tab, `tabs.json` restore, `replay(id)` = cached history + last context reading), `limits.ts` (`LimitsTracker`: the only source of the 5H/Week meters — every session's events go through `observe()`, merged per window, polled via any running session, retried every 3 s until the first answer, re-polled at `resetsAt`; cleared only after 3 "unavailable" answers), `main/claude/session.ts` (Agent SDK query, streaming input, permissions, model/effort, usage, MCP, restartInPlace), `history.ts` (transcript → events), `attachments.ts`, `helper.ts` (`askOnce`, `WarmHelper` small-model calls) |
| other main | `settings.ts` (userData JSON, deep merge, `onChange`), `character.ts`, `extensions.ts` (skills/plugins scan, `claude mcp` CLI), `claudeConfig.ts` (CLAUDE.md/auto-memory with a path whitelist, hooks in settings*.json), `git.ts`, `services.ts` (spawns/stops TTS+STT start scripts), `usageLog.ts` (`usage.jsonl`, per-day totals), `narrator/*`, `tts/gptSovits.ts` (one-shot + sentence streaming), `voice/dictation.ts`; desktop notifications in `index.ts` (`notify`, only when unfocused) |
| preload | `preload/index.ts` — one line per `AppApi` method |
| renderer state | `renderer/src/store/store.ts` — zustand; `applyClaude(ev, src)` → pure `reduceLog()`; the visible session's log is top-level (`s.items`, `s.busy`…), the other in `s.stash[mode]`; `view` = work/chat, `switchView()`, `sessionBusy(s, m)`, `restartSession()` |
| layout | `main.tsx` picks `App` or `PetApp` (`#pet`); both call `store/bridge.ts` `useBridge()` for subscriptions. `App.tsx` — stage (`Stage`, `NavBar`, `.stage-right` Objective+Toasts, `Subtitle`, `.stage-strip` status+`Meters`) + panel (`SessionBar`, `LogPanel`, `InputBar`) + overlays |
| HUD | `hud/*.tsx`; overlays: `SettingsPanel`, `ExtensionsPanel` (MCP/Skills/Plugins + `ConfigTabs` Memory/Hooks), `PlanReview` (ExitPlanMode), `PermissionDial` (+ `DiffView`/`diffInput.ts` for file tools); drawers: `SessionsPanel`, `GitPanel`, `UsagePanel` (`.drawer`); `ServicesControl` (Settings → Voice) |
| 3D | `stage/faceRig.ts` (runtime face bones: jaw spring, lip taper, cheeks, nostrils), `stage/viewer.ts` (three + three-vrm, OrbitControls, LED, gaze: occasional cursor glances, eye contact, mood glances), `led.ts` (temple LED: circling arc, per-status speed/flash), `menuLook.ts` (the game's main-menu shot: window-light background, lights, bloom/grade, framing constants, idle damping — `ui.stageLook`), `expressions.ts` (emotions, blink, visemes, micro-expressions), `lipSync.ts` (playback, streaming PCM; phoneme timeline → 13 shapes + jaw, spectrum fallback; `pitch()`), `speechStreams.ts` (say-chunk buffer), `gestures.ts` (procedural nod/shake/bow/lookDown + think pose), `Stage.tsx` |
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
- Talk mode: renderer singleton in `voice/talk.ts` (`startTalk/stopTalk/toggleTalk`, store `talk` state, LED `listening`); main tracks `talkWanted` (`voice:talk`) so the pet/main window take it over, and `narrator.talkActive` reads permission requests aloud (`requestLine`). Barge-in calls `viewer.stopSpeaking()` + `window.api.hush()` (narrator `hushGen` drops queued lines). Voice approvals never apply to `isRisky()` requests (destructive Bash, files outside the project, delete-ish tools) — she says the `needsClick` line.
- Speech timing: `say`/`say-chunk` carry an optional `track` (`SpeechTrack`: IPA onsets + f0) from `main/tts/phonemes.ts`; the renderer turns it into AudioContext times when it schedules the audio. Everything degrades to the spectrum lip sync when it's missing.
- Model output formats: narrator JSON `{"lines":[{speech,subtitle,emotion}],"motion"}` (one emotion per sentence; `parseLine` also takes the old single form); chat replies `[emotion] text` + `Subtitle: …` per segment (`parseChatReply` → segments, accepts `字幕：` too). Each segment is spoken as its own line.
- Chat has its own `settings.chat.model/effort` (default `haiku`; empty = follow Claude Code); `claude:set-model/effort` take a mode, `ModelSwitch` follows the visible view.
- **Project tabs**: work runs one `ClaudeSession` per tab (`WorkTabs`); project-scoped IPC (git, extensions, rewind, set-mode/model, sessions:open) acts on `tabs.active()`. Events go out as `claude:event (ev, 'work', tabId)`; the store keys logs by `'chat'` or tab id (`stash: Record<string, LogState>`, visible key = `view === 'chat' ? 'chat' : activeTab`, `logOf(s, key)`), and `LogState` carries per-tab `mode` and `unread`. Switch with `switchTab(id)` (store + main). Permission requests carry `tab`; the dial/plan review label other tabs' requests. Narrator turns are per tab: background tabs get no ack/tool lines, and their reports must open with the project name. Restored tabs resume lazily; the active tab's startup `history` is cached in main (`tabs:history`) because it is sent before the window listens.
- Permission modes in the UI: Ask / Accept Edits / Plan / Auto (`'auto'`: the CLI's classifier approves or denies each request). A refused `setPermissionMode` reverts the store mode with a toast. `bypassPermissions` is deliberately not offered.
- Clock times in prompts and memory come from `main/timeOfDay.ts` (`clock()` → "11:05 AM, late morning, Thursday"); a bare 24-hour time made the model mix up AM and PM.
- Token overhead: every small-model call (`askOnce`, `WarmHelper`, the summarizer) reports its result frame through `claude/helperUsage.ts` `meterResult(kind, …)` into `usage.jsonl` (`k:'helper'`); the Usage panel shows them as "App overhead". Chat starts as a light session (`SessionProfile.light`: own prompt, no tools, no settings ≈ 8k tokens/turn vs 20–50k); when the model answers exactly `[tools]` (`NEEDS_TOOLS`) main resumes the same transcript as a full Claude Code session and re-sends the message silently (`send(..., echo=false)`); New chat goes back to light and deletes the old transcript. The narrator helper restarts every 8 turns and gets a 1200-char excerpt.
- Interface sounds: `hud/sfx.ts` synthesizes them with Web Audio (no game audio files); `hud/useSfx.ts` (used by App and PetApp) plays them from store changes — toasts by label/tone, new permission requests, overlay open/close, tab switch, talk/dictation start/stop — plus hover ticks on menu-like controls and clicks. Only the visible window plays. Setting `ui.sfx {enabled, volume}`.
- Two Claude session kinds: `work` (project tabs) and `chat` (`SessionProfile` in `session.ts`: `main/chat.ts` prompt as Chloe, cwd `<tmp>/ai-avatar-chat` wiped on New chat, acceptEdits, `persistSession:false`). Events go out as `claude:event (ev, src)`; `send/interrupt` take a mode; permissions route by `hasPending(reqId)`. Chat replies are spoken by `narrator.handleChat` (every final text block, queued by audio length).
- Chloe's memory (`main/memory.ts`, `userData/memory/<character>.json`): facts + digest + recent entries; `promptBlock()` goes into the summarizer system prompt (`{{memory}}`) and the chat prompt, `recentBlock()` into every summarizer event; >30 entries → Haiku folds them in. Model-written lines are remembered, canned ones aren't.
- Narrator lines are strictly sequential: `say()` queues on `lineChain` and returns only after the renderer reports the line played (`Stage` → `window.api.speechDone(id)` → `narrator.speechEnded`; fallback timer if it never does). Canned lines are skipped while anything is queued or playing. (Estimating the end from audio length let the next line start early and cut the current one off.) `hush()` (barge-in) releases everything.
- Narrator speaks on its own: `welcome()` when the app opens (always smiling, no entrance animation) and idle remarks (`speakOn.idle`, `idleMinutes`, only while the window is focused, interval doubling). Each idle remark gets one `IDLE_TOPICS` entry (never the previous one) and the last 5 idle lines; the clock is only given at unusual hours (23:00–06:00, at most every 3 h) — otherwise the prompt says not to mention the time.
- Character tone lives in `characters/<id>/persona.md` + the prompt template in `settings.ts`: hostess register most of the time, fourth-wall/self-aware about one line in four; emotions `happy`/`pensive`/`uneasy` drive expressions and gaze.
- Shortcuts in use: Ctrl+O sessions, Ctrl+G git, Ctrl+E extensions, Ctrl+U usage, Ctrl+, settings, Ctrl+M dictation (stops itself after a pause), Ctrl+Shift+M talk mode, Ctrl+J work/chat, Ctrl+P pet mode, Ctrl+T/Ctrl+W new/close tab, Ctrl+Tab and Ctrl+1…9 switch tabs (Ctrl+W is caught in main's `before-input-event` — the default menu would close the window); PlanReview binds Ctrl+Enter. App-local slash commands (`/rewind`, `/pet`) live in `hud/commands.ts` `LOCAL_COMMANDS` and never reach the CLI.
- **Rewind**: the work session runs with `enableFileCheckpointing`; `send()` stamps each user message with our own `uuid` (the CLI stores it under that id) and the event carries `prevUuid` (last chain entry before it; `history.ts` fills both for reopened transcripts). `session.rewind()` = `q.rewindFiles(uuid)` and/or restart with `resume + resumeSessionAt: prevUuid + forkSession` (new session id arrives with the next init). The IPC handler also drops the rewound exchange from Chloe's memory (`memory.forgetFrom`) and resets the summarizer, or she comments on turns that no longer exist. UI: `LogPanel` REWIND button → `RewindDialog` (dry run first) → `rewindTo()` in the store (cuts the log, `setDraft` refills the input).
- **Pet mode**: `PetWindow` is frameless, transparent and **fixed-size** (COSMIC tiles resizable windows; sizes come from Settings presets, `ui.pet`). Wayland ignores `setAlwaysOnTop`/positions — users set "Always on top" via the compositor (title `AI Avatar Pet`). While it is open the main window is hidden; `send()` broadcasts state to every window but sends `avatar:event` only to the pet, so speech plays once. `Stage variant="pet"` forces the studio look (transparent), disables OrbitControls, uses `PET_FRAME` framing and no think pose. Test it with `mainEval`: find the window whose URL ends in `#pet`, `executeJavaScript` in it, `capturePage()` for screenshots (transparent pixels come out black).
- Pose layers (menu damping, head look, gestures) are offsets on normalized bones applied between `mixer.update` and `vrm.update`. The viewer restores the animation's own pose (`basePose`) before every mixer update: three.js skips writing a track whose value didn't change, so without the restore an offset sticks and accumulates while a track holds still (caused periodic jumps and a runaway arm). Trigger a gesture with `store.playGesture(name)`.

## Agent SDK notes (0.3.x)

- Streaming-input session; send `SDKUserMessage` with string or content blocks (image/document base64).
- Runtime switches: `setModel`, `applyFlagSettings({effortLevel})`, `setPermissionMode`, `interrupt`.
- `supportedCommands()` lists **all** skills even when `Options.skills` narrows them — filter disabled ones yourself.
- `usage_EXPERIMENTAL_…()` gives 5h/7d utilization (experimental; may change), plus `rate_limit_event` messages — each carries **one** window (`rateLimitType`), so never replace both meters with it (`ClaudeSession.fetchLimits()` + `LimitsTracker`).
- The `system/init` message only arrives with the first prompt; anything needed at launch (context meter: `getContextUsage` in `start()`, usage poll) must not wait for it.
- Durations shown to the user use `shared/format.ts` `formatDuration` (H:MM:SS); spoken ones `spokenDuration` ("12 min 4 s").
- `result.total_cost_usd` and `modelUsage` are **cumulative per query()**; `result.usage` is per turn. Per-turn cost = difference (`turnCostUsd`).
- `ExitPlanMode` reaches `canUseTool` with `input.plan` (markdown) and `input.planFilePath`. Approve into a mode with `updatedPermissions: [{type:'setMode', mode, destination:'session'}]`; deny `message` is shown to Claude as feedback.
- `listSessions()` / `getSessionMessages()` / `renameSession()` / `deleteSession()`; some sessions lack `cwd` — omit `dir` then.
- Small helper queries: `tools: []`, `settingSources: []`, `persistSession: false`, `thinking: {type:'disabled'}` (thinking makes Haiku ~4× slower). Frame user text explicitly (`<<<…>>>`) or Haiku starts doing the task instead of transforming it.
