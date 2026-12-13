"""Local speech services for AI Avatar: dictation and phoneme lip sync.

POST /transcribe?language=auto|zh|en|ja&beam=5  with the raw audio file as the body (webm/ogg/wav…)
-> {"text": "...", "language": "zh", "seconds": 1.8}

POST /wake?language=en&prompt=Hey%20Chloe.  with an audio file (the first seconds of an utterance) as the body
-> {"text": "Hey Chloe, what", "conf": 0.82, "seconds": 0.21}
   A fast, single-beam pass for wake-word spotting; conf is the mean exp(avg_logprob) of the
   segments that are likely speech (0 when there is none).

POST /phonemes?sr=32000&ctx=0.4  with 16-bit mono PCM as the body; the first `ctx` seconds are
context from the previous chunk (helps the first phoneme; nothing is reported for it)
-> {"phones": [{"t": 0.12, "ph": "m"}, …], "f0": [{"t": 0.13, "hz": 212.4}, …], "ms": 18}
   t is seconds from the end of the context; a phone's t is its onset (CTC spike), f0 is every
   10 ms where the audio is voiced.

POST /vad  with 16 kHz 16-bit mono PCM (a multiple of 512 samples) as the body
-> {"p": [0.01, 0.97, …]}  speech probability per 32 ms window (Silero VAD, CPU, ~1 ms per call);
   talk mode streams the microphone through this to tell a voice from room noise.

Whisper (faster-whisper large-v3-turbo) loads on the first /transcribe; the phoneme model
(wav2vec2 trained on espeak IPA) loads at startup. Start with services/stt/start.sh.
"""

import io
import json
import math
import os
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.parse import parse_qs, urlparse

import numpy as np
import torch  # loads the CUDA libraries (cuBLAS, cuDNN) CTranslate2 needs
import torchaudio

MODEL = os.environ.get("STT_MODEL", "large-v3-turbo")
PHONEME_MODEL = os.environ.get("PHONEME_MODEL", "facebook/wav2vec2-lv-60-espeak-cv-ft")
PORT = int(os.environ.get("PORT", "9881"))
STT_DEVICE = os.environ.get("STT_DEVICE", "auto")  # auto | cuda | cpu
# Nudges Whisper toward Traditional Chinese output and technical vocabulary.
PROMPTS = {
    "zh": "以下是繁體中文的語音，內容和寫程式有關，例如 Claude、Git、React、TypeScript。",
}

# Whisper's probability for Chinese above which "auto" re-transcribes as Chinese
ZH_MIN_PROB = 0.2

# One GPU job per model at a time; lip sync never waits behind a dictation.
whisper_lock = Lock()
phoneme_lock = Lock()
whisper = None
whisper_device = None


def is_cuda_oom(exc: BaseException) -> bool:
    if isinstance(exc, torch.cuda.OutOfMemoryError):
        return True
    msg = str(exc).lower()
    return "out of memory" in msg or "cuda failed" in msg


def cuda_free_mb() -> int:
    if not torch.cuda.is_available():
        return 0
    try:
        free_bytes, _ = torch.cuda.mem_get_info()
        return free_bytes // (1024 * 1024)
    except Exception:
        return 0


def load_whisper(force_cpu: bool = False):
    global whisper, whisper_device
    from faster_whisper import WhisperModel

    want_cuda = not force_cpu and STT_DEVICE != "cpu" and torch.cuda.is_available()
    if want_cuda and STT_DEVICE != "cuda" and cuda_free_mb() < 2000:
        print(
            f"[stt] Only {cuda_free_mb()} MiB GPU VRAM free; loading Whisper ({MODEL}) on CPU (int8)",
            flush=True,
        )
        want_cuda = False
    if want_cuda:
        try:
            whisper = WhisperModel(MODEL, device="cuda", compute_type="float16")
            whisper_device = "cuda"
            print(f"[stt] Whisper ({MODEL}) loaded on cuda (float16)", flush=True)
            return whisper
        except Exception as exc:
            if STT_DEVICE == "cuda" or not is_cuda_oom(exc):
                raise
            print(f"[stt] CUDA OOM loading Whisper ({MODEL}); falling back to CPU (int8): {exc}", flush=True)
            torch.cuda.empty_cache()
    whisper = WhisperModel(MODEL, device="cpu", compute_type="int8")
    whisper_device = "cpu"
    print(f"[stt] Whisper ({MODEL}) loaded on cpu (int8)", flush=True)
    return whisper


def get_whisper():
    if whisper is None:
        return load_whisper()
    return whisper


def run_with_whisper(fn):
    """Run a Whisper inference callback under whisper_lock, falling back to CPU on CUDA OOM."""
    global whisper, whisper_device
    with whisper_lock:
        model = get_whisper()
        try:
            return fn(model)
        except Exception as exc:
            if whisper_device != "cuda" or STT_DEVICE == "cuda" or not is_cuda_oom(exc):
                raise
            print(f"[stt] CUDA OOM during Whisper inference; reloading on CPU (int8): {exc}", flush=True)
            whisper = None
            whisper_device = None
            torch.cuda.empty_cache()
            model = load_whisper(force_cpu=True)
            return fn(model)


class Phonemes:
    """Phoneme onsets from a CTC phoneme recognizer, plus a pitch track."""

    RATE = 16000
    FRAME = 0.02  # wav2vec2 output stride

    def __init__(self, name):
        from huggingface_hub import snapshot_download
        from transformers import Wav2Vec2ForCTC

        path = snapshot_download(name, allow_patterns=["*.json", "pytorch_model.bin"])
        with open(os.path.join(path, "vocab.json"), encoding="utf-8") as f:
            self.vocab = {i: tok for tok, i in json.load(f).items()}
        model = Wav2Vec2ForCTC.from_pretrained(path).eval()
        self.blank = model.config.pad_token_id
        self.skip = {i for i, tok in self.vocab.items() if tok.startswith("<") or tok == "|"}
        self.device = "cpu"
        self.dtype = torch.float32
        want_cuda = STT_DEVICE != "cpu" and torch.cuda.is_available()
        if want_cuda and STT_DEVICE != "cuda" and cuda_free_mb() < 1100:
            print(
                f"[stt] Only {cuda_free_mb()} MiB GPU VRAM free; loading phoneme model on CPU",
                flush=True,
            )
            want_cuda = False
        if want_cuda:
            try:
                self.model = model.half().cuda()
                self.device = "cuda"
                self.dtype = torch.float16
                self.analyze(np.zeros(16000, np.float32), self.RATE, 0)  # warm up the kernels
                return
            except Exception as exc:
                if STT_DEVICE == "cuda" or not is_cuda_oom(exc):
                    raise
                print(f"[stt] CUDA OOM loading phoneme model; falling back to CPU: {exc}", flush=True)
                self.model = None
                del model
                self.device = "cpu"
                self.dtype = torch.float32
                torch.cuda.empty_cache()
                model = Wav2Vec2ForCTC.from_pretrained(path).eval()
        self.model = model.cpu().float()
        self.analyze(np.zeros(16000, np.float32), self.RATE, 0)  # warm up the kernels

    @torch.no_grad()
    def analyze(self, pcm, sr, ctx):
        x = torch.from_numpy(pcm).to(self.device)
        if sr != self.RATE:
            x = torchaudio.functional.resample(x, sr, self.RATE)
        if x.numel() < 400:
            return [], []
        norm = (x - x.mean()) / (x.std() + 1e-7)
        ids = self.model(norm[None].to(self.dtype)).logits[0].argmax(-1).tolist()
        phones, prev = [], None
        for i, k in enumerate(ids):
            if k != prev and k != self.blank and k not in self.skip:
                t = i * self.FRAME - ctx
                if t >= -0.01:
                    phones.append({"t": round(max(0.0, t), 3), "ph": self.vocab[k]})
            prev = k
        return phones, self.pitch(x, ctx)

    def pitch(self, x, ctx):
        """Autocorrelation pitch every 10 ms over 70–450 Hz; unvoiced frames are left out."""
        win, hop = 640, 160  # 40 ms windows
        if x.numel() < win:
            return []
        frames = x.float().unfold(0, win, hop)
        frames = frames - frames.mean(1, keepdim=True)
        energy = frames.pow(2).mean(1)
        spec = torch.fft.rfft(frames * torch.hann_window(win, device=x.device), n=2 * win)
        ac = torch.fft.irfft(spec.abs().pow(2), n=2 * win)[:, :win]
        ac = ac / (ac[:, :1] + 1e-9)
        lo, hi = self.RATE // 450, self.RATE // 70
        peak, lag = ac[:, lo:hi].max(1)
        lag = (lag + lo).float()
        loud = energy > energy.max() * 0.02
        voiced = (peak > 0.45) & loud
        out = []
        for i in torch.nonzero(voiced).flatten().tolist():
            t = (i * hop + win / 2) / self.RATE - ctx
            if t >= 0:
                out.append({"t": round(t, 3), "hz": round(self.RATE / lag[i].item(), 1)})
        return out


phonemes = Phonemes(PHONEME_MODEL)

# Silero VAD as bundled with faster-whisper: each 512-sample window is scored on its own
# (with 64 samples of context), so chunks can be sent as they arrive.
from faster_whisper.vad import get_vad_model  # noqa: E402

vad_model = get_vad_model()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            if urlparse(self.path).path == "/warmup":  # load Whisper ahead of talk mode's first utterance
                with whisper_lock:
                    get_whisper()
            self.reply(
                200,
                {
                    "ok": True,
                    "model": MODEL,
                    "whisper": whisper is not None,
                    "whisper_device": whisper_device,
                    "phonemes": PHONEME_MODEL,
                    "phoneme_device": phonemes.device,
                },
            )
        except Exception as exc:
            traceback.print_exc()
            self.reply(500, {"error": str(exc)})

    def do_POST(self):
        try:
            self._handle_post()
        except Exception as exc:
            traceback.print_exc()
            self.reply(500, {"error": str(exc)})

    def _handle_post(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        data = self.rfile.read(int(self.headers.get("content-length", 0)))
        if not data:
            return self.reply(400, {"error": "empty body"})
        if url.path == "/phonemes":
            return self.phonemes(data, query)
        if url.path == "/vad":
            pcm = np.frombuffer(data[: len(data) // 1024 * 1024], np.int16).astype(np.float32) / 32768
            if not len(pcm):
                return self.reply(200, {"p": []})
            probs = vad_model(pcm).reshape(-1)
            return self.reply(200, {"p": [round(float(v), 3) for v in probs]})
        if url.path == "/wake":
            return self.wake(data, query)
        if url.path != "/transcribe":
            return self.reply(404, {"error": "not found"})
        lang = query.get("language", ["auto"])[0]
        try:
            beam = max(1, min(10, int(query.get("beam", ["5"])[0])))
        except ValueError:
            beam = 5
        t0 = time.time()

        def infer(model):
            def run(language, prompt):
                segments, info = model.transcribe(
                    io.BytesIO(data), language=language, initial_prompt=prompt, beam_size=beam, vad_filter=True
                )
                zh = dict(info.all_language_probs or []).get("zh", 0.0)
                return "".join(s.text for s in segments).strip(), info.language, zh

            if lang == "auto":
                # Detect without a prompt first: the Chinese prompt makes Whisper translate English
                # speech into Chinese. Anything that may be Chinese (accented Chinese scores only
                # ~0.35 for zh; English scores ~0) gets a second pass with it, in Traditional characters.
                text, detected, zh = run(None, None)
                if detected.startswith("zh") or zh > ZH_MIN_PROB:
                    text, detected, _ = run("zh", PROMPTS["zh"])
                return text, detected
            text, detected, _ = run(lang, PROMPTS.get(lang))
            return text, detected

        text, detected = run_with_whisper(infer)
        self.reply(200, {"text": text, "language": detected, "seconds": round(time.time() - t0, 2)})

    def wake(self, data, query):
        lang = query.get("language", ["en"])[0]
        prompt = query.get("prompt", [None])[0]
        t0 = time.time()

        def infer(model):
            segments, _ = model.transcribe(
                io.BytesIO(data),
                language=None if lang == "auto" else lang,
                initial_prompt=prompt,
                beam_size=1,
                vad_filter=False,
                condition_on_previous_text=False,
            )
            return [s for s in segments if s.no_speech_prob <= 0.6]

        kept = run_with_whisper(infer)
        text = "".join(s.text for s in kept).strip()
        conf = sum(math.exp(s.avg_logprob) for s in kept) / len(kept) if kept else 0.0
        self.reply(200, {"text": text, "conf": round(conf, 3), "seconds": round(time.time() - t0, 2)})

    def phonemes(self, data, query):
        try:
            sr = int(query.get("sr", ["16000"])[0])
            ctx = float(query.get("ctx", ["0"])[0])
        except ValueError:
            return self.reply(400, {"error": "bad sr/ctx"})
        pcm = np.frombuffer(data[: len(data) // 2 * 2], np.int16).astype(np.float32) / 32768
        t0 = time.time()
        with phoneme_lock:
            phones, f0 = phonemes.analyze(pcm, sr, ctx)
        self.reply(200, {"phones": phones, "f0": f0, "ms": round((time.time() - t0) * 1000)})

    def reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print(f"STT ({MODEL}, lazy) + phonemes ({PHONEME_MODEL}) on http://127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
