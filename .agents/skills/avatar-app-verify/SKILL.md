---
name: avatar-app-verify
description: Launch and drive the AI Avatar Electron app headlessly with Playwright to verify a change end to end — take cropped screenshots, send prompts to Claude, approve/deny the permission dial, open panels (Sessions, Git, Extensions, Settings), check narration events, dictation, camera and expressions. Use this whenever you have changed anything under apps/desktop and need to see it working, whenever the user asks to test/check/screenshot the app, or before reporting a UI or IPC feature as done — even if they only say "確認一下" or "跑跑看".
---

# Verify the AI Avatar app

The app can't be seen through the built-in browser (no WebGL there, and it's Electron). Use the bundled
driver instead: it launches the built app, runs a list of steps, and prints only what matters
(avatar speech events, errors, eval results, screenshot paths).

## 1. Build, then drive

```bash
cd apps/desktop && npm run typecheck && npm run lint && npx electron-vite build
node .agents/skills/avatar-app-verify/scripts/drive.mjs '<steps JSON>'
```

The driver runs `out/` (the build), not the dev server — always rebuild after edits.
Screenshots land in `$SHOTS` (default `/tmp/ai-avatar-shots`).

## 2. Step reference

Each step is an object; keys run in this order: `wait`, `type`, `fill`, `key`, `click`, `mouse`, `waitFor`,
`approveUntilResult`/`denyUntilResult`, `dictateFile`, `eval`, `mainEval`, `shot`.

| key | meaning |
|---|---|
| `wait: ms` | sleep (start with ~8000 so the model and CLI are ready) |
| `type: "text"` | fill the input and press Enter (sends to Claude) |
| `fill: ["selector", "text"]` | fill another field (e.g. `.plan-foot textarea`) |
| `key: "Control+g"` | keypress (`Control+o` Sessions, `Control+g` Git, `Control+e` Extensions, `Control+u` Usage, `Control+Comma` Settings, `Control+m` mic, `Escape`) |
| `click: "selector"` | Playwright selector, e.g. `button:has-text(\"Generate message\")` |
| `mouse: [["move",x,y,steps?],["down"],["up"],["dblclick",x,y],["wait",ms]]` | real pointer input in CSS px (drags, double-clicks); `sendInputEvent` drags do not reach React pointer handlers |
| `waitFor: "selector"`, `timeout` | e.g. `.entry-result` = the turn finished |
| `approveUntilResult` / `denyUntilResult` | answer every permission dial until a new result appears (plans need `click` on `button:has-text(\"Approve · Accept Edits\")`) |
| `dictateFile: "/path.wav"` | run the dictation pipeline (STT + polish) on a file |
| `eval: "js"` | evaluate in the renderer; `window.api.*` and `window.__viewer` are available |
| `mainEval: "({ app, BrowserWindow }) => …"` | evaluate in the main process with the electron module |
| `shot: "name"`, `crop: [x0,y0,x1,y1]` or `"face"`/`"eyes"`/`"mouth"` | screenshot; crop is fractions of the window, or a box around the head's projected position (use these for face checks — the window size changes between launches) |

**Save tokens with crops.** A full screenshot costs far more than a crop. Crop to the region you are checking:
- stage (character + HUD): `[0,0,0.6,1]`
- log panel: `[0.6,0,1,1]`
- input bar: `[0.6,0.85,1,1]`
- top HUD (nav + objective): `[0,0,0.6,0.2]`
- bottom HUD (status + meters): `[0,0.85,0.6,1]`

Prefer `eval` over screenshots when a value answers the question (e.g. read `.entry-text` text, a store value, `window.api.getSettings()`).

## 3. Recipes

```bash
D=.agents/skills/avatar-app-verify/scripts/drive.mjs
# A full turn with narration (prints AVATAR say … | subtitle, audio:N bytes when TTS is up)
node $D '[{"wait":8000},{"type":"用一句話介紹這個專案"},{"waitFor":".entry-result"},{"wait":4000,"shot":"turn","crop":[0,0,0.6,1]}]'
# Permission flow
node $D '[{"wait":8000},{"type":"在 /tmp/x 建立 a.txt"},{"denyUntilResult":true},{"eval":"[...document.querySelectorAll(\".entry-text\")].map(e=>e.innerText).join(\" / \")"}]'
# Panels
node $D '[{"wait":8000},{"key":"Control+g"},{"wait":2000,"shot":"git","crop":[0,0,0.35,1]}]'
# Camera: dblclick on the canvas resets framing; window.__viewer.camera / .controls for exact checks
# Expressions: use chloe-avatar-pipeline's face_grid.sh
```

Useful `window.api` calls: `getSettings/updateSettings`, `getCapabilities` (models, slash commands), `getLimits`,
`listSessions`, `listMcp`, `listSkills`, `gitStatus`, `previewVoice()`, `transcribe(buffer)`.
Store: `window.__store` is the zustand store — `getState().setQuestion(…)`, `setState({ permissions: [{ reqId, toolName: 'AskUserQuestion' | 'ExitPlanMode' | 'Bash', input, tab: getState().activeTab }] })` etc. put any card or form on screen without Claude.
Contrast: `scripts/contrast.js` is an expression `(min = 3) => [...]` listing visible text / input values / placeholders below that WCAG ratio; strip its leading `//` lines and evaluate it in each state, with a light and a dark scene (`ui.scene: 'color-midnight'`).
Debug hook: `window.__viewer.setExpressionOverride(name, weight|null)`, `.playMotion('nod'|'bow'|…)`, `.setBusy(true)` (think pose), `.gestures.look`, `.head`, `.idle`, `.camera`, `.controls`.
Notifications only fire while unfocused: in `mainEval` set `BrowserWindow.getAllWindows()[0].isFocused = () => false` and wrap `Notification.prototype.show` to record titles.
Speech events: `window.api.onAvatarEvent` sees `say` (with `stream: true`), then `say-chunk` (PCM) and `say-end`.

Git tests: never commit in this repo — make a throwaway repo with a bare remote under the scratchpad and set `AVATAR_CWD` to it.
Wake word: with a fake microphone file (silence + "Hey Chloe, …" made with the TTS), set `window.__wakeLog = []` and read it back; the file starts playing at launch, so leave a few seconds of leading silence. Chromium's noise suppression garbles TTS speech a little, so judge the pipeline by the log, not by exact words. A running installed app owns 9880/9881: start a scratch STT with `PORT=9891` and point `dictation.endpoint` at it in the scratch `--user-data-dir` settings.
Fake microphone: `EXTRA_ARGS="--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=/path/48k_mono.wav%noloop"`; record longer than the clip.

## 4. Environment quirks

- The window manager tiles windows (Pop!_OS): the window ends up ~1271×1356 CSS px at DPR 1.5 regardless of `setBounds`. Crops are fractions, so they still work.
- The app starts TTS itself (≈6 s) and STT on the first dictation, and stops both on quit; wait for `servicesStatus()` to report `ready` before timing speech. Without TTS the avatar mimes speech with subtitles.
- **Isolate tests**: `EXTRA_ARGS="--user-data-dir=<scratch dir>"` gives the driven app its own settings, usage log and Chloe memory, so tests never touch the user's (and fake facts never enter her memory).
- Tests write `~/.config/ai-avatar/settings.json` and `usage.jsonl`. Delete them afterwards (`rm -f ~/.config/ai-avatar/{settings.json,usage.jsonl}`) unless the user wants them kept.
- The driven app stops the servers it started when it quits. **Never kill 9880/9881 by port**: if the user
  has the app open (`pgrep -f "electron-vite dev"`), those servers belong to it. Only kill servers you
  started by hand, by PID. Same for `~/.config/ai-avatar/*`: don't delete it while the user's app runs.
- Each launch spawns a Claude Code session in `AVATAR_CWD`, which appears in the user's session list; prompts cost real usage, so keep test prompts short.

## Study-page tests

- Make a test PDF with Electron's `webContents.printToPDF` or `soffice -env:UserInstallation=file:///tmp/lo-test --headless --convert-to pdf` (no downloads); create the session with `window.api.createSession({name, mode:'study', folder})` (or `doc` for a single-file one); reopen a closed one with `window.api.openAppSession(id)`.
- Disk sync: change files from the driver with `mainEval` + `process.getBuiltinModule('fs')` (append, copy, `renameSync`, `rmSync`), wait ~2.5 s, then read `.file-tab` flags (`UPDATED`, `DELETED`, `data-preview`) and `.tree-row` texts; run once more with `AVATAR_STUDY_POLL=1` for the polling fallback.
- Programmatic text selection only sticks after `document.activeElement.blur()` (the chat textarea has focus; Chromium then reports an empty document selection). Select a `.textLayer span` / `.md-page p` with a Range, then dispatch `mouseup` on `.reader-doc` to get the selection bar.
- Drags (Capture, the panel resizer): `mainEval` + `webContents.sendInputEvent` with `modifiers: ['leftButtonDown']` on every `mouseMove`, and keep coordinates inside the window.
- Save dialogs: stub them in `mainEval` (`dialog.showSaveDialog = async () => ({ canceled: false, filePath })`).
- Tests create `~/AI_Avatar/<Chat|Study>/…`: delete the test sessions through `window.api.deleteAppSession` (also removes their transcripts), then remove the empty folders.
