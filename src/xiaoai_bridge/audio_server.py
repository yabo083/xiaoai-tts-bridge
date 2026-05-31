import os
import asyncio
import logging
import socket
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlparse

from aiohttp import web

logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).parent / "static"


@web.middleware
async def _api_json_error_middleware(request: web.Request, handler):
    """Guarantee /api/* responses are always JSON, even on uncaught errors, so the
    frontend never sees an empty body or an HTML 500 (which breaks res.json())."""
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except Exception as exc:
        if request.path.startswith("/api/"):
            logger.exception("unhandled error on %s", request.path)
            return web.json_response({"success": False, "error": str(exc)}, status=500)
        raise


def detect_lan_ip() -> str:
    """Best-effort primary LAN IP via the OS routing table (no packets are sent)."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


class AudioFileServer:
    def __init__(self, audio_dir: str = "/audio", host: str = "0.0.0.0", port: int = 8766):
        self.audio_dir = Path(audio_dir)
        self.host = host
        self.port = port
        self._detected_ip = detect_lan_ip()
        self._app = web.Application(middlewares=[_api_json_error_middleware])
        self._app.router.add_get("/health", self._health)
        self._app.router.add_get("/", self._index)
        self._app.router.add_get("/audio/{filename:.*}", self._serve_audio)
        self._runner = None

    def add_routes(self, routes):
        self._app.router.add_routes(routes)

    @property
    def lan_ip(self) -> str:
        """Configured HTTP_HOST if set (WebUI can change it at runtime), else the auto-detected LAN IP."""
        return os.environ.get("HTTP_HOST") or self._detected_ip

    def resolve_path(self, filepath: str) -> Path:
        raw_path = str(filepath).replace("\\", "/")
        posix_path = PurePosixPath(raw_path)
        audio_root = PurePosixPath(str(self.audio_dir).replace("\\", "/"))
        host_audio_dir = os.environ.get("AUDIO_HOST_DIR", "")

        if host_audio_dir:
            host_root = PurePosixPath(host_audio_dir.replace("\\", "/"))
            try:
                rel = posix_path.relative_to(host_root)
                return self.audio_dir.joinpath(*rel.parts)
            except ValueError:
                pass

        try:
            posix_path.relative_to(audio_root)
            return Path(raw_path)
        except ValueError:
            pass

        if posix_path.is_absolute():
            return Path(raw_path)
        return self.audio_dir.joinpath(*posix_path.parts)

    def get_url(self, filepath: str) -> str:
        if filepath.startswith(("http://", "https://")):
            return filepath
        path = self.resolve_path(filepath)
        rel = PurePosixPath(str(path).replace("\\", "/")).relative_to(
            PurePosixPath(str(self.audio_dir).replace("\\", "/"))
        )
        return f"http://{self.lan_ip}:{self.port}/audio/{rel}"

    def path_from_url(self, url: str) -> Path | None:
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"}:
            return None
        if parsed.path == "" or not parsed.path.startswith("/audio/"):
            return None
        hosts = {self.lan_ip, self._detected_ip, "127.0.0.1", "localhost"}
        if parsed.hostname not in hosts or parsed.port != self.port:
            return None
        rel = PurePosixPath(unquote(parsed.path.removeprefix("/audio/")))
        if rel.is_absolute() or ".." in rel.parts:
            return None
        return self.audio_dir.joinpath(*rel.parts)

    async def _health(self, request: web.Request) -> web.Response:
        return web.json_response({"status": "ok"})

    async def _index(self, request: web.Request) -> web.Response:
        index_file = STATIC_DIR / "index.html"
        if index_file.exists():
            return web.FileResponse(index_file)
        return web.Response(text="WebUI not found", status=404)

    async def _serve_audio(self, request: web.Request) -> web.Response:
        filename = request.match_info["filename"]
        filepath = self.audio_dir / filename
        if not filepath.exists():
            return web.Response(status=404, text=f"File not found: {filename}")
        if not filepath.resolve().is_relative_to(self.audio_dir.resolve()):
            return web.Response(status=403, text="Access denied")
        suffix = filepath.suffix.lower()
        content_types = {
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
            ".ogg": "audio/ogg",
            ".flac": "audio/flac",
            ".m4a": "audio/mp4",
        }
        content_type = content_types.get(suffix, "application/octet-stream")
        return web.FileResponse(filepath, headers={"Content-Type": content_type})

    async def start(self):
        if STATIC_DIR.exists() and (STATIC_DIR / "assets").exists():
            self._app.router.add_static("/assets", STATIC_DIR / "assets")
        self._runner = web.AppRunner(self._app)
        await self._runner.setup()
        site = web.TCPSite(self._runner, self.host, self.port)
        await site.start()
        logger.info(f"Audio file server started on {self.host}:{self.port}")

    async def stop(self):
        if self._runner:
            await self._runner.cleanup()
