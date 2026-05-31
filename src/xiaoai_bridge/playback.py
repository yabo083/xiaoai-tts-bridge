from .audio_normalizer import AudioNormalizer
from .audio_server import AudioFileServer


def prepare_playback_url(
    url: str,
    play_mode: str,
    audio_server: AudioFileServer,
    normalizer: AudioNormalizer,
) -> str:
    """For 'music' playback of a locally-served file, normalize it (ffmpeg resample)
    for reliable speaker compatibility. 'once' (short/TTS) plays as-is, and any URL
    not served by our own audio server is returned untouched."""
    if play_mode != "music":
        return url

    source_path = audio_server.path_from_url(url)
    if source_path is None or not source_path.exists():
        return url

    normalized_path = normalizer.normalize(source_path)
    return audio_server.get_url(str(normalized_path))


def prepare_playback_urls(
    urls: list[str],
    play_mode: str,
    audio_server: AudioFileServer,
    normalizer: AudioNormalizer,
) -> list[str]:
    return [prepare_playback_url(u, play_mode, audio_server, normalizer) for u in urls]
