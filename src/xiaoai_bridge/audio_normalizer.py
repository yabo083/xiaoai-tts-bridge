import hashlib
import logging
import os
import shutil
import subprocess
import time
from pathlib import Path

logger = logging.getLogger(__name__)


class AudioNormalizer:
    def __init__(self, audio_dir: Path):
        self.audio_dir = Path(audio_dir)
        self.cache_dir = self.audio_dir / ".xiaoai-cache"
        self.max_age_seconds = int(os.environ.get("NORMALIZED_AUDIO_MAX_AGE_SECONDS", str(7 * 24 * 3600)))
        self.max_total_bytes = int(os.environ.get("NORMALIZED_AUDIO_MAX_TOTAL_MB", "512")) * 1024 * 1024

    def normalize(self, source_path: Path) -> Path:
        source_path = Path(source_path)
        self.cleanup()
        if source_path.suffix.lower() != ".mp3":
            return source_path

        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            logger.warning("ffmpeg not found, using original audio: %s", source_path)
            return source_path

        target_path = self._target_path(source_path)
        if target_path.exists() and target_path.stat().st_size > 0:
            return target_path

        target_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target_path.with_suffix(".tmp.mp3")
        command = [
            ffmpeg,
            "-hide_banner",
            "-y",
            "-i",
            str(source_path),
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-b:a",
            "128k",
            "-id3v2_version",
            "3",
            str(tmp_path),
        ]
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
        tmp_path.replace(target_path)
        logger.info("normalized audio %s -> %s", source_path, target_path)
        self.cleanup()
        return target_path

    def cleanup(self):
        if not self.cache_dir.exists():
            return
        now = time.time()
        files = [path for path in self.cache_dir.glob("*.mp3") if path.is_file()]
        for path in files:
            try:
                if now - path.stat().st_mtime > self.max_age_seconds:
                    path.unlink()
            except OSError:
                logger.warning("failed to remove expired normalized audio: %s", path)

        files = sorted(
            [path for path in self.cache_dir.glob("*.mp3") if path.is_file()],
            key=lambda path: path.stat().st_mtime,
        )
        total = sum(path.stat().st_size for path in files)
        for path in files:
            if total <= self.max_total_bytes:
                break
            try:
                size = path.stat().st_size
                path.unlink()
                total -= size
            except OSError:
                logger.warning("failed to remove oversized normalized audio: %s", path)

    def _target_path(self, source_path: Path) -> Path:
        stat = source_path.stat()
        cache_key = f"{source_path.resolve()}:{stat.st_mtime_ns}:{stat.st_size}:mp3-44100-128k-id3v23"
        digest = hashlib.sha256(cache_key.encode("utf-8")).hexdigest()[:24]
        return self.cache_dir / f"{source_path.stem}-{digest}-xiaoai.mp3"
