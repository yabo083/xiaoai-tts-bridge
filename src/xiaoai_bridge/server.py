import os
import json
import asyncio
import logging
import contextlib

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.server.sse import SseServerTransport
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from starlette.applications import Starlette
from starlette.routing import Route, Mount
from mcp.types import Tool, TextContent
import uvicorn

from .audio_server import AudioFileServer
from .audio_normalizer import AudioNormalizer
from .playback import prepare_playback_url, prepare_playback_urls
from .speaker import XiaoaiSpeaker, AuthExpiredError, BridgeError

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Server("xiaoai-tts-bridge")
speaker = XiaoaiSpeaker()
audio_server = AudioFileServer(
    audio_dir=os.environ.get("AUDIO_DIR", "/audio"),
    host="0.0.0.0",
    port=int(os.environ.get("HTTP_PORT", "8766")),
)
audio_normalizer = AudioNormalizer(audio_server.audio_dir)


@app.list_tools()
async def list_tools() -> list[Tool]:
    tools = [
        Tool(
            name="play_audio",
            description="Play a local audio file (mp3/wav) on the Xiaomi speaker. Plays through once by default.",
            inputSchema={
                "type": "object",
                "properties": {
                    "audio_path": {
                        "type": "string",
                        "description": "Absolute path to the audio file on this host",
                    },
                    "volume": {
                        "type": "integer",
                        "description": "Set volume before playing (1-100). Optional.",
                        "minimum": 1,
                        "maximum": 100,
                    },
                    "play_mode": {
                        "type": "string",
                        "description": "'once' plays the audio through one time (default). 'music' plays and loops until stopped.",
                        "enum": ["once", "music"],
                        "default": "once",
                    },
                    "loop": {
                        "type": "boolean",
                        "description": "Loop playback. Defaults to false for 'once' and true for 'music'.",
                    },
                },
                "required": ["audio_path"],
            },
        ),
        Tool(
            name="play_url",
            description="Play one or more HTTP audio URLs on the Xiaomi speaker. Pass multiple urls for a playlist. Plays through once by default.",
            inputSchema={
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "HTTP or HTTPS URL of a single audio file",
                    },
                    "urls": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "A playlist of HTTP/HTTPS audio URLs, played in order. Use this instead of 'url' for multiple tracks.",
                    },
                    "volume": {
                        "type": "integer",
                        "description": "Set volume before playing (1-100). Optional.",
                        "minimum": 1,
                        "maximum": 100,
                    },
                    "play_mode": {
                        "type": "string",
                        "description": "'once' plays the list through one time (default). 'music' loops the list until stopped.",
                        "enum": ["once", "music"],
                        "default": "once",
                    },
                    "loop": {
                        "type": "boolean",
                        "description": "Loop the whole list. Defaults to false for 'once' and true for 'music'.",
                    },
                },
            },
        ),
        Tool(
            name="get_status",
            description="Get the current playback status and volume of the speaker",
            inputSchema={
                "type": "object",
                "properties": {},
            },
        ),
        Tool(
            name="list_home_devices",
            description="List all Mi Home devices available to the Xiaomi account, not just speakers",
            inputSchema={"type": "object", "properties": {}},
        ),
        Tool(
            name="miot_get_props",
            description="Read MIoT properties from a Mi Home device. props is [[siid, piid], ...].",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Mi Home device id"},
                    "props": {
                        "type": "array",
                        "items": {
                            "type": "array",
                            "items": {"type": "integer"},
                            "minItems": 2,
                            "maxItems": 2,
                        },
                        "description": "Property ids as [siid, piid] pairs",
                    },
                },
                "required": ["did", "props"],
            },
        ),
        Tool(
            name="miot_set_props",
            description="Set MIoT properties on a Mi Home device. props is [[siid, piid, value], ...].",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Mi Home device id"},
                    "props": {
                        "type": "array",
                        "items": {"type": "array", "minItems": 3},
                        "description": "Property values as [siid, piid, value] triples",
                    },
                },
                "required": ["did", "props"],
            },
        ),
        Tool(
            name="miot_action",
            description="Call a MIoT action on a Mi Home device",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Mi Home device id"},
                    "siid": {"type": "integer", "description": "Service instance id"},
                    "aiid": {"type": "integer", "description": "Action instance id"},
                    "args": {"type": "array", "description": "Optional action inputs", "default": []},
                },
                "required": ["did", "siid", "aiid"],
            },
        ),
        Tool(
            name="control_playback",
            description="Pause, resume, or stop current Xiaomi speaker playback",
            inputSchema={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "Playback control action",
                        "enum": ["pause", "resume", "stop"],
                    },
                },
                "required": ["action"],
            },
        ),
        # ── High-level semantic device tools ──
        Tool(
            name="toggle_device",
            description="Toggle any smart device on/off (lights, plugs, switches, etc.). Automatically detects the right control property.",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Device ID from list_home_devices"},
                },
                "required": ["did"],
            },
        ),
        Tool(
            name="turn_on",
            description="Turn a smart device on (lights, plugs, switches).",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Device ID from list_home_devices"},
                },
                "required": ["did"],
            },
        ),
        Tool(
            name="turn_off",
            description="Turn a smart device off.",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Device ID from list_home_devices"},
                },
                "required": ["did"],
            },
        ),
        Tool(
            name="set_brightness",
            description="Set brightness level for a light (0-100). Safe to call on any device — returns friendly error if the device doesn't support brightness.",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Device ID from list_home_devices"},
                    "level": {"type": "integer", "description": "Brightness level 0-100", "minimum": 0, "maximum": 100},
                },
                "required": ["did", "level"],
            },
        ),
        Tool(
            name="get_power_usage",
            description="Read real-time power consumption info from a smart plug (current power, total energy, voltage, current, temperature). Returns structured data the AI can summarize in natural language.",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Plug device ID from list_home_devices"},
                },
                "required": ["did"],
            },
        ),
        Tool(
            name="get_device_status",
            description="Get ALL readable properties from any device in human-readable text. Lists every property with its current value. Useful for understanding what a device can do or diagnosing issues.",
            inputSchema={
                "type": "object",
                "properties": {
                    "did": {"type": "string", "description": "Device ID from list_home_devices"},
                },
                "required": ["did"],
            },
        ),
    ]
    return tools


@app.call_tool()
async def call_tool(name: str, arguments: dict) -> list[TextContent]:
    try:
        if name == "play_audio":
            return await _handle_play_audio(arguments)
        elif name == "play_url":
            return await _handle_play_url(arguments)
        elif name == "get_status":
            return await _handle_get_status(arguments)
        elif name == "list_home_devices":
            return await _handle_list_home_devices(arguments)
        elif name == "miot_get_props":
            return await _handle_miot_get_props(arguments)
        elif name == "miot_set_props":
            return await _handle_miot_set_props(arguments)
        elif name == "miot_action":
            return await _handle_miot_action(arguments)
        elif name == "control_playback":
            return await _handle_control_playback(arguments)
        elif name == "toggle_device":
            return await _handle_toggle_device(arguments)
        elif name == "turn_on":
            return await _handle_set_device_on(arguments)
        elif name == "turn_off":
            return await _handle_set_device_off(arguments)
        elif name == "set_brightness":
            return await _handle_set_brightness(arguments)
        elif name == "get_power_usage":
            return await _handle_get_device_power_info(arguments)
        elif name == "get_device_status":
            return await _handle_get_device_summary(arguments)
        else:
            return [TextContent(type="text", text=f"Unknown tool: {name}")]
    except AuthExpiredError as e:
        logger.warning("auth expired in tool %s", name)
        payload = {"success": False, "error": str(e), "error_code": "auth_expired",
                   "action_required": "请在 WebUI 重新登录小米账号"}
        return [TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))]
    except BridgeError as e:
        logger.warning("tool %s failed: %s", name, e)
        payload = {"success": False, "error": str(e), "error_code": e.code}
        return [TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))]
    except Exception as e:
        logger.exception(f"Error in tool {name}")
        payload = {"success": False, "error": str(e), "error_code": "unknown"}
        return [TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))]


async def _handle_play_audio(args: dict) -> list[TextContent]:
    audio_path = args["audio_path"]
    resolved_path = audio_server.resolve_path(audio_path)
    if not resolved_path.exists():
        return [TextContent(type="text", text=f"File not found: {audio_path}")]

    url = audio_server.get_url(audio_path)
    play_mode = args.get("play_mode", "once")
    url = prepare_playback_url(url, play_mode, audio_server, audio_normalizer)
    result = await speaker.play_url(
        url,
        play_mode=play_mode,
        loop=args.get("loop"),
        volume=args.get("volume"),
    )
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_play_url(args: dict) -> list[TextContent]:
    raw_urls = args.get("urls") or ([args["url"]] if args.get("url") else [])
    urls = [u for u in raw_urls if isinstance(u, str)]
    if not urls:
        return [TextContent(type="text", text="Provide 'url' or a non-empty 'urls' list")]
    bad = [u for u in urls if not u.startswith(("http://", "https://"))]
    if bad:
        return [TextContent(type="text", text=f"Invalid audio URL(s): {bad}")]

    play_mode = args.get("play_mode", "once")
    urls = prepare_playback_urls(urls, play_mode, audio_server, audio_normalizer)
    result = await speaker.play_list(
        urls,
        play_mode=play_mode,
        loop=args.get("loop"),
        volume=args.get("volume"),
    )
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_get_status(args: dict) -> list[TextContent]:
    result = await speaker.get_status()
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_list_home_devices(args: dict) -> list[TextContent]:
    result = {"success": True, "devices": await speaker.list_home_devices()}
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_miot_get_props(args: dict) -> list[TextContent]:
    result = await speaker.miot_get_props(args["did"], args["props"])
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_miot_set_props(args: dict) -> list[TextContent]:
    result = await speaker.miot_set_props(args["did"], args["props"])
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_miot_action(args: dict) -> list[TextContent]:
    result = await speaker.miot_action(args["did"], int(args["siid"]), int(args["aiid"]), args.get("args") or [])
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_control_playback(args: dict) -> list[TextContent]:
    result = await speaker.control_playback(args["action"])
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


# ═══════════════════════════════════════════════════════════
# High-level semantic device tools (lights, plugs, switches)
# ═══════════════════════════════════════════════════════════

def _find_properties(spec: dict, *type_names: str) -> list[tuple[int, int, dict]]:
    """Search all services for properties matching any of the given type URN suffixes.
    Returns [(siid, piid, property_def), ...] for all matches."""
    results: list[tuple[int, int, dict]] = []
    for svc in spec.get("spec", {}).get("services", []):
        for prop in svc.get("properties", []):
            prop_type = prop.get("type", "")
            if any(f":property:{tn}:" in prop_type for tn in type_names):
                siid = prop.get("siid") or prop.get("iid")
                piid = prop.get("piid") or prop.get("iid")
                if siid is not None and piid is not None:
                    results.append((siid, piid, prop))
    return results


def _get_prop_range(prop: dict) -> tuple[int, int, int] | None:
    r = prop.get("value-range")
    if r and len(r) >= 3:
        return (int(r[0]), int(r[1]), int(r[2]))
    return None


def _format_prop_value(prop: dict, value) -> str:
    """Format a property value into a human-readable string with unit."""
    fmt = prop.get("format", "")
    desc = prop.get("description", "")
    if fmt == "bool":
        return "开" if value else "关"
    # Check value-list for enum descriptions
    vl = prop.get("value-list")
    if vl:
        for item in vl:
            if item.get("value") == value:
                return item.get("description", str(value))
    # Add common units based on description/type
    t = prop.get("type", "")
    if any(x in t for x in (":power:", ":electric-power", ":power-consumption")):
        return f"{value} W"
    if any(x in t for x in (":energy:", ":electric-energy")):
        return f"{value} kWh"
    if ":voltage" in t:
        return f"{value} V"
    if ":electric-current" in t or ":current" in t:
        return f"{value} A"
    if ":temperature" in t and value > 20:
        return f"{value}°C"
    return str(value)


async def _resolve_device(did: str) -> tuple[str | None, dict | None]:
    """Look up device model by DID and fetch its MIoT spec.
    Returns (model, full_spec_response) or (None, None) on failure."""
    try:
        devices = await speaker.list_home_devices()
        model = None
        for d in devices:
            if d["did"] == did:
                model = d.get("model", "")
                break
        if not model:
            return None, None
        spec = await speaker.miot_spec(model)
        if not spec.get("success"):
            return None, None
        return model, spec
    except Exception:
        logger.exception("_resolve_device failed for %s", did)
        return None, None


async def _handle_toggle_device(args: dict) -> list[TextContent]:
    """Toggle any device on/off by finding its power property."""
    did = args["did"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到或无法获取规格"}, ensure_ascii=False))]

    matches = _find_properties(spec, "on", "switch", "power", "toggle")
    if not matches:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {model} 未找到开关属性"}, ensure_ascii=False))]

    siid, piid, prop = matches[0]
    read = await speaker.miot_get_props(did, [[siid, piid]])
    values = read.get("values", [])
    current = values[0] if values else None
    if isinstance(current, dict):
        current = current.get("value", current)

    new_val = not bool(current) if current is not None else True
    result = await speaker.miot_set_props(did, [[siid, piid, new_val]])
    success = result.get("success", False)

    state_str = "已开启" if new_val else "已关闭"
    return [TextContent(type="text", text=json.dumps({
        "success": success,
        "did": did,
        "model": model,
        "action": "toggle",
        "previous_state": "on" if current else "off",
        "current_state": "on" if new_val else "off",
        "message": f"{model} 已{state_str}",
    }, ensure_ascii=False))]


async def _handle_set_device_on(args: dict) -> list[TextContent]:
    """Turn a device on."""
    did = args["did"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到"}, ensure_ascii=False))]
    matches = _find_properties(spec, "on", "switch", "power", "toggle")
    if not matches:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {model} 未找到开关属性"}, ensure_ascii=False))]
    siid, piid, _ = matches[0]
    result = await speaker.miot_set_props(did, [[siid, piid, True]])
    return [TextContent(type="text", text=json.dumps({
        "success": result.get("success", False),
        "did": did, "model": model,
        "action": "turn_on",
        "message": f"{model} 已开启",
    }, ensure_ascii=False))]


async def _handle_set_device_off(args: dict) -> list[TextContent]:
    """Turn a device off."""
    did = args["did"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到"}, ensure_ascii=False))]
    matches = _find_properties(spec, "on", "switch", "power", "toggle")
    if not matches:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {model} 未找到开关属性"}, ensure_ascii=False))]
    siid, piid, _ = matches[0]
    result = await speaker.miot_set_props(did, [[siid, piid, False]])
    return [TextContent(type="text", text=json.dumps({
        "success": result.get("success", False),
        "did": did, "model": model,
        "action": "turn_off",
        "message": f"{model} 已关闭",
    }, ensure_ascii=False))]


async def _handle_set_brightness(args: dict) -> list[TextContent]:
    """Set light brightness (0-100)."""
    did = args["did"]
    level = args["level"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到"}, ensure_ascii=False))]

    matches = _find_properties(spec, "brightness", "dvalue")
    if not matches:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {model} 未找到亮度属性"}, ensure_ascii=False))]

    siid, piid, prop = matches[0]
    rng = _get_prop_range(prop)
    if rng:
        lo, hi, step = rng
        level = max(lo, min(hi, level))
        # Round to nearest step
        if step > 1:
            level = round(level / step) * step

    result = await speaker.miot_set_props(did, [[siid, piid, int(level)]])
    return [TextContent(type="text", text=json.dumps({
        "success": result.get("success", False),
        "did": did, "model": model,
        "action": "set_brightness",
        "level": level,
        "message": f"{model} 亮度已设为 {level}",
    }, ensure_ascii=False))]


async def _handle_get_device_power_info(args: dict) -> list[TextContent]:
    """Read power, energy, voltage, current, temperature from a smart plug."""
    did = args["did"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到"}, ensure_ascii=False))]

    # Find power-monitoring properties across all services
    power_props = _find_properties(spec, "power", "electric-power", "power-consumption")
    energy_props = _find_properties(spec, "energy", "electric-energy", "electric-energy-consumption")
    voltage_props = _find_properties(spec, "voltage")
    current_props = _find_properties(spec, "current", "electric-current")
    temp_props = _find_properties(spec, "temperature")

    # Batch-read all found properties
    reads: list[tuple[int, int, str, dict]] = []
    for siid, piid, prop in power_props:
        reads.append((siid, piid, "power", prop))
    for siid, piid, prop in energy_props:
        reads.append((siid, piid, "energy", prop))
    for siid, piid, prop in voltage_props:
        reads.append((siid, piid, "voltage", prop))
    for siid, piid, prop in current_props:
        reads.append((siid, piid, "current", prop))
    for siid, piid, prop in temp_props:
        reads.append((siid, piid, "temperature", prop))

    if not reads:
        # No power-monitoring properties — try reading all readable props
        return [TextContent(type="text", text=json.dumps({
            "success": False,
            "error": f"设备 {model} 未找到电力监测属性（非智能插座）",
        }, ensure_ascii=False))]

    prop_ids = [[siid, piid] for siid, piid, _, _ in reads]
    raw = await speaker.miot_get_props(did, prop_ids)
    values = raw.get("values", [])

    result: dict[str, object] = {"success": True, "did": did, "model": model}
    for i, (_, _, label, prop) in enumerate(reads):
        val = values[i] if i < len(values) else None
        if isinstance(val, dict):
            val = val.get("value", val)
        result[label] = val

    # Build formatted text for AI
    lines = [f"设备: {model}"]
    for label in ("power", "energy", "voltage", "current", "temperature"):
        if label in result and result[label] is not None:
            # Use the first matching prop for formatting
            fmt_prop = next((p for si, pi, l, p in reads if l == label), None) or {}
            formatted = _format_prop_value(fmt_prop, result[label])
            label_cn = {"power": "当前功率", "energy": "累计用电", "voltage": "电压", "current": "电流", "temperature": "温度"}.get(label, label)
            lines.append(f"  {label_cn}: {formatted}")

    result["text"] = "\n".join(lines)
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def _handle_get_device_summary(args: dict) -> list[TextContent]:
    """Get a human-readable summary of ALL readable properties for a device."""
    did = args["did"]
    model, spec = await _resolve_device(did)
    if not model:
        return [TextContent(type="text", text=json.dumps(
            {"success": False, "error": f"设备 {did} 未找到"}, ensure_ascii=False))]

    # Collect all readable properties across all services
    all_reads: list[tuple[int, int, dict, str]] = []
    for svc in spec.get("spec", {}).get("services", []):
        svc_desc = svc.get("description", "")
        for prop in svc.get("properties", []):
            access = prop.get("access", [])
            if "read" not in access:
                continue
            siid = prop.get("siid") or prop.get("iid")
            piid = prop.get("piid") or prop.get("iid")
            if siid is not None and piid is not None:
                all_reads.append((siid, piid, prop, svc_desc))

    if not all_reads:
        return [TextContent(type="text", text=json.dumps({
            "success": False, "error": f"设备 {model} 没有可读属性"}, ensure_ascii=False))]

    prop_ids = [[siid, piid] for siid, piid, _, _ in all_reads]
    raw = await speaker.miot_get_props(did, prop_ids)
    values = raw.get("values", [])

    lines = [f"📟 {model} 状态报告\n"]
    for i, (_, _, prop, svc_desc) in enumerate(all_reads):
        val = values[i] if i < len(values) else None
        if isinstance(val, dict):
            val = val.get("value", val)
        label = prop.get("description", "")
        formatted = _format_prop_value(prop, val)
        lines.append(f"  {label}: {formatted}")

    result = {
        "success": True,
        "did": did,
        "model": model,
        "text": "\n".join(lines),
        "values": {p.get("description", f"{siid}-{piid}"): v
                   for (siid, piid, p, _), v in zip(all_reads, values)},
    }
    return [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]


async def main():
    transport = os.environ.get("MCP_TRANSPORT", "sse")

    from .web_api import create_api_routes
    api_routes = create_api_routes(speaker, audio_server)
    audio_server.add_routes(api_routes)

    await audio_server.start()

    if transport == "stdio":
        logger.info("MCP server starting (stdio transport)")
        async with stdio_server() as (read_stream, write_stream):
            await app.run(read_stream, write_stream, app.create_initialization_options())
    else:
        mcp_port = int(os.environ.get("MCP_PORT", "8080"))
        logger.info(f"MCP server starting (SSE transport on port {mcp_port})")
        sse = SseServerTransport("/messages/")

        async def handle_sse(request):
            async with sse.connect_sse(request.scope, request.receive, request._send) as streams:
                await app.run(streams[0], streams[1], app.create_initialization_options())

        streamable_http = StreamableHTTPSessionManager(app=app, json_response=True)

        async def handle_mcp(scope, receive, send):
            await streamable_http.handle_request(scope, receive, send)

        @contextlib.asynccontextmanager
        async def lifespan(starlette_app):
            async with streamable_http.run():
                yield

        starlette_app = Starlette(
            routes=[
                Route("/sse", endpoint=handle_sse),
                Mount("/messages/", app=sse.handle_post_message),
                Mount("/mcp", app=handle_mcp),
            ],
            lifespan=lifespan,
        )

        config = uvicorn.Config(starlette_app, host="0.0.0.0", port=mcp_port)
        server = uvicorn.Server(config)
        await server.serve()


if __name__ == "__main__":
    asyncio.run(main())
