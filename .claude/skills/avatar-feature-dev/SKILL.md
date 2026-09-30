---
name: avatar-feature-dev
description: Recipes for extending the AI Avatar Electron app — adding an IPC-backed feature (shared types → main handler → preload → renderer store/component), a new setting, a HUD panel or drawer in the Detroit-Become-Human light style, or anything touching the Claude Agent SDK session (models, effort, slash commands, attachments, sessions, MCP, skills, usage limits). Use this whenever you are about to add or change a feature in apps/desktop, wire a new button/panel/shortcut, or call a new Agent SDK API, so you follow the existing patterns instead of re-reading the whole codebase.
---

# Adding features to the AI Avatar app

Read only the files a recipe names; the map below replaces a codebase survey.

## Map (apps/desktop/src)

| area | files |
|---|---|
| contract | `shared/types.ts` — `ClaudeEvent`, `AvatarEvent`, `AppSettings`, `AppApi` (every IPC method) |
| main entry | `main/index.ts` — window, `avatar://` protocol, `Runtime` (character+tts+narrator), all `ipcMain.handle` |
| Claude | `main/claude/session.ts` (Agent SDK query, streaming input, permissions, model/effort, usage, MCP, restartInPlace), `history.ts` (transcript → events), `attachments.ts`, `helper.ts` (`askOnce`, `WarmHelper` small-model calls) |
| other main | `settings.ts` (userData JSON, deep merge, `onChange`), `character.ts`, `extensions.ts` (skills/plugins scan, `claude mcp` CLI), `git.ts`, `narrator/*`, `tts/gptSovits.ts`, `voice/dictation.ts` |
| preload | `preload/index.ts` — one line per `AppApi` method |
| renderer state | `renderer/src/store/store.ts` — zustand; `applyClaude(ev)` reducer, panel open flags, `restartSession()` |
| layout | `App.tsx` — stage (`Stage`, `NavBar`, `.stage-right` Objective+Toasts, `Subtitle`, `.stage-strip` status+`Meters`) + panel (`SessionBar`, `LogPanel`, `InputBar`) + overlays |
| HUD | `hud/*.tsx`; overlays: `SettingsPanel`, `ExtensionsPanel` (full-screen `.settings`), drawers: `SessionsPanel`, `GitPanel` (`.drawer`) |
| 3D | `stage/viewer.ts` (three + three-vrm, OrbitControls, LED, expressions), `Stage.tsx` |
| styles | `renderer/src/assets/main.css` — tokens at `:root` |

## Recipe: new IPC feature

1. `shared/types.ts`: add data types and the method to `AppApi` (+ a `ClaudeEvent` variant if main pushes updates).
2. Main: implement in the right module (new file if it's a new domain), register `ipcMain.handle('domain:verb', …)` in `index.ts` next to its siblings. Use `session.cwd` for project-relative work.
3. `preload/index.ts`: `method: (…) => ipcRenderer.invoke('domain:verb', …)`.
4. Renderer: call `window.api.method` from the component; for pushed events add a `case` to `applyClaude` in the store.
5. `npm run typecheck && npm run lint`, then verify with the `avatar-app-verify` skill.

Errors from `ipcMain.handle` reach the renderer as `Error invoking remote method '…': Error: msg`; strip that prefix before showing it (see `errText` in `ExtensionsPanel.tsx`).

## Recipe: new setting

Add the field to `AppSettings` (types) and `DEFAULT_SETTINGS` (`main/settings.ts`) — saved files are deep-merged over defaults, so old files keep working. Arrays replace, objects merge. React to changes in the `store.onChange` block in `index.ts`. UI goes in `SettingsPanel.tsx` using `Field`/`Toggle`/`Segmented`; `set(section, patch)` debounces saves.

## Recipe: panel or drawer

Copy the shape of `GitPanel.tsx` (drawer) or `ExtensionsPanel.tsx` (full overlay): an outer component that returns null unless `store.xxxOpen`, an inner one holding state; Escape closes via a capture-phase keydown listener; add the open flag + setter to the store, a `NavBar` entry, a shortcut in `App.tsx`, and `!st.xxxOpen` to the Escape-interrupt guard.

## Style (DBH light, no gamification)

White/grey panels, 1px `--hairline` borders, one accent `--signal` blue; amber = working, red = alert.
Labels: `.label` (Barlow Condensed, uppercase, tracked). Code/paths: `--font-mono`. Buttons: `.btn`, `.btn-primary`, `.btn-quiet`, danger via `data-danger="1"`. Toggles: `.toggle` markup. Toasts: `store.pushToast({label: 'UPPERCASE', detail, tone})`. No XP/levels/achievements.

## Pitfalls that already bit

- **zustand selectors must return stable values**: `s.x ?? []` creates a new array every render → React error #185 (infinite loop). Use a module constant (`NO_PINS`).
- Lint forbids `setState` synchronously in effects and writing refs during render: derive state, key-remount (`<Stage key={characterRev}>`), or update refs inside `useEffect`.
- A module exporting a component must not export non-components (react-refresh); put helpers in a `.ts` file.
- Main is ESM (`"type": "module"`): use `import.meta.url`, preload is `index.mjs`.
- The CLI starts with the app (eager `session.start`) so capabilities are known; the SDK's `system/init` only arrives after the first prompt.

## Agent SDK notes (0.3.x)

- Streaming-input session; send `SDKUserMessage` with string or content blocks (image/document base64).
- Runtime switches: `setModel`, `applyFlagSettings({effortLevel})`, `setPermissionMode`, `interrupt`.
- `supportedCommands()` lists **all** skills even when `Options.skills` narrows them — filter disabled ones yourself.
- `usage_EXPERIMENTAL_…()` gives 5h/7d utilization (experimental; may change), plus `rate_limit_event` messages.
- `listSessions()` / `getSessionMessages()` / `renameSession()` / `deleteSession()`; some sessions lack `cwd` — omit `dir` then.
- Small helper queries: `tools: []`, `settingSources: []`, `persistSession: false`, `thinking: {type:'disabled'}` (thinking makes Haiku ~4× slower). Frame user text explicitly (`<<<…>>>`) or Haiku starts doing the task instead of transforming it.
