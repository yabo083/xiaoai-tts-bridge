import os
import json
import asyncio
import logging
from pathlib import Path

import aiohttp

logger = logging.getLogger(__name__)

CONFIG_FILE = Path(os.environ.get("CONFIG_FILE_PATH", "/data/config.json"))
TOKEN_FILE = Path(os.environ.get("MI_TOKEN_DIR", "/data")) / ".mi.token"
# MiIO (Mi Home device) login uses a different service sid and may fail under
# passToken-only auth. Give it a SEPARATE token store so its failure can never
# wipe the speaker's working token (miservice clears the whole file on login failure).
IO_TOKEN_FILE = Path(os.environ.get("MI_TOKEN_DIR", "/data")) / ".mi-io.token"

DEFAULT_REQUEST_TIMEOUT = float(os.environ.get("MINA_REQUEST_TIMEOUT", "10"))

# Xiaomi cloud is a mainland-China service that is usually reachable directly.
# A system HTTP(S)_PROXY (e.g. a VPN/clash proxy) routes the request out of the
# country and back, which is slow and flaky -> the "sometimes works" symptom.
# So we IGNORE the system proxy by default; enable it (WebUI toggle or
# MI_USE_PROXY=true) only when the host genuinely needs a proxy to reach the
# internet (e.g. some overseas hosts).
def _use_proxy(cfg: dict | None = None) -> bool:
    if cfg is None:
        cfg = _load_config()
    if "mi_use_proxy" in cfg:
        return bool(cfg["mi_use_proxy"])
    return os.environ.get("MI_USE_PROXY", "").lower() in {"1", "true", "yes"}


class BridgeError(RuntimeError):
    """Backend error carrying a machine-readable code so MCP/REST/WebUI can react
    appropriately. code ∈ {auth_expired, timeout, network, upstream, unknown}."""

    def __init__(self, message: str, code: str = "unknown"):
        super().__init__(message)
        self.code = code


class AuthExpiredError(BridgeError):
    """The Xiaomi login/token is rejected — the user must re-login."""

    def __init__(self, message: str = "小米账号登录已失效，请在 WebUI 重新登录"):
        super().__init__(message, code="auth_expired")


class MiioAuthError(BridgeError):
    """The Mi Home (device-control) API rejected the login. The speaker may still work;
    passToken often lacks device-control scope, so suggest password login instead of
    forcing a full re-login."""

    def __init__(self, message: str = "米家设备接口登录失败：passToken 可能不支持设备控制，建议改用账号密码登录"):
        super().__init__(message, code="miio_auth")


class InvalidDeviceError(BridgeError):
    """The configured device ID is not recognized or not controllable by the MiNA API."""

    def __init__(self, message: str = "音箱未配置或无控制权限"):
        super().__init__(message, code="invalid_device")


# Only genuine login-failure signals. NOTE: do NOT include generic words like
# "sign"/"token"/"ssecurity" — MiIO's signed API surfaces those on transient/network
# failures too, which previously mis-flagged a working account as "expired".
_AUTH_ERROR_MARKERS = (
    "login failed",
    "auth error",
    "unauthorized",
    "invalid passtoken",
    "passtoken expired",
)
_NETWORK_ERROR_MARKERS = (
    "connection reset", "connection refused", "connection aborted",
    "cannot connect", "connect call failed", "name or service not known",
    "temporary failure in name resolution", "ssl", "certificate",
    "connection timeout", "server disconnected",
)
_INVALID_DEVICE_MARKERS = (
    "invalid admin",
)

PLAY_MODES = {"once", "music"}

_STATUS_CODE_MAP = {0: "idle", 1: "playing", 2: "paused", 3: "buffering"}


def _classify_error(exc: Exception) -> str:
    msg = str(exc).lower()
    if any(m in msg for m in _AUTH_ERROR_MARKERS):
        return "auth_expired"
    if any(m in msg for m in _INVALID_DEVICE_MARKERS):
        return "invalid_device"
    if any(m in msg for m in _NETWORK_ERROR_MARKERS):
        return "network"
    return "unknown"


def _load_config() -> dict:
    if CONFIG_FILE.exists():
        try:
            return json.loads(CONFIG_FILE.read_text())
        except (json.JSONDecodeError, OSError):
            pass
    return {}


def _read_token_file(path: Path) -> dict:
    if path.exists():
        try:
            return json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            pass
    return {}


def _get_random(length):
    import random
    import string
    return ''.join(random.choices(string.ascii_uppercase + string.digits, k=length))


class XiaoaiSpeaker:
    def __init__(self):
        self.device_id = os.environ.get("MI_DID", "")
        self._account = None
        self._service = None
        self._io_service = None
        self._session = None
        self._service_lock = asyncio.Lock()

    async def _ensure_service(self):
        if self._service is not None:
            return
        async with self._service_lock:
            if self._service is not None:
                return
            from miservice import MiAccount, MiNAService, MiTokenStore

            cfg = _load_config()
            username = cfg.get("mi_user", "") or os.environ.get("MI_USER", "")
            password = cfg.get("mi_pass", "") or os.environ.get("MI_PASS", "")
            token_str = cfg.get("mi_token", "")
            user_id = cfg.get("mi_user_id", "")
            self.device_id = cfg.get("mi_did", "") or self.device_id or os.environ.get("MI_DID", "")

            if not username and not user_id:
                raise RuntimeError("小米账号未配置，请在 WebUI 中填写")

            token_dir = Path(os.environ.get("MI_TOKEN_DIR", "/data"))
            token_dir.mkdir(parents=True, exist_ok=True)

            cached = _read_token_file(TOKEN_FILE)
            has_cached_login = bool(cached.get("micoapi") and cached.get("passToken"))

            if token_str and user_id:
                token_data = {
                    "deviceId": _get_random(16),
                    "userId": user_id,
                    "passToken": token_str,
                }
                if cached.get("passToken") == token_str and cached.get("userId") == user_id:
                    token_data = cached
                TOKEN_FILE.write_text(json.dumps(token_data, indent=2))
                password = ""
            elif has_cached_login:
                # Password login (via auth.py) already wrote full service tokens to the file.
                password = ""
            elif not password:
                raise RuntimeError("密码或 passToken 未配置，请在 WebUI 中填写")

            token_store = MiTokenStore(str(TOKEN_FILE))
            timeout = aiohttp.ClientTimeout(total=DEFAULT_REQUEST_TIMEOUT + 5)
            self._session = aiohttp.ClientSession(trust_env=_use_proxy(cfg), timeout=timeout)
            self._account = MiAccount(self._session, username or "token_user", password, token_store)
            self._service = MiNAService(self._account)

    async def reset(self):
        """Drop the cached service and close the HTTP session so the next call re-logs in cleanly."""
        async with self._service_lock:
            if self._session is not None:
                try:
                    await self._session.close()
                except Exception:
                    logger.warning("error while closing mi session", exc_info=True)
            self._session = None
            self._account = None
            self._service = None
            self._io_service = None

    async def _request(self, factory, *, timeout: float | None = None, retries: int = 1):
        """Call a MiNA/MiIO cloud method with a timeout and bounded retry on timeout.

        Errors are classified (auth_expired / timeout / network / unknown). Only a
        genuine login failure becomes AuthExpiredError; everything else keeps its real
        message so the UI shows what actually went wrong instead of a misleading
        're-login' prompt.
        """
        timeout = DEFAULT_REQUEST_TIMEOUT if timeout is None else timeout
        attempt = 0
        while True:
            try:
                return await asyncio.wait_for(factory(), timeout)
            except asyncio.TimeoutError:
                attempt += 1
                if attempt > retries:
                    logger.warning("MiNA request timed out after %s retries", retries)
                    raise BridgeError(
                        f"请求小米云超时（>{timeout:.0f}s）。可能是网络不稳定；若本机需代理才能上网可在配置里开启代理。",
                        code="timeout",
                    )
                logger.warning("MiNA request timed out, retrying (%d/%d)", attempt, retries)
                await asyncio.sleep(1.0)
            except BridgeError:
                raise
            except Exception as exc:
                code = _classify_error(exc)
                if code == "auth_expired":
                    logger.warning("MiNA auth error, login expired: %s", exc)
                    raise AuthExpiredError() from exc
                if code == "invalid_device":
                    logger.warning("MiNA rejected device_id=%s (invalid admin): %s", self.device_id, exc)
                    raise InvalidDeviceError() from exc
                if code == "network":
                    logger.warning("MiNA network error: %s", exc)
                    raise BridgeError(f"连接小米云失败：{exc}", code="network") from exc
                logger.warning("MiNA request failed: %s", exc)
                raise BridgeError(f"小米云返回错误：{exc}", code="upstream") from exc

    async def play_url(
        self,
        url: str,
        play_mode: str = "once",
        loop: bool | None = None,
        volume: int | None = None,
    ) -> dict:
        """Play a single audio URL.

        play_mode='once'  -> play through one time (no loop, no early cutoff).
        play_mode='music' -> play and loop the track until stopped (loop defaults True for music).
        """
        return await self.play_list([url], play_mode=play_mode, loop=loop, volume=volume)

    async def play_list(
        self,
        urls: list[str],
        play_mode: str = "once",
        loop: bool | None = None,
        volume: int | None = None,
    ) -> dict:
        """Play one or more audio URLs as a playlist.

        - 'once':  play the list through a single time, then stop.
        - 'music': play the list; loop defaults to True (whole-list loop) unless overridden.
        """
        if not urls:
            raise ValueError("urls must not be empty")
        if play_mode not in PLAY_MODES:
            raise ValueError(f"play_mode must be one of {sorted(PLAY_MODES)}")

        await self._ensure_service()

        warnings = []
        if volume is not None:
            try:
                await self.set_volume(volume)
            except AuthExpiredError:
                raise
            except Exception as exc:
                warnings.append(f"set_volume failed: {exc}")
                logger.warning("set_volume failed before play: %s", exc)

        should_loop = (play_mode == "music") if loop is None else bool(loop)
        result = await self._request(
            lambda: self._play_music_list(urls, loop=should_loop)
        )
        logger.info("play_list result (%d urls, mode=%s, loop=%s): %s", len(urls), play_mode, should_loop, result)
        return {
            "success": True,
            "urls": urls,
            "count": len(urls),
            "play_mode": play_mode,
            "loop": should_loop,
            "warnings": warnings,
            "result": result,
        }

    async def _play_music_list(self, urls: list[str], loop: bool):
        """Send a player_play_music ubus request with N audio items.

        We build the playlist payload directly (instead of the library's single-track
        helper) so multiple URLs and a whole-list loop are supported on LX04-class
        speakers, which use the music-play API.
        """
        await self._ensure_service()
        device_id = self.device_id
        loop_type = 0 if loop else 1  # 0 = list loop, 1 = sequence-then-stop (Mi convention)
        audio_items = [
            {
                "item_id": {
                    "audio_id": f"{1582971365183456177 + i}",
                    "cp": {"album_id": "-1", "episode_index": 0, "id": "355454500", "name": "xiaowei"},
                },
                "stream": {"url": url},
            }
            for i, url in enumerate(urls)
        ]
        music = {
            "payload": {
                "audio_type": "MUSIC",
                "audio_items": audio_items,
                "list_params": {
                    "listId": "-1",
                    "loadmore_offset": 0,
                    "origin": "xiaowei",
                    "type": "MUSIC",
                    "loopType": loop_type,
                },
            },
            "play_behavior": "REPLACE_ALL",
        }
        return await self._service.ubus_request(
            device_id,
            "player_play_music",
            "mediaplayer",
            {"startaudioid": audio_items[0]["item_id"]["audio_id"], "music": json.dumps(music)},
        )

    async def get_status(self) -> dict:
        await self._ensure_service()
        result = await self._request(lambda: self._service.player_get_status(self.device_id))
        logger.info(f"get_status result: {result}")
        return {"success": True, "status": _parse_play_status(result)}

    async def control_playback(self, action: str) -> dict:
        await self._ensure_service()
        if action == "pause":
            result = await self._request(lambda: self._service.player_pause(self.device_id))
        elif action == "resume":
            result = await self._request(lambda: self._service.player_play(self.device_id))
        elif action == "stop":
            result = await self._request(lambda: self._service.player_stop(self.device_id))
        else:
            raise ValueError("action must be 'pause', 'resume', or 'stop'")
        logger.info(f"control_playback result: {result}")
        return {"success": True, "action": action, "result": result}

    async def set_volume(self, volume: int) -> dict:
        await self._ensure_service()
        result = await self._request(
            lambda: self._service.ubus_request(
                self.device_id, "player_set_volume", "mediaplayer", {"volume": volume}
            )
        )
        return {"success": True, "volume": volume, "result": result}

    async def list_devices(self) -> list:
        await self._ensure_service()
        # Try both master=0 and master=1 (some users' speakers only show with one)
        devices = await self._request(lambda: self._service.device_list(master=0))
        logger.info("MiNA device_list(master=0) returned: %s", devices)
        if not devices:
            try:
                devices = await self._request(lambda: self._service.device_list(master=1))
                logger.info("MiNA device_list(master=1) returned: %s", devices)
            except Exception as exc:
                logger.warning("MiNA device_list(master=1) failed: %s", exc)
        if not devices:
            return []
        return [
            {"name": d.get("name", ""), "did": d.get("deviceID", ""), "model": d.get("hardware", "")}
            for d in devices
        ]

    async def _ensure_io_service(self):
        """Build a MiIOService on its OWN MiAccount + token file. The Mi Home device API
        uses a different service sid; isolating its credentials means a device-API login
        failure can't clear the speaker's working token."""
        await self._ensure_service()
        if self._io_service is not None:
            return self._io_service
        async with self._service_lock:
            if self._io_service is not None:
                return self._io_service
            from miservice import MiAccount, MiIOService, MiTokenStore

            cfg = _load_config()
            username = cfg.get("mi_user", "") or os.environ.get("MI_USER", "")
            password = cfg.get("mi_pass", "") or os.environ.get("MI_PASS", "")
            token_str = cfg.get("mi_token", "")
            user_id = cfg.get("mi_user_id", "")

            io_cached = _read_token_file(IO_TOKEN_FILE)
            if io_cached.get("xiaomiio") and io_cached.get("passToken"):
                # Password login already wrote full xiaomiio service tokens here.
                password = ""
            elif token_str and user_id:
                IO_TOKEN_FILE.write_text(json.dumps(
                    {"deviceId": _get_random(16), "userId": user_id, "passToken": token_str},
                    indent=2,
                ))
                password = ""
            io_store = MiTokenStore(str(IO_TOKEN_FILE))
            io_account = MiAccount(self._session, username or "token_user", password, io_store)
            self._io_service = MiIOService(io_account)
            return self._io_service

    async def list_home_devices(self) -> list:
        io = await self._ensure_io_service()
        try:
            devices = await self._request(lambda: io.device_list())
        except AuthExpiredError as exc:
            # Speaker still works; this is specifically the device API rejecting our login.
            raise MiioAuthError() from exc
        return [
            {
                "name": d.get("name", ""),
                "did": str(d.get("did", "")),
                "model": d.get("model", ""),
                "online": d.get("isOnline", d.get("online")),
            }
            for d in devices
        ]

    async def miot_get_props(self, did: str, props: list[list[int]]) -> dict:
        io = await self._ensure_io_service()
        values = await self._request(lambda: io.miot_get_props(did, props))
        return {"success": True, "did": did, "props": props, "values": values}

    async def miot_set_props(self, did: str, props: list[list]) -> dict:
        io = await self._ensure_io_service()
        codes = await self._request(lambda: io.miot_set_props(did, props))
        return {"success": True, "did": did, "props": props, "codes": codes}

    async def miot_action(self, did: str, siid: int, aiid: int, args: list | None = None) -> dict:
        io = await self._ensure_io_service()
        code = await self._request(lambda: io.miot_action(did, [siid, aiid], args or []))
        return {"success": code == 0, "did": did, "siid": siid, "aiid": aiid, "code": code}

    async def miot_spec(self, model: str) -> dict:
        """Fetch MIoT device specification from miot-spec.org. Returns service/property/action definitions."""
        await self._ensure_service()
        try:
            # Fetch spec directly from miot-spec.org API
            # The miservice miot_spec returns a config file format, not JSON
            # So we fetch the JSON spec directly from the API
            import aiohttp
            url = f"https://miot-spec.org/miot-spec-v2/instances?status=all"
            async with self._session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status != 200:
                    return {"success": False, "model": model, "error": f"HTTP {resp.status}"}
                instances = await resp.json()
                # Find the instance for this model
                instance = None
                for inst in instances.get('instances', []):
                    if model in inst.get('model', ''):
                        instance = inst
                        break

                if not instance:
                    return {"success": False, "model": model, "error": "Model not found in miot-spec"}

                # Fetch the full spec
                spec_url = f"https://miot-spec.org/miot-spec-v2/instance?type={instance['type']}"
                async with self._session.get(spec_url, timeout=aiohttp.ClientTimeout(total=10)) as spec_resp:
                    if spec_resp.status != 200:
                        return {"success": False, "model": model, "error": f"HTTP {spec_resp.status}"}
                    spec = await spec_resp.json()

                    # Transform: add siid/piid/aiid aliases (miot-spec uses iid, but the
                    # frontend expects siid/piid for MIoT protocol compatibility).
                    for svc in spec.get("services", []):
                        svc["siid"] = svc.get("iid")
                        for prop in svc.get("properties", []):
                            prop["piid"] = prop.get("iid")
                            prop["siid"] = svc["siid"]
                        for act in svc.get("actions", []):
                            act["aiid"] = act.get("iid")
                            act["siid"] = svc["siid"]

                    return {"success": True, "model": model, "spec": spec}
        except Exception as e:
            logger.warning("miot_spec failed for model %s: %s", model, e)
            return {"success": False, "model": model, "error": str(e)}


def _parse_play_status(result) -> dict:
    """Normalize player_get_play_status, whose useful fields are buried in a JSON string at data.info."""
    raw = result
    if isinstance(result, (bytes, bytearray)):
        result = result.decode("utf-8", "ignore")
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except json.JSONDecodeError:
            return {"state": "unknown", "raw": raw}

    info = result
    if isinstance(result, dict):
        data = result.get("data", result)
        info = data.get("info", data) if isinstance(data, dict) else data
    if isinstance(info, str):
        try:
            info = json.loads(info)
        except json.JSONDecodeError:
            info = None
    if not isinstance(info, dict):
        return {"state": "unknown", "raw": raw}

    code = info.get("status")
    parsed = {
        "state": _STATUS_CODE_MAP.get(code, "unknown"),
        "is_playing": code == 1,
        "status_code": code,
        "volume": info.get("volume"),
        "loop_type": info.get("loop_type"),
    }
    song = info.get("play_song_detail")
    if isinstance(song, dict) and song:
        parsed["song"] = song
    return parsed
