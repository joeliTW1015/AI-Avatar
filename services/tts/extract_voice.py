"""Build a voice reference (and a fine-tuning dataset) for one speaker from a long recording.

Pipeline: UVR5 vocal isolation -> silence slicing -> Whisper ASR -> speaker-embedding filter
(keep the dominant voice) -> pick the best 3-10 s reference clip for GPT-SoVITS zero-shot.

Run inside the GPT-SoVITS venv with the GPT-SoVITS checkout as the working directory
(extract-voice.sh does both). Outputs, under --out:
  work/          intermediate audio
  dataset/       kept slices + <speaker>.list (GPT-SoVITS training format) + meta.json
  candidates/    top reference candidates + candidates.json
and writes <character>/voice_ref.wav plus voice.promptText/promptLang in character.json.
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys

import numpy as np
import torch
from scipy.io import wavfile

ROOT = os.getcwd()
sys.path[:0] = [ROOT, os.path.join(ROOT, "GPT_SoVITS"), os.path.join(ROOT, "tools", "uvr5")]

from tools.my_utils import load_audio  # noqa: E402
from tools.slicer2 import Slicer  # noqa: E402

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
SR = 32000
REF_MIN_S, REF_MAX_S = 4.0, 9.0  # GPT-SoVITS accepts 3-10 s; stay inside with margin


def log(msg: str) -> None:
    print(f"[extract] {msg}", flush=True)


def isolate_vocals(src: str, work: str) -> str:
    """UVR5 HP2 keeps all vocals and drops music/SFX. Returns the vocal track path."""
    out_dir = os.path.join(work, "uvr5")
    existing = glob.glob(os.path.join(out_dir, "vocal_*"))
    if existing:
        log(f"vocals already isolated: {existing[0]}")
        return existing[0]
    from vr import AudioPre

    stereo = os.path.join(work, "input_44k.wav")
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", src, "-ac", "2", "-ar", "44100", stereo],
        check=True,
    )
    # UVR5 holds the whole spectrogram in RAM (~19 GB for an hour, enough to get OOM-killed):
    # separate in 5-minute parts and join the vocals.
    parts_in = os.path.join(work, "parts")
    parts_out = os.path.join(work, "uvr5_parts")
    shutil.rmtree(parts_in, ignore_errors=True)
    shutil.rmtree(parts_out, ignore_errors=True)
    os.makedirs(parts_in)
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", stereo, "-f", "segment", "-segment_time", "300",
         "-c", "copy", os.path.join(parts_in, "part%03d.wav")],
        check=True,
    )
    parts = sorted(glob.glob(os.path.join(parts_in, "part*.wav")))
    log(f"isolating vocals with UVR5 HP2 ({len(parts)} parts) ...")
    pre = AudioPre(
        agg=10,
        model_path=os.path.join(ROOT, "tools/uvr5/uvr5_weights/HP2_all_vocals.pth"),
        device=DEVICE,
        is_half=DEVICE == "cuda",
    )
    vocals = []
    for part in parts:
        dst = os.path.join(parts_out, os.path.splitext(os.path.basename(part))[0])
        os.makedirs(dst)
        pre._path_audio_(part, os.path.join(work, "uvr5_ins"), dst, "wav")
        vocals += glob.glob(os.path.join(dst, "vocal_*"))
    del pre
    torch.cuda.empty_cache()
    os.makedirs(out_dir, exist_ok=True)
    listing = os.path.join(parts_out, "list.txt")
    with open(listing, "w") as f:
        f.writelines(f"file '{v}'\n" for v in vocals)
    joined = os.path.join(out_dir, "vocal_joined.wav")
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listing, joined],
        check=True,
    )
    shutil.rmtree(parts_in)
    shutil.rmtree(parts_out)
    return joined


def slice_audio(vocal: str, slices_dir: str) -> tuple[list[str], dict[str, float]]:
    """Returns the slice paths and each slice's loudness (RMS dBFS, before peak normalisation)."""
    os.makedirs(slices_dir, exist_ok=True)
    for f in glob.glob(os.path.join(slices_dir, "*.wav")):
        os.remove(f)
    audio = load_audio(vocal, SR)
    slicer = Slicer(sr=SR, threshold=-38, min_length=3000, min_interval=300, hop_size=10, max_sil_kept=400)
    paths, loudness = [], {}
    for i, (chunk, start, end) in enumerate(slicer.slice(audio)):
        dur = len(chunk) / SR
        if dur < 1.2 or dur > 15:
            continue
        peak = np.abs(chunk).max()
        if peak < 0.02:
            continue
        p = os.path.join(slices_dir, f"{i:04d}.wav")
        loudness[p] = float(20 * np.log10(np.sqrt(np.mean(chunk**2)) + 1e-9))
        chunk = chunk / peak * 0.9
        wavfile.write(p, SR, (chunk * 32767).astype(np.int16))
        paths.append(p)
    log(f"{len(paths)} slices")
    return paths, loudness


def transcribe(paths: list[str], lang: str, cache_path: str, vocal: str) -> dict[str, dict]:
    """Whisper per slice. Cached by slice name in work/asr.json: slicing the same vocal track is deterministic."""
    cache = {}
    if os.path.exists(cache_path):
        with open(cache_path, encoding="utf-8") as f:
            c = json.load(f)
        if c.get("vocal") == vocal and c.get("lang") == lang:
            cache = c["asr"]
    todo = [p for p in paths if os.path.basename(p) not in cache]
    if todo:
        cache.update({os.path.basename(p): r for p, r in whisper(todo, lang).items()})
        cache.update({os.path.basename(p): None for p in todo if os.path.basename(p) not in cache})
        with open(cache_path, "w", encoding="utf-8") as f:
            json.dump({"vocal": vocal, "lang": lang, "asr": cache}, f, ensure_ascii=False)
    else:
        log("transcripts loaded from cache")
    return {p: cache[os.path.basename(p)] for p in paths if cache.get(os.path.basename(p))}


def whisper(paths: list[str], lang: str) -> dict[str, dict]:
    from faster_whisper import WhisperModel

    log(f"transcribing {len(paths)} slices with faster-whisper large-v3-turbo ...")
    model = WhisperModel("large-v3-turbo", device=DEVICE, compute_type="float16" if DEVICE == "cuda" else "int8")
    out = {}
    for p in paths:
        segs, _ = model.transcribe(p, language=lang, beam_size=5, vad_filter=True)
        segs = list(segs)
        text = "".join(s.text for s in segs).strip()
        if not text:
            continue
        out[p] = {
            "text": text,
            "logprob": float(np.mean([s.avg_logprob for s in segs])),
            "no_speech": float(np.max([s.no_speech_prob for s in segs])),
        }
    del model
    torch.cuda.empty_cache()
    return out


def embed(paths: list[str]) -> np.ndarray:
    from sv import SV

    log("computing speaker embeddings ...")
    sv = SV(DEVICE, DEVICE == "cuda")
    embs = []
    for p in paths:
        wav = torch.from_numpy(load_audio(p, 16000)).float().unsqueeze(0).to(DEVICE)
        e = sv.compute_embedding3(wav).float().cpu().numpy()[0]
        embs.append(e / (np.linalg.norm(e) + 1e-8))
    return np.stack(embs)


# Grunts, gasps and shouted interjections ("efforts") that Whisper writes as words.
EFFORTS = {"ugh", "ah", "agh", "argh", "aah", "ahh", "oh", "uh", "hngh", "hng", "huh", "hmm", "mm", "nngh", "ngh", "gah", "ow", "oof", "hey", "no"}


def words(text: str) -> list[str]:
    return [w for w in (t.strip(".,!?;:\"'-…").lower() for t in text.split()) if w]


def is_effort(text: str) -> bool:
    ws = words(text)
    return len(ws) < 2 or all(w in EFFORTS for w in ws)


def prosody(paths: list[str], loudness: dict[str, float], asr: dict[str, dict]) -> dict[str, dict]:
    """Per slice: loudness, pitch (median and spread, semitones re 100 Hz), brightness, speaking rate."""
    import librosa

    log("measuring prosody ...")
    out = {}
    for p in paths:
        y = load_audio(p, 16000)
        f0 = librosa.yin(y, fmin=70, fmax=400, sr=16000, frame_length=1024, hop_length=160)
        rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=160)[0][: len(f0)]
        cent = librosa.feature.spectral_centroid(y=y, sr=16000, n_fft=1024, hop_length=160)[0][: len(f0)]
        voiced = (rms > 0.1 * rms.max()) & (f0 > 72) & (f0 < 395)
        st = 12 * np.log2(f0[voiced] / 100) if voiced.sum() >= 10 else np.array([np.nan])
        out[p] = {
            "loud": round(loudness[p], 2),
            "f0": round(float(np.median(st)), 2),
            "f0_sd": round(float(np.std(st)), 2),
            "bright": round(float(np.mean(cent[voiced])) if voiced.any() else float(np.mean(cent)), 1),
            "rate": round(len(words(asr[p]["text"])) / (len(y) / 16000), 2),
        }
    return out


def calm_scores(pros: dict[str, dict]) -> dict[str, float]:
    """0 = typical calm delivery; more negative = louder, higher, more animated, brighter, or rushed/dragged.
    Each feature is a robust z-score against this speaker's own median."""
    keys = ["loud", "f0", "f0_sd", "bright", "rate"]
    vals = {k: np.array([v[k] for v in pros.values()], dtype=float) for k in keys}
    med = {k: float(np.nanmedian(a)) for k, a in vals.items()}
    mad = {k: 1.4826 * float(np.nanmedian(np.abs(a - med[k]))) + 1e-6 for k, a in vals.items()}
    out = {}
    for p, v in pros.items():
        z = {k: 0.0 if np.isnan(v[k]) else (v[k] - med[k]) / mad[k] for k in keys}
        penalty = (
            max(0, z["loud"]) + max(0, -z["loud"] - 2) + max(0, z["f0"]) + max(0, z["f0_sd"])
            + max(0, z["bright"]) + 0.5 * abs(z["rate"])
        )
        out[p] = round(-penalty / 4, 3)
    return out


def dominant_speaker(embs: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Centroid of the dominant voice: start from the mean, then refine on the closest 60%."""
    center = embs.mean(0)
    for _ in range(3):
        center /= np.linalg.norm(center)
        sims = embs @ center
        keep = sims >= np.quantile(sims, 0.4)
        center = embs[keep].mean(0)
    center /= np.linalg.norm(center)
    return center, embs @ center


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True, help="voice working dir, e.g. characters/chloe/voice")
    ap.add_argument("--character-dir", required=True)
    ap.add_argument("--speaker", default="speaker")
    ap.add_argument("--lang", default="en")
    ap.add_argument("--min-sim", type=float, default=0.0, help="override the adaptive similarity cutoff")
    ap.add_argument("--calm", action="store_true", help="drop efforts/shouts from the dataset and prefer calm references")
    ap.add_argument("--calm-weight", type=float, default=0.5, help="weight of the calm score in the reference ranking")
    args = ap.parse_args()

    work = os.path.join(args.out, "work")
    dataset = os.path.join(args.out, "dataset")
    cand_dir = os.path.join(args.out, "candidates")
    os.makedirs(work, exist_ok=True)

    vocal = isolate_vocals(os.path.abspath(args.input), work)
    paths, loudness = slice_audio(vocal, os.path.join(dataset, "wavs"))
    asr = transcribe(paths, args.lang, os.path.join(work, "asr.json"), vocal)
    paths = [p for p in paths if p in asr and asr[p]["no_speech"] < 0.6]
    embs = embed(paths)
    _, sims = dominant_speaker(embs)

    # Adaptive cutoff: well below the typical in-speaker similarity, above cross-speaker noise.
    cutoff = args.min_sim or max(0.35, float(np.median(sims)) - 0.2)
    kept = [(p, float(s)) for p, s in zip(paths, sims) if s >= cutoff]
    dropped = len(paths) - len(kept)
    log(f"similarity median {np.median(sims):.3f}, cutoff {cutoff:.3f}: kept {len(kept)}, dropped {dropped}")

    pros, calm = {}, {}
    if args.calm:
        pros = prosody([p for p, _ in kept], loudness, asr)
        calm = calm_scores(pros)
        loud_med = float(np.median([v["loud"] for v in pros.values()]))
        f0_med = float(np.nanmedian([v["f0"] for v in pros.values()]))
        efforts = [p for p, _ in kept if is_effort(asr[p]["text"])]
        shouts = [p for p, _ in kept if p not in efforts and (pros[p]["loud"] > loud_med + 6 or pros[p]["f0"] > f0_med + 4)]
        kept = [(p, s) for p, s in kept if p not in efforts and p not in shouts]
        log(f"calm: dropped {len(efforts)} efforts, {len(shouts)} shouts (loudness median {loud_med:.1f} dB, pitch median {f0_med:+.1f} st)")
    total = sum(len(load_audio(p, SR)) for p, _ in kept) / SR
    log(f"dataset: {len(kept)} clips, {total / 60:.1f} min")

    for p in set(glob.glob(os.path.join(dataset, "wavs", "*.wav"))) - {p for p, _ in kept}:
        os.remove(p)
    lang_tag = args.lang.upper()
    with open(os.path.join(dataset, f"{args.speaker}.list"), "w", encoding="utf-8") as f:
        for p, _ in kept:
            f.write(f"{os.path.abspath(p)}|{args.speaker}|{lang_tag}|{asr[p]['text']}\n")
    with open(os.path.join(dataset, "meta.json"), "w", encoding="utf-8") as f:
        meta = {os.path.basename(p): {**asr[p], "sim": s, **pros.get(p, {}), **({"calm": calm[p]} if calm else {})} for p, s in kept}
        json.dump(meta, f, ensure_ascii=False, indent=1)

    # Reference candidates: right length, confident transcript, most typical of the speaker.
    scored = []
    for p, s in kept:
        dur = len(load_audio(p, SR)) / SR
        if not (REF_MIN_S <= dur <= REF_MAX_S) or len(asr[p]["text"].split()) < 5:
            continue
        scored.append((s + 0.3 * asr[p]["logprob"] + args.calm_weight * calm.get(p, 0.0), p, dur, s))
    scored.sort(reverse=True)
    if not scored:
        sys.exit("no clip qualified as a reference; try --min-sim lower")

    shutil.rmtree(cand_dir, ignore_errors=True)
    os.makedirs(cand_dir)
    cands = []
    for i, (score, p, dur, s) in enumerate(scored[:5]):
        dst = os.path.join(cand_dir, f"{i + 1:02d}.wav")
        shutil.copy(p, dst)
        cands.append({"file": f"voice/candidates/{i + 1:02d}.wav", "text": asr[p]["text"], "seconds": round(dur, 2), "sim": round(s, 3), "score": round(score, 3), **({"calm": calm[p]} if calm else {})})
    with open(os.path.join(cand_dir, "candidates.json"), "w", encoding="utf-8") as f:
        json.dump(cands, f, ensure_ascii=False, indent=1)

    best = cands[0]
    shutil.copy(os.path.join(cand_dir, "01.wav"), os.path.join(args.character_dir, "voice_ref.wav"))
    cfg_path = os.path.join(args.character_dir, "character.json")
    cfg = json.load(open(cfg_path, encoding="utf-8")) if os.path.exists(cfg_path) else {}
    cfg.setdefault("voice", {}).update({"refAudio": "voice_ref.wav", "promptText": best["text"], "promptLang": args.lang})
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
        f.write("\n")
    log("candidates:")
    for c in cands:
        log(f"  {c['file']}  {c['seconds']}s  sim={c['sim']}" + (f"  calm={c['calm']}" if "calm" in c else "") + f"  {c['text']}")
    log(f"reference set to candidate 01: {best['text']}")


if __name__ == "__main__":
    main()
