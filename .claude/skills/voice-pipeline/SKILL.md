---
name: voice-pipeline
description: Work on the avatar's voice and speech — GPT-SoVITS TTS server, faster-whisper STT server for dictation, extracting a character's voice from a video/audio (UVR5, slicing, ASR, speaker filtering), fine-tuning GPT-SoVITS on the dataset, scoring voice quality (similarity / intelligibility / hoarseness), and the narrator's speech + subtitle settings. Use this whenever the user mentions 聲音、聲線、語音、TTS、STT、口音、沙啞、微調、配音、reference clip, dictation or transcription quality, or the services on ports 9880/9881.
---

# Voice pipeline

All Python runs in the GPT-SoVITS venv (`services/tts/GPT-SoVITS/.venv`, CUDA 12.8 wheels for the RTX 5060 Ti).
Extracted audio, datasets and fine-tuned weights live under `characters/<name>/voice/` (gitignored, personal use only).

## Services

| command | port | what |
|---|---|---|
| `npm run tts` | 9880 | GPT-SoVITS `api_v2.py` |
| `npm run stt` | 9881 | `services/stt/server.py`, faster-whisper large-v3-turbo |
| `npm run voice` | both | |

The app manages them itself (`main/services.ts`): TTS auto-starts with the app, STT starts on the first
dictation (Settings → Voice → Services shows status, logs, start/stop; `services.autoStart`). It only
stops processes it started. Check: `curl -s 127.0.0.1:9881/` → `{"ok": true}`; `ss -ltn | grep 988`.
The app sets model weights per character via `/set_gpt_weights` and `/set_sovits_weights` (global server state).

## Extract a voice from a video or file

```bash
services/tts/install.sh --with-uvr5          # once: UVR5 vocal-separation weights
uv tool install yt-dlp                       # once
services/tts/extract-voice.sh "<url or file>" <character> en
```

UVR5 HP2 → slicer → Whisper → ERes2NetV2 speaker filter (keeps the dominant voice) → top-5 reference
candidates in `voice/candidates/` (switchable in Settings → Character) and a dataset in `voice/dataset/`.
Downloading audio needs the user's go-ahead (state URL and size first).

## Fine-tune

```bash
# stop the TTS server first (training needs the GPU memory)
services/tts/train-voice.sh <character>        # v2ProPlus, SoVITS 8 + GPT 15 epochs, a few minutes
```

Writes `voice/models/{sovits.pth,gpt.ckpt}` and points `character.json` at them.
Flags: `--sovits-epochs N --gpt-epochs N --batch N`.

## Score quality (use numbers, not guesses — you can't listen)

```bash
cd services/tts/GPT-SoVITS && source .venv/bin/activate
python ../../../.claude/skills/voice-pipeline/scripts/eval_voice.py chloe
python ../../../.claude/skills/voice-pipeline/scripts/eval_voice.py chloe --setup a=GPT.ckpt,SOVITS.pth --setup b=…
python ../../../.claude/skills/voice-pipeline/scripts/eval_voice.py chloe --streaming 1   # score streamed audio
```

Needs the TTS server. Prints sim / asr / flatness per setup plus the real-clip target. Chloe baseline:
real 0.867 / flatness 0.0103; zero-shot v2 0.775 / 0.0251; fine-tuned 0.828 / 0.0170. Lower flatness =
less hoarse. Sampling is random: differences under ~0.01 sim / 0.005 flatness are noise, so compare
over several runs. It restores the character's weights at the end. Still ask the user to listen before calling it done.

## Known fixes (don't rediscover)

- `torchcodec` must be the **CPU** build (`uv pip install "torchcodec==0.11.*" --index-url https://pypi.org/simple`); the cu128 build needs NVIDIA NPP libs that aren't installed.
- faster-whisper outside GPT-SoVITS scripts needs `import torch` first, or it can't find `libcublas.so.12`.
- GPT-SoVITS's English front end drops dashes and ellipses (no pause: ~80 ms vs ~400 ms for a comma). `speakable()` in `tts/gptSovits.ts` rewrites them to commas/full stops before synthesis; prompts also ask for commas instead of dashes.
- GPT-SoVITS pads short fragments (`". Hello."`) when splitting; the client uses `cut0` for lines ≤25 English words / ≤40 CJK chars and `cut5` otherwise.
- Upstream prep scripts need `PYTHONPATH=<checkout>:<checkout>/GPT_SoVITS` (train_voice.py sets it).
- The first TTS request after a weight change is slow (~3–4 s); the app warms canned lines at startup.
- Streaming (`voice.streaming`): GPT-SoVITS `streaming_mode: 1` with sentence splits (`cut4` en / `cut3` zh)
  returns each sentence as it's ready — first audio ~0.2 s vs ~0.7 s, same quality. Modes 2/3 (token
  chunks) dropped ASR to ~80% and sounded hoarser; don't use them. The response is an empty WAV
  header (sample rate at byte 24) followed by raw 16-bit PCM.
- Lip sync (`voice.lipSync: 'visemes'`) estimates aa/ih/ou/ee/oh from band energies in `stage/lipSync.ts`;
  prototypes were fitted to Chloe's TTS voice — refit them (see the comment there) for a very different voice.

## Narration & dictation code

- `apps/desktop/src/main/narrator/` — when the avatar speaks; summarizer writes `{speech, subtitle, emotion, motion}` JSON; `clampText` enforces length.
- `apps/desktop/src/main/tts/gptSovits.ts` — synthesis, cache, warmup, per-character weights.
- `apps/desktop/src/main/voice/dictation.ts` — STT then Haiku clean-up; output is rejected (falls back to a regex clean) if it looks like an answer or a translation instead of a transcript.
- Small-model helpers (`claude/helper.ts`, `narrator/summarizer.ts`) answer from the assistant frame and ignore that turn's result frame — otherwise the next request receives the previous answer.
