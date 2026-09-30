"""Local speech-to-text for AI Avatar dictation.

POST /transcribe?language=auto|zh|en|ja  with the raw audio file as the body (webm/ogg/wav…)
-> {"text": "...", "language": "zh", "seconds": 1.8}

Runs faster-whisper large-v3-turbo on the GPU; start with services/stt/start.sh.
"""

import io
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.parse import parse_qs, urlparse

import torch  # noqa: F401  loads the CUDA libraries (cuBLAS, cuDNN) CTranslate2 needs
from faster_whisper import WhisperModel

MODEL = os.environ.get("STT_MODEL", "large-v3-turbo")
PORT = int(os.environ.get("PORT", "9881"))
model = WhisperModel(MODEL, device="cuda", compute_type="float16")
lock = Lock()  # one GPU decode at a time
# Nudges Whisper toward Traditional Chinese output and technical vocabulary.
PROMPTS = {
    "zh": "以下是繁體中文的語音，內容和寫程式有關，例如 Claude、Git、React、TypeScript。",
    "auto": "以下是繁體中文或英文的語音，內容和寫程式有關。",
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply(200, {"ok": True, "model": MODEL})

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/transcribe":
            return self.reply(404, {"error": "not found"})
        lang = parse_qs(url.query).get("language", ["auto"])[0]
        data = self.rfile.read(int(self.headers.get("content-length", 0)))
        if not data:
            return self.reply(400, {"error": "empty body"})
        t0 = time.time()
        with lock:
            segments, info = model.transcribe(
                io.BytesIO(data),
                language=None if lang == "auto" else lang,
                initial_prompt=PROMPTS.get(lang),
                beam_size=5,
                vad_filter=True,
            )
            text = "".join(s.text for s in segments).strip()
        self.reply(200, {"text": text, "language": info.language, "seconds": round(time.time() - t0, 2)})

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
    print(f"STT ({MODEL}) on http://127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
