import asyncio
import os


def _apply_local_defaults():
    """Load .env and fall back to user-writable paths when the container paths are absent.

    Container deployments set AUDIO_DIR=/audio, MI_TOKEN_DIR=/data, etc. via compose;
    these branches only fire for a bare `python -m xiaoai_bridge` on a dev machine.
    """
    try:
        from dotenv import load_dotenv
        load_dotenv()
    except ImportError:
        pass

    if not os.environ.get("MI_TOKEN_DIR") and not os.path.isdir("/data"):
        data_dir = os.path.join(os.path.expanduser("~"), ".xiaoai-tts-bridge")
        os.makedirs(data_dir, exist_ok=True)
        os.environ["MI_TOKEN_DIR"] = data_dir
        os.environ.setdefault("CONFIG_FILE_PATH", os.path.join(data_dir, "config.json"))

    if not os.environ.get("AUDIO_DIR") and not os.path.isdir("/audio"):
        audio_dir = os.path.join(os.environ["MI_TOKEN_DIR"], "audio") \
            if os.environ.get("MI_TOKEN_DIR") else os.path.join(os.path.expanduser("~"), ".xiaoai-tts-bridge", "audio")
        os.makedirs(audio_dir, exist_ok=True)
        os.environ["AUDIO_DIR"] = audio_dir


def run():
    _apply_local_defaults()
    from .server import main
    asyncio.run(main())


if __name__ == "__main__":
    run()
