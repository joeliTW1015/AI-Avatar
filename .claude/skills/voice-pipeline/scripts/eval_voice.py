"""Score a character's synthesized voice against its real recordings.

Run in the GPT-SoVITS venv from the GPT-SoVITS checkout (needs the TTS server on :9880):
  cd services/tts/GPT-SoVITS && source .venv/bin/activate
  python ../../../.claude/skills/voice-pipeline/scripts/eval_voice.py <character> [--setup NAME=GPT,SOVITS ...]
      [--streaming 2]   (score audio from GPT-SoVITS streaming mode 1–3 instead of one-shot)

For each setup (default: the character's own weights, or base models) it synthesizes a fixed set of
lines with the character's reference clip, then reports per setup:
  sim       cosine similarity of ERes2NetV2 speaker embeddings to the centroid of the character's
            dataset clips (real clips score ~0.87 for Chloe; unrelated voices ~0.4)
  asr       share of words Whisper recovers (intelligibility)
  flatness  mean spectral flatness on voiced frames (higher = breathier / hoarser)
The same three numbers are printed for the real dataset clips as the target.
"""

import argparse
import glob
import json
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request
import wave

import numpy as np
import torch  # noqa: F401  (loads CUDA libs before faster-whisper)
import librosa

sys.path[:0] = [os.getcwd(), os.path.join(os.getcwd(), "GPT_SoVITS")]
from tools.my_utils import load_audio  # noqa: E402
from sv import SV  # noqa: E402
from faster_whisper import WhisperModel  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../.."))
API = "http://127.0.0.1:9880"
LINES = {
    "en": [
        "Of course. I'll take a look.",
        "The login bug is fixed, and all tests pass now. Nicely done.",
        "I need your approval for this step.",
        "Hello. This is how I sound now.",
    ],
    "zh": ["好的，我來看看。", "登入的錯誤修好了，測試也全部通過。", "這一步需要你的批准。"],
}
BASE = ("GPT_SoVITS/pretrained_models/s1v3.ckpt", "GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth")


def get(path):
    urllib.request.urlopen(API + path, timeout=180).read()


def synth(text, lang, voice, char_dir, out, streaming=0, split="cut0", speed=1.0):
    body = json.dumps({
        "text": text, "text_lang": lang,
        "ref_audio_path": os.path.join(char_dir, voice["refAudio"]),
        "prompt_text": voice["promptText"], "prompt_lang": voice["promptLang"],
        "text_split_method": split, "batch_size": 1, "speed_factor": speed, "media_type": "wav", "streaming_mode": streaming,
    }).encode()
    req = urllib.request.Request(API + "/tts", body, {"content-type": "application/json"})
    data = urllib.request.urlopen(req, timeout=180).read()
    if not streaming:
        with open(out, "wb") as f:
            f.write(data)
        return
    # Streaming sends an empty WAV header (sizes 0) followed by raw PCM; rewrite a proper file.
    sr = int.from_bytes(data[24:28], "little")
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(data[44:])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("character")
    ap.add_argument("--lang", default="en")
    ap.add_argument("--setup", action="append", default=[], help="NAME=gpt_path,sovits_path (repeatable)")
    ap.add_argument("--streaming", type=int, default=0, help="GPT-SoVITS streaming_mode (0 = off)")
    ap.add_argument("--split", default="cut0", help="text_split_method (the app streams with cut4 for English)")
    ap.add_argument("--lines", help="file with one test line per row (default: four short built-in lines)")
    ap.add_argument("--candidate", type=int, help="use voice/candidates/NN.wav as the reference clip")
    ap.add_argument("--speed", type=float, default=1.0, help="speed_factor (the app multiplies voice.speed in)")
    ap.add_argument("--repeat", type=int, default=1, help="synthesize every line N times (sampling is random)")
    args = ap.parse_args()

    char_dir = os.path.join(REPO, "characters", args.character)
    voice = json.load(open(os.path.join(char_dir, "character.json"), encoding="utf-8"))["voice"]
    if args.candidate:
        with open(os.path.join(char_dir, "voice/candidates/candidates.json"), encoding="utf-8") as f:
            cand = json.load(f)[args.candidate - 1]
        voice = {**voice, "refAudio": cand["file"], "promptText": cand["text"]}
    setups = {}
    for s in args.setup:
        name, paths = s.split("=", 1)
        setups[name] = tuple(paths.split(","))
    if not setups:
        if voice.get("gptWeights"):
            setups["finetuned"] = (os.path.join(char_dir, voice["gptWeights"]), os.path.join(char_dir, voice["sovitsWeights"]))
        setups["base"] = BASE

    lines = LINES[args.lang]
    if args.lines:
        with open(args.lines, encoding="utf-8") as f:
            lines = [ln.strip() for ln in f if ln.strip()]

    sv = SV("cuda", True)
    asr = WhisperModel("large-v3-turbo", device="cuda", compute_type="float16")

    def emb(p):
        w = torch.from_numpy(load_audio(p, 16000)).float().unsqueeze(0).cuda()
        e = sv.compute_embedding3(w).float().cpu().numpy()[0]
        return e / np.linalg.norm(e)

    def flat(p):
        y, sr = librosa.load(p, sr=32000)
        _, voiced, _ = librosa.pyin(y, fmin=80, fmax=500, sr=sr)
        fl = librosa.feature.spectral_flatness(y=y)[0]
        n = min(len(fl), len(voiced))
        return float(np.mean(fl[:n][voiced[:n]])) if voiced[:n].any() else float("nan")

    words = lambda t: re.findall(r"[a-z']+|[一-鿿]", t.lower())
    real = sorted(glob.glob(os.path.join(char_dir, "voice/dataset/wavs/*.wav")))
    if not real:
        sys.exit("no dataset clips; run extract-voice.sh first")
    centroid = np.mean([emb(p) for p in real], 0)
    centroid /= np.linalg.norm(centroid)
    print(f"{'real clips':14s} sim {np.median([emb(p) @ centroid for p in real[:40]]):.3f}   "
          f"flatness {np.nanmean([flat(p) for p in real[:20]]):.4f}")

    tmp = tempfile.mkdtemp(prefix="voice-eval-")
    for name, (gpt, sovits) in setups.items():
        get("/set_gpt_weights?weights_path=" + urllib.parse.quote(gpt))
        get("/set_sovits_weights?weights_path=" + urllib.parse.quote(sovits))
        sims, accs, fls = [], [], []
        missed = []
        for i, text in enumerate(lines * args.repeat):
            p = os.path.join(tmp, f"{name}_{i}.wav")
            synth(text, args.lang, voice, char_dir, p, args.streaming, args.split, args.speed)
            sims.append(emb(p) @ centroid)
            fls.append(flat(p))
            hyp = "".join(s.text for s in asr.transcribe(p, language=args.lang)[0])
            ref, got = words(text), set(words(hyp))
            accs.append(sum(w in got for w in ref) / max(1, len(ref)))
            lost = [w for w in ref if w not in got]
            if lost:
                missed.append(f"{i}: {' '.join(lost)}")
        print(f"{name:14s} sim {np.mean(sims):.3f}   asr {100 * np.mean(accs):3.0f}%   flatness {np.nanmean(fls):.4f}"
              f"   lines with lost words {len(missed)}/{len(accs)}")
        for m in missed[:8]:
            print(f"{'':16s}lost {m}")
    # The server's weights are global; put the character's own back so a running app keeps its voice.
    gpt, sovits = next(iter(setups.values()))
    get("/set_gpt_weights?weights_path=" + urllib.parse.quote(gpt))
    get("/set_sovits_weights?weights_path=" + urllib.parse.quote(sovits))
    print(f"wav files: {tmp}")


if __name__ == "__main__":
    main()
