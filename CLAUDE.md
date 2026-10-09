# CyberLife Assistant (AI Avatar)

**CyberLife Assistant** — Electron GUI for Claude Code (via `@anthropic-ai/claude-agent-sdk`) with a 3D VRM companion (default: Chloe
from *Detroit: Become Human*) who narrates short in-character summaries: English speech (local GPT-SoVITS)
+ Traditional Chinese subtitles. Light DBH-style HUD. Personal project; reply to the user in Traditional
Chinese, concise bullets.

## Layout

```
apps/desktop/          Electron + React + three.js app (all app code: src/main, src/preload, src/renderer, src/shared)
characters/<name>/     character.json, persona.md, model.vrm, animations, voice_ref.wav, voice/ (datasets, weights)
services/tts/          GPT-SoVITS install/start, extract-voice.sh, train-voice.sh
services/stt/          faster-whisper dictation server
services/avatar/       XPS → GLB (Blender) → VRM conversion
services/scenes/       fetch-scenes.sh: stage backgrounds → assets/scenes/ (gitignored); fetch-splats.sh: sample 3D scans → ~/AI_Avatar/Scenes/; build-lod.sh: big splat file / .zip → streamed Spark LoD .rad (installs Rust once)
services/music/        fetch-placeholder.sh: placeholder music → ~/AI_Avatar/Music/<Category>/
services/sfx/          fetch-dbh-sfx.sh: the game's notice + menu sounds → characters/_shared/sfx/ (gitignored)
services/desktop/      install.sh: build the AppImage, install launcher + icons (re-run after code changes)
docs/BACKLOG.md        ideas discussed but not built yet — check it before proposing new work
.claude/skills/        project skills — use them (below) instead of re-deriving workflows
```

## Commands

```bash
npm run dev                          # app (dev server)
npm run voice                        # TTS :9880 + STT :9881 by hand (the app also starts them itself)
services/desktop/install.sh          # package as AppImage → ~/Applications + app launcher
services/desktop/ship.sh "msg"        # check + commit + push + install (after every finished change)
cd apps/desktop && npm run typecheck && npm run lint && npx electron-vite build
services/avatar/convert-xps.sh chloe # rebuild Chloe's VRM (Blender at ~/.local/opt/blender)
```

No test suite: verify behaviour by driving the built app (skill `avatar-app-verify`).

## Skills — load the one that matches the task

- `avatar-feature-dev` — code map, recipes for IPC features / settings / panels, Agent SDK quirks, style rules
- `avatar-app-verify` — Playwright driver for the built app: steps, cropped screenshots, recipes, env quirks
- `chloe-avatar-pipeline` — model conversion, expression tuning (face grid), rig facts, LED
- `voice-pipeline` — TTS/STT services, voice extraction, fine-tuning, quality scoring, known fixes

## Rules

- Design: Detroit-Become-Human **light** UI (white/grey, 1px lines, one blue accent; amber = working, red = alert). No XP/levels/achievements; DBH-style narrative feedback (relationship ▲▼, software instability, chapter cards) is fine. Nav top-left, Objective top-right, permission modes in English (Ask / Accept Edits / Plan).
- Game-ripped assets and extracted voice data are personal use only and gitignored (`characters/*/source/`, `characters/*/voice/`, `characters/*/voice_ref.wav`, `characters/chloe/model.vrm`). Never commit or redistribute them.
- A finished feature or fix is shipped right away, without asking: `services/desktop/ship.sh "subject" ["body"…]` (typecheck + lint → commit → push → install; set `SHIP_TRAILER` to the commit trailer). Verify it first (skill `avatar-app-verify`). Anything else (experiments, half-done work) is not committed unless asked. Git features are tested in throwaway repos, never this one.
- Tests change `~/.config/ai-avatar/{settings.json,usage.jsonl}` and start servers on 9880/9881 (the app stops its own on quit) — clean up afterwards.
- Save tokens: crop screenshots, prefer `eval` over screenshots, read only the files a skill points to.

## Gotchas worth remembering

- zustand selectors must return stable references (`?? []` → infinite render loop, React #185).
- Never call `VRMUtils.combineSkeletons` (breaks skinning on the 448-bone Chloe rig).
- Small-model helper sessions: disable thinking, frame input explicitly, and use only the first answer frame per turn.
- `supportedCommands()` ignores `Options.skills`; disabled skills are filtered in `session.ts`.
- STT needs `import torch` before faster-whisper; GPT-SoVITS needs the CPU `torchcodec` build.
