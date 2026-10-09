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
| `npm run stt` | 9881 | `services/stt/server.py`: `/transcribe` (faster-whisper large-v3-turbo, loaded on first use) and `/phonemes` (wav2vec2 IPA phonemes + pitch for lip sync, ~0.9 GB VRAM) |
| `npm run voice` | both | |

The app manages them itself (`main/services.ts`): TTS auto-starts with the app, STT too when
`voice.lipSync` is `phonemes` (the default), otherwise on the first dictation (Settings → Voice → Services shows status, logs, start/stop; `services.autoStart`). It only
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

Needs the TTS server. Prints sim / asr / flatness per setup plus the real-clip target.
The four built-in lines are short; for dropped words use `--lines FILE --repeat 2 --streaming 1 --split cut4`
(app-like) and read the `lost` list (Whisper writes digits and misspells names: "four", "Claude" there are
not real drops). `--candidate N` tries another reference clip, `--speed` a speed factor. Chloe baseline:
real 0.867 / flatness 0.0103; zero-shot v2 0.775 / 0.0251; fine-tuned 0.828 / 0.0170. Lower flatness =
less hoarse. Sampling is random: differences under ~0.01 sim / 0.005 flatness are noise, so compare
over several runs. It restores the character's weights at the end. Still ask the user to listen before calling it done.

## Known fixes (don't rediscover)

- `torchcodec` must be the **CPU** build (`uv pip install "torchcodec==0.11.*" --index-url https://pypi.org/simple`); the cu128 build needs NVIDIA NPP libs that aren't installed.
- faster-whisper outside GPT-SoVITS scripts needs `import torch` first, or it can't find `libcublas.so.12`.
- GPT-SoVITS's English front end misreads digits ("2:53 AM" → "to fifty-fria, I am"): `speakable()` spells
  times, am/pm, percentages, degrees, years, decimals and model numbers (RK800) as words first.
- GPT-SoVITS's English front end drops dashes and ellipses (no pause: ~80 ms vs ~400 ms for a comma). `speakable()` in `tts/gptSovits.ts` rewrites them to commas/full stops before synthesis; prompts also ask for commas instead of dashes.
- GPT-SoVITS pads short fragments (`". Hello."`) when splitting; the client uses `cut0` for lines ≤25 English words / ≤40 CJK chars and `cut5` otherwise.
- Upstream prep scripts need `PYTHONPATH=<checkout>:<checkout>/GPT_SoVITS` (train_voice.py sets it).
- The first TTS request after a weight change is slow (~3–4 s); the app warms canned lines at startup.
- Streaming (`voice.streaming`): GPT-SoVITS `streaming_mode: 1` with sentence splits (`cut4` en / `cut3` zh)
  returns each sentence as it's ready — first audio ~0.2 s vs ~0.7 s, same quality. Modes 2/3 (token
  chunks) dropped ASR to ~80% and sounded hoarser; don't use them. The response is an empty WAV
  header (sample rate at byte 24) followed by raw 16-bit PCM.
- Phoneme lip sync (`voice.lipSync: 'phonemes'`, English speech only): `POST /phonemes?sr=&ctx=` takes 16-bit
  PCM with `ctx` seconds of the previous chunk in front and returns CTC phoneme onsets (`facebook/wav2vec2-lv-60-espeak-cv-ft`,
  greedy, 20 ms frames; `vocab.json` only, no phonemizer) and an autocorrelation f0 track. `main/tts/phonemes.ts`
  calls it per streamed chunk (300 ms timeout; a failure just sends the chunk without a track) and once per cached WAV.
  ~15 ms per 1 s chunk once warm. The first phoneme of each chunk is less reliable — fine for mouth shapes.
- `/transcribe?language=auto` detects the language without a prompt first: the Chinese initial prompt made Whisper
  *translate* English speech into Chinese. If zh probability > `ZH_MIN_PROB` (0.2; accented Chinese only scores
  ~0.35, English ~0) it re-runs with `language=zh` + the prompt (Traditional output). `beam` (default 5) — talk mode
  uses 1 (~0.45 s per English sentence warm). `GET /warmup` loads Whisper (it is lazy).
- Talk mode detects speech with **Silero VAD** in the STT service (`POST /vad`, 16 kHz int16 in 128 ms blocks via
  main's `voice:vad`; `voice/silero.ts` streams, `Vad.updateProb` uses p ≥ 0.5 to start, ≥ 0.35 to continue). On the
  noisy test clips it found every utterance with no false triggers, where the energy+voicing detector below either cut
  sentences at soft endings or merged noise into them; that detector is only the fallback when the service is down
  (and dictation still uses it). A cut utterance is transcribed at once but held `HOLD_MS` (0.6 s) before sending — if
  the user starts again it is joined to the next part (thinking pauses no longer split a sentence).
- Talk mode (renderer `voice/`): `Mic` (ScriptProcessor — the CSP blocks blob AudioWorklets — with a 3 s pre-roll),
  `Vad` built for noisy rooms: noise floor = 15th percentile of the last 8 s (learned even while talking); a frame is
  speech when it is > 2× the floor *and* voiced (`voicingOf`: autocorrelation peak at 70–400 Hz on a 100–900 Hz
  band-pass — without the band-pass, fan rumble scores as "voiced"; pre-emphasis kills real voicing too); an utterance
  ends after `silenceMs` without speech frames (not when the level falls, which never happens with a fan) or at 20 s;
  bursts with < 0.3 s of voiced sound are dropped as noise. Tune offline: `node --experimental-transform-types` can
  import `vad.ts` directly — mix TTS clips with noise at 5–10 dB SNR and replay frames of 2048 @ 48 kHz. Chromium's
  fake mic beeps after a `%noloop` file ends (that's the "voice" heard at the end of fake-mic runs).
  The rest of the loop: `talk.ts` loop: utterance → `transcribe(wav, {raw, beam:1})` →
  `handleUtterance` (voice approval via `approval.ts`, else send to the view). Barge-in gates the mic by her own
  output (`viewer.speechOutput()`) × a learned echo ratio; on trigger it reaches back to the ungated onset so the
  first words survive. Fake-mic tests can't reproduce real echo — ask the user to try speakers + mic.
  `hud/TalkIndicator.tsx` shows the stage, a live dB meter with the trigger mark (`talkMeter`, redrawn per frame
  without React state) and a note for every outcome (heard text, too short, no words, too quiet, STT error, no
  audio from the mic) — never drop an utterance silently.
- Spectrum lip sync (`voice.lipSync: 'visemes'`, and the fallback) estimates aa/ih/ou/ee/oh from band energies in `stage/lipSync.ts`;
  prototypes were fitted to Chloe's TTS voice — refit them (see the comment there) for a very different voice.

## Narration & dictation code

- `apps/desktop/src/main/narrator/` — when the avatar speaks; summarizer writes `{speech, subtitle, emotion, motion}` JSON; `clampText` enforces length.
- `apps/desktop/src/main/tts/gptSovits.ts` — synthesis, cache, warmup, per-character weights.
- `apps/desktop/src/main/voice/dictation.ts` — STT then Haiku clean-up; output is rejected (falls back to a regex clean) if it looks like an answer or a translation instead of a transcript.
- Small-model helpers (`claude/helper.ts`, `narrator/summarizer.ts`) answer from the assistant frame and ignore that turn's result frame — otherwise the next request receives the previous answer.
