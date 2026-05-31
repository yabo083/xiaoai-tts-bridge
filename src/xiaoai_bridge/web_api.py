import os
import json
import logging
from pathlib import Path

from aiohttp import web

from .speaker import XiaoaiSpeaker, AuthExpiredError, BridgeError, TOKEN_FILE, IO_TOKEN_FILE, _use_proxy
from .auth import LoginFlow, write_token_files
from .audio_normalizer import AudioNormalizer
from .playback import prepare_playback_url, prepare_playback_urls

logger = logging.getLogger(__name__)

CONFIG_FILE = Path(os.environ.get("CONFIG_FILE_PATH", "/data/config.json"))

# HTTP status per error code; auth needs a re-login, the rest are upstream/transient.
_CODE_STATUS = {"auth_expired": 401, "miio_auth": 403, "invalid_device": 200, "timeout": 504, "network": 502, "upstream": 502, "unknown": 500}


def _read_config() -> dict:
    if CONFIG_FILE.exists():
        try:
            return json.loads(CONFIG_FILE.read_text())
        except (json.JSONDecodeError, OSError):
            pass
    return {}


def _write_config(cfg: dict):
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2))


def _error_response(exc: Exception) -> web.Response:
    """Map backend errors to JSON with a machine-readable code, preserving the real
    message. Only auth_expired prompts a re-login."""
    code = getattr(exc, "code", "unknown")
    status = _CODE_STATUS.get(code, 500)
    body = {"success": False, "error": str(exc), "error_code": code}
    if isinstance(exc, AuthExpiredError):
        body["action_required"] = "请在 WebUI 重新登录小米账号"
    return web.json_response(body, status=status)


def create_api_routes(speaker: XiaoaiSpeaker, audio_server) -> list:
    routes = web.RouteTableDef()
    normalizer = AudioNormalizer(audio_server.audio_dir)
    # Holds the live LoginFlow across the SMS-verification window (single in-flight login).
    flow_holder: dict = {}

    def _persist_login(user: str, token: dict):
        write_token_files(token, TOKEN_FILE, IO_TOKEN_FILE)
        cfg = _read_config()
        cfg["mi_user"] = user
        cfg["mi_user_id"] = token.get("userId", "")
        cfg["mi_pass"] = ""  # never store the password; the token files are the credential now
        cfg["auth_method"] = "password"
        cfg.pop("mi_token", None)
        _write_config(cfg)
        os.environ["MI_USER"] = user

    async def _drop_flow():
        flow = flow_holder.pop("flow", None)
        if flow is not None:
            await flow.close()

    @routes.post("/api/login")
    async def login(request):
        """Begin a password login. Returns status=ok | need_verify (with masked phone) | error."""
        data = await request.json()
        user = (data.get("user") or "").strip()
        password = data.get("password") or ""
        host = data.get("http_host")
        if not user or not password:
            return web.json_response({"success": False, "error": "请填写账号和密码"}, status=400)
        if host:
            cfg = _read_config()
            cfg["http_host"] = host
            _write_config(cfg)
            os.environ["HTTP_HOST"] = host

        await _drop_flow()
        flow = LoginFlow(trust_env=_use_proxy(_read_config()))
        try:
            result = await flow.begin(user, password)
        except Exception as e:
            await flow.close()
            return _error_response(e)

        if result["status"] == "ok":
            _persist_login(user, result["token"])
            await speaker.reset()
            return web.json_response({"success": True, "status": "ok"})
        if result["status"] == "need_verify":
            flow_holder["flow"] = flow  # keep the session alive for send-code / verify
            return web.json_response({"success": False, "status": "need_verify", "phone": result.get("phone", "")})
        await flow.close()
        return web.json_response({"success": False, "status": "error", "error": result.get("error", "登录失败")}, status=400)

    @routes.post("/api/login/send-code")
    async def login_send_code(request):
        """Send the SMS verification code to the account's bound phone."""
        flow = flow_holder.get("flow")
        if flow is None:
            return web.json_response({"success": False, "error": "没有待验证的登录，请重新发起登录"}, status=400)
        try:
            res = await flow.send_code()
        except Exception as e:
            return _error_response(e)
        if res["status"] == "sent":
            return web.json_response({"success": True, "wait": res.get("wait", 60)})
        return web.json_response({"success": False, "error": res.get("error", "发送验证码失败")}, status=400)

    @routes.post("/api/login/verify")
    async def login_verify(request):
        """Submit the SMS code; on success persist tokens and finish login."""
        data = await request.json()
        code = (data.get("code") or "").strip()
        if not code:
            return web.json_response({"success": False, "error": "请输入验证码"}, status=400)
        flow = flow_holder.get("flow")
        if flow is None:
            return web.json_response({"success": False, "error": "没有待验证的登录，请重新发起登录"}, status=400)
        try:
            result = await flow.submit_code(code)
        except Exception as e:
            await _drop_flow()
            return _error_response(e)

        flow_holder.pop("flow", None)  # flow already closed itself on completion
        if result["status"] == "ok":
            _persist_login(flow.user, result["token"])
            await speaker.reset()
            return web.json_response({"success": True, "status": "ok"})
        return web.json_response({"success": False, "status": "error", "error": result.get("error", "验证失败")}, status=400)

    @routes.post("/api/logout")
    async def logout(request):
        """Clear all stored credentials + cached tokens so the user can switch accounts
        or re-login from scratch (e.g. passToken -> password)."""
        await _drop_flow()
        cfg = _read_config()
        for key in ("mi_user", "mi_pass", "mi_token", "mi_user_id", "auth_method"):
            cfg.pop(key, None)
        _write_config(cfg)
        for f in (TOKEN_FILE, IO_TOKEN_FILE):
            try:
                f.unlink(missing_ok=True)
            except OSError:
                logger.warning("could not remove token file %s", f, exc_info=True)
        for env_key in ("MI_USER", "MI_PASS"):
            os.environ.pop(env_key, None)
        await speaker.reset()
        return web.json_response({"success": True})

    @routes.get("/api/config")
    async def get_config(request):
        cfg = _read_config()
        return web.json_response({
            "mi_user": cfg.get("mi_user", ""),
            "mi_user_id": cfg.get("mi_user_id", ""),
            "mi_did": cfg.get("mi_did", ""),
            "http_host": cfg.get("http_host", os.environ.get("HTTP_HOST") or audio_server.lan_ip),
            "audio_host_dir": cfg.get("audio_host_dir", "/tmp/tts-audio"),
            "has_password": bool(cfg.get("mi_pass", "")),
            "has_token": bool(cfg.get("mi_token", "")),
            "auth_method": cfg.get("auth_method", ""),
            "mi_use_proxy": bool(cfg.get("mi_use_proxy", os.environ.get("MI_USE_PROXY", "").lower() in {"1", "true", "yes"})),
        })

    @routes.post("/api/config")
    async def save_config(request):
        data = await request.json()
        cfg = _read_config()
        for key in ("mi_user", "mi_pass", "mi_did", "http_host", "audio_host_dir", "mi_token", "auth_method", "mi_user_id"):
            if key in data and data[key]:
                cfg[key] = data[key]
        if "mi_use_proxy" in data:
            cfg["mi_use_proxy"] = bool(data["mi_use_proxy"])
        _write_config(cfg)
        os.environ["MI_USER"] = cfg.get("mi_user", "")
        os.environ["MI_PASS"] = cfg.get("mi_pass", "")
        os.environ["MI_DID"] = cfg.get("mi_did", "")
        os.environ["HTTP_HOST"] = cfg.get("http_host", os.environ.get("HTTP_HOST", ""))
        os.environ["AUDIO_HOST_DIR"] = cfg.get("audio_host_dir", os.environ.get("AUDIO_HOST_DIR", ""))
        speaker.device_id = cfg.get("mi_did", "")
        await speaker.reset()
        return web.json_response({"success": True})

    @routes.get("/api/devices")
    async def list_devices(request):
        try:
            devices = await speaker.list_devices()
            return web.json_response({"success": True, "devices": devices})
        except Exception as e:
            logger.exception("list_devices failed")
            return _error_response(e)

    @routes.get("/api/home-devices")
    async def list_home_devices(request):
        """All Mi Home (MiIO) devices — lights, plugs, sensors, etc. — not just speakers."""
        try:
            devices = await speaker.list_home_devices()
            return web.json_response({"success": True, "devices": devices})
        except Exception as e:
            logger.exception("list_home_devices failed")
            return _error_response(e)

    @routes.get("/api/status")
    async def get_status(request):
        try:
            return web.json_response(await speaker.get_status())
        except Exception as e:
            return _error_response(e)

    @routes.post("/api/play")
    async def play_audio(request):
        data = await request.json()
        audio_path = data.get("audio_path", "")
        if not audio_path:
            return web.json_response({"success": False, "error": "audio_path required"}, status=400)
        resolved_path = audio_server.resolve_path(audio_path)
        if not resolved_path.exists():
            return web.json_response({"success": False, "error": f"File not found: {audio_path}"}, status=404)
        try:
            url = audio_server.get_url(audio_path)
            play_mode = data.get("play_mode", "once")
            url = prepare_playback_url(url, play_mode, audio_server, normalizer)
            result = await speaker.play_url(
                url,
                play_mode=play_mode,
                loop=data.get("loop"),
                volume=data.get("volume"),
            )
            return web.json_response(result)
        except Exception as e:
            return _error_response(e)

    @routes.post("/api/play-url")
    async def play_url(request):
        data = await request.json()
        raw_urls = data.get("urls") or ([data["url"]] if data.get("url") else [])
        urls = [u for u in raw_urls if isinstance(u, str)]
        if not urls or any(not u.startswith(("http://", "https://")) for u in urls):
            return web.json_response({"success": False, "error": "valid url(s) required"}, status=400)
        try:
            play_mode = data.get("play_mode", "once")
            urls = prepare_playback_urls(urls, play_mode, audio_server, normalizer)
            result = await speaker.play_list(
                urls,
                play_mode=play_mode,
                loop=data.get("loop"),
                volume=data.get("volume"),
            )
            return web.json_response(result)
        except Exception as e:
            return _error_response(e)

    @routes.post("/api/control")
    async def control_playback(request):
        data = await request.json()
        action = data.get("action", "")
        if action not in {"pause", "resume", "stop"}:
            return web.json_response({"success": False, "error": "action must be pause, resume, or stop"}, status=400)
        try:
            return web.json_response(await speaker.control_playback(action))
        except Exception as e:
            return _error_response(e)

    @routes.post("/api/volume")
    async def set_volume(request):
        data = await request.json()
        volume = data.get("volume")
        if volume is None or not (1 <= volume <= 100):
            return web.json_response({"success": False, "error": "volume 1-100 required"}, status=400)
        try:
            return web.json_response(await speaker.set_volume(int(volume)))
        except Exception as e:
            return _error_response(e)

    @routes.get("/api/device/{did}/spec")
    async def get_device_spec(request):
        """Get MIoT spec for a device by its model."""
        did = request.match_info['did']
        try:
            # First get device info to find model
            devices = await speaker.list_home_devices()
            device = next((d for d in devices if d['did'] == did), None)
            if not device:
                return web.json_response({"success": False, "error": "Device not found"}, status=404)

            # Fetch spec from miot-spec.org
            spec_result = await speaker.miot_spec(device['model'])
            return web.json_response(spec_result)
        except Exception as e:
            logger.exception("get_device_spec failed")
            return _error_response(e)

    @routes.post("/api/device/{did}/control")
    async def control_device(request):
        """Generic device control endpoint."""
        did = request.match_info['did']
        data = await request.json()
        action_type = data.get("type")  # "get_props" | "set_props" | "action"

        try:
            if action_type == "get_props":
                props = data.get("props", [])
                result = await speaker.miot_get_props(did, props)
            elif action_type == "set_props":
                props = data.get("props", [])
                result = await speaker.miot_set_props(did, props)
            elif action_type == "action":
                siid = data.get("siid")
                aiid = data.get("aiid")
                args = data.get("args", [])
                result = await speaker.miot_action(did, siid, aiid, args)
            else:
                return web.json_response({"success": False, "error": "Invalid action type"}, status=400)

            return web.json_response(result)
        except Exception as e:
            return _error_response(e)

    @routes.get("/api/mcp-tools")
    async def get_mcp_tools(request):
        """Return all MCP tools exposed by this server for documentation/testing UI."""
        try:
            # Import here to avoid circular dependency
            from .server import list_tools as get_tool_list
            tools = await get_tool_list()
            tools_data = [
                {
                    "name": t.name,
                    "description": t.description,
                    "inputSchema": t.inputSchema,
                }
                for t in tools
            ]
            return web.json_response({"success": True, "tools": tools_data})
        except Exception as e:
            logger.exception("get_mcp_tools failed")
            return web.json_response({"success": False, "error": str(e)}, status=500)

    return list(routes)
