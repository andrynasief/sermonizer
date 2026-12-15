import argparse
import base64
import getpass
import hashlib
import json
import os
import re
import sys
import stat
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import perf_counter
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from firebase_access import FirebaseAccess


ROOT = Path(__file__).resolve().parent
WHISPER_MODEL = "mlx-community/whisper-medium-mlx"
DEFAULT_MODEL = "mlx-community/Qwen3-4B-Instruct-2507-4bit"
OPENAI_MODEL = "gpt-realtime-translate"
OPENAI_MODELS = {OPENAI_MODEL: "OpenAI Realtime Translate"}
OPENAI_PROFILES = {"andry": {"label": "Andry's API", "file": "key.txt"}}
SAMPLE_RATE = 16_000


def openai_key(profile):
    path = ROOT / ".secrets" / OPENAI_PROFILES[profile]["file"]
    if path.parent.is_symlink():
        raise ValueError("The secrets folder must be a local directory.")
    path.parent.mkdir(mode=0o700, exist_ok=True)
    if path.parent.stat().st_uid != os.getuid():
        raise ValueError("The secrets folder must be owned by the current user.")
    path.parent.chmod(0o700)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        key = os.environ.get("OPENAI_API_KEY", "").strip()
        if key:
            return key
        if not sys.stdin.isatty():
            return ""
        key = getpass.getpass("OpenAI API key (saved in .secrets/key.txt): ").strip()
        if key:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                file.write(key + "\n")
        return key
    with os.fdopen(fd, "r", encoding="utf-8") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
            raise ValueError("The API key must be in a private file owned by the current user.")
        os.fchmod(file.fileno(), 0o600)
        return file.read(4096).strip()


def main():
    parser = argparse.ArgumentParser(description="Run Sermonizer on this Mac.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--provider", choices=("local", "azure", "openai"), default="local")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--chunk-seconds", type=float, default=2.5, help="Seconds of audio per caption request (2–6).")
    parser.add_argument("--show-arabic", action="store_true", help="Print live Arabic transcripts.")
    args = parser.parse_args()
    firebase_path = ROOT / ".secrets" / "firebase.json"
    firebase = None
    try:
        firebase = FirebaseAccess(firebase_path)
    except FileNotFoundError:
        print("Firebase sign-in is locked until .secrets/firebase.json is configured.", flush=True)
    except ImportError:
        parser.error("Install Firebase verification dependencies with: python3 -m pip install google-auth requests CacheControl")
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.error(f"Could not configure Firebase authorization: {error}")
    if args.provider == "openai":
        try:
            openai_keys = {profile: openai_key(profile) for profile in OPENAI_PROFILES}
        except (OSError, ValueError) as error:
            parser.error(f"Could not read the private OpenAI key: {error}")
    elif args.provider == "azure":
        region = os.environ.get("AZURE_SPEECH_REGION", "")
        key = os.environ.get("AZURE_SPEECH_KEY", "")
        if sys.stdin.isatty():
            region = region or input("Azure Speech region: ")
            key = key or getpass.getpass("Azure Speech key: ")
        region = region.strip().lower()
        key = key.strip()
        if not re.fullmatch(r"[a-z0-9]{2,32}", region) or not key:
            parser.error("Set AZURE_SPEECH_REGION (for example eastus) and AZURE_SPEECH_KEY.")
    else:
        import numpy as np
        from mlx_lm import load
        from mlx_whisper import transcribe

        from translate_test import translate_text
    if not 2 <= args.chunk_seconds <= 6:
        parser.error("--chunk-seconds must be between 2 and 6")
    chunk_samples = round(SAMPLE_RATE * args.chunk_seconds)
    max_audio_bytes = chunk_samples * 4
    lock = threading.Lock()
    translator = None
    hosts = {f"localhost:{args.port}", f"127.0.0.1:{args.port}"}

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def reply(self, status, body, content_type, policy=None):
            try:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("Permissions-Policy", "microphone=(self), camera=()")
                if policy:
                    self.send_header("Content-Security-Policy", policy)
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # The browser stopped listening while the model was running.

        def reply_json(self, status, **values):
            self.reply(status, json.dumps(values).encode(), "application/json")

        def do_GET(self):
            if self.headers.get("Host") not in hosts:
                return self.reply_json(403, error="Open Sermonizer on localhost.")
            if self.path == "/api/status":
                return self.reply_json(200, firebase=firebase.web if firebase else None)
            if self.path == "/":
                html = (ROOT / "index.html").read_bytes()
                script = html.split(b"<script>", 1)[1].split(b"</script>", 1)[0]
                digest = base64.b64encode(hashlib.sha256(script).digest()).decode()
                azure_cdn = " https://cdn.jsdelivr.net" if args.provider == "azure" else ""
                azure_connections = " https: wss:" if args.provider == "azure" else ""
                auth_domain = f" https://{firebase.web['authDomain']}" if firebase else ""
                firebase_scripts = " https://www.gstatic.com https://apis.google.com" if firebase else ""
                firebase_connections = (
                    " https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com"
                    if firebase else ""
                )
                policy = (
                    f"default-src 'self'; script-src 'self' 'sha256-{digest}'{azure_cdn}{firebase_scripts}; "
                    f"connect-src 'self'{azure_connections}{auth_domain}{firebase_connections}; "
                    f"frame-src 'self'{auth_domain}; style-src 'self' 'unsafe-inline'; "
                    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"
                )
                return self.reply(200, html, "text/html; charset=utf-8", policy)
            if self.path == "/favicon.svg":
                return self.reply(200, (ROOT / "favicon.svg").read_bytes(), "image/svg+xml")
            if self.path == "/audio-capture.js":
                return self.reply(200, (ROOT / "audio-capture.js").read_bytes(), "text/javascript")
            self.reply_json(404, error="Not found.")

        def do_POST(self):
            host = self.headers.get("Host")
            if host not in hosts or self.headers.get("Origin") != f"http://{host}":
                return self.reply_json(403, error="Open Sermonizer on localhost.")
            if firebase is None:
                return self.reply_json(503, error="Set up .secrets/firebase.json before signing in.")
            status, result = firebase.verify(self.headers.get("Authorization", ""))
            if status != 200:
                return self.reply_json(status, error=result)
            if self.path == "/api/authorize":
                return self.reply_json(
                    200, provider=args.provider, model=args.model, chunk_samples=chunk_samples,
                    models=OPENAI_MODELS if args.provider == "openai" else {},
                    profiles={name: profile["label"] for name, profile in OPENAI_PROFILES.items()}
                    if args.provider == "openai" else {},
                )
            if self.path in ("/api/openai-connect", "/api/openai-session") and args.provider == "openai":
                return self.openai_translation()
            if self.path == "/api/azure-token" and args.provider == "azure":
                request = Request(
                    f"https://{region}.api.cognitive.microsoft.com/sts/v1.0/issueToken",
                    data=b"",
                    method="POST",
                )
                request.add_unredirected_header("Ocp-Apim-Subscription-Key", key)
                try:
                    with urlopen(request, timeout=8) as response:
                        token = response.read().decode("utf-8")
                except HTTPError as error:
                    if error.code in (401, 403):
                        return self.reply_json(502, error="Azure rejected the key or region. Check Keys and Endpoint in the Azure portal.")
                    return self.reply_json(502, error=f"Azure could not issue a Speech token (HTTP {error.code}).")
                except (URLError, TimeoutError):
                    return self.reply_json(502, error="Could not contact Azure Speech. Check your connection and region.")
                return self.reply_json(200, token=token, region=region)
            return self.local_translation()

        def openai_translation(self):
            model = self.headers.get("X-Sermonizer-Model")
            profile = self.headers.get("X-Sermonizer-Profile")
            if model not in OPENAI_MODELS or profile not in OPENAI_PROFILES:
                return self.reply_json(400, error="Choose a supported model and API profile.")
            if not openai_keys[profile]:
                return self.reply_json(400, error="No API key found. Restart the server in Terminal to save it.")
            offer = None
            if self.path == "/api/openai-session":
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 0 < size <= 64 * 1024 or self.headers.get_content_type() != "application/sdp":
                        raise ValueError
                    offer = self.rfile.read(size)
                    if len(offer) != size or not offer.startswith(b"v=0\r\n"):
                        raise ValueError
                except (ValueError, OSError):
                    return self.reply_json(400, error="Invalid browser audio session.")
            body = {"session": {"model": model, "audio": {"output": {"language": "en"}}}}
            request = Request(
                "https://api.openai.com/v1/realtime/translations/client_secrets",
                data=json.dumps(body).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            request.add_unredirected_header("Authorization", f"Bearer {openai_keys[profile]}")
            try:
                with urlopen(request, timeout=8) as response:
                    token = json.load(response)["value"]
                if offer is None:
                    return self.reply_json(200, connected=True)
                call = Request(
                    "https://api.openai.com/v1/realtime/translations/calls",
                    data=offer,
                    headers={"Content-Type": "application/sdp"},
                    method="POST",
                )
                call.add_unredirected_header("Authorization", f"Bearer {token}")
                with urlopen(call, timeout=15) as response:
                    answer = response.read()
                return self.reply(200, answer, "application/sdp")
            except HTTPError as error:
                messages = {
                    401: "OpenAI rejected the API key. Restart the server with a valid API key.",
                    403: "Your OpenAI API project does not have permission to start a translation session.",
                    429: "OpenAI declined the session. Check API billing, credits, and usage limits.",
                }
                return self.reply_json(502, error=messages.get(error.code, f"OpenAI returned HTTP {error.code}."))
            except (URLError, TimeoutError):
                return self.reply_json(502, error="Could not contact OpenAI. Check your internet connection.")
            except (ValueError, KeyError, TypeError):
                return self.reply_json(502, error="OpenAI did not return a translation session token.")

        def local_translation(self):
            nonlocal translator
            if self.path != "/api/translate" or args.provider != "local":
                return self.reply_json(404, error="Not found.")
            if self.headers.get_content_type() != "application/octet-stream":
                return self.reply_json(415, error="Expected microphone audio.")
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= max_audio_bytes or size % 4:
                    return self.reply_json(400, error="Invalid audio length.")
                raw = self.rfile.read(size)
            except (ValueError, OSError):
                return self.reply_json(400, error="Could not read microphone audio.")
            samples = np.frombuffer(raw, dtype="<f4")
            if len(raw) != size or not np.isfinite(samples).all():
                return self.reply_json(400, error="Invalid microphone audio.")
            if np.sqrt(np.mean(samples ** 2)) < 0.001:
                return self.reply_json(200, text="")
            if not lock.acquire(blocking=False):
                return self.reply_json(429, error="The local models are still processing audio.")
            try:
                start = perf_counter()
                result = transcribe(
                    samples,
                    path_or_hf_repo=WHISPER_MODEL,
                    language="ar",
                    temperature=0.0,
                    condition_on_previous_text=False,
                )
                whisper_time = perf_counter() - start
                arabic = " ".join(
                    segment["text"].strip()
                    for segment in result["segments"]
                    if segment["compression_ratio"] <= 2.4
                ).strip()
                if args.show_arabic:
                    print(f"Arabic: {arabic or '[no caption]'}", flush=True)
                if not arabic:
                    print(f"Whisper {whisper_time:.2f}s · no caption", flush=True)
                    return self.reply_json(200, text="")
                if translator is None:
                    print(f"Loading translator: {args.model}", flush=True)
                    translator = load(args.model)
                start = perf_counter()
                text = translate_text(*translator, arabic, max_tokens=96)
                print(f"Whisper {whisper_time:.2f}s · Qwen {perf_counter() - start:.2f}s", flush=True)
                self.reply_json(200, text=text)
            except Exception:
                traceback.print_exc()
                self.reply_json(500, error="Translation failed. Check the Sermonizer terminal.")
            finally:
                lock.release()

    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Sermonizer is running at http://127.0.0.1:{args.port}/", flush=True)
        if args.provider == "azure":
            print(f"Translator: Azure Speech ({region}) · Egyptian Arabic → English", flush=True)
        elif args.provider == "openai":
            print(f"Translator: OpenAI {OPENAI_MODEL} · English captions", flush=True)
        else:
            print(f"Translator: {args.model} · audio chunk: {args.chunk_seconds:g}s", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
