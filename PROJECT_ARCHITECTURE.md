# PROJECT_ARCHITECTURE.md

> 本文档是 `xiaoai-tts-bridge` 的宏观架构视角，面向维护者与部署者。
> 只记录拓扑结构、模块职责与关键设计决策，不记录琐碎的单行变更。

## 1. 项目定位

一个运行在局域网主机上的 **MCP 服务器**，让上游（hermes / koishi chatluna 等 MCP 客户端）能够：

- 在小米智能音箱（当前为 LX04）上播放本地音频文件或 HTTP 音频 URL；
- 查询播放状态、控制播放（暂停/恢复/停止）、设置音量；
- 列出并控制账号下的米家 / MIoT 设备（灯、插座等）。

控制全部走 **小米云端接口**（非本地直连），因此需要小米账号鉴权。

## 2. 底层依赖

核心是 **`miservice-fork`**（Yonsm [MiService](https://github.com/Yonsm/MiService) 社区分支，PyPI `miservice_fork`）。它暴露两套 service：

| Service | 用途 | 当前使用情况 |
|---|---|---|
| `MiNAService` | 智能音箱专用：`play_by_url` / `text_to_speech` / `player_*`（暂停/停止/播放/状态/音量） | ✅ 当前所有音箱控制都基于它 |
| `MiIOService` | **通用 MIoT/MiIO 设备控制**：`miot_get_props` / `miot_set_props` / `miot_action` / `miot_spec`，按 `siid/piid` 控制任意小米 IoT 设备 | ✅ 已接入设备列表与通用 MCP 控制工具 |

> **扩展性结论**：接入更多设备类型（灯、插座、空调、传感器、窗帘…）无需更换底层库，只需在 `MiIOService` 之上新增通用设备抽象层。`miot_spec()` 可从 miot-spec.org 自动拉取任意型号的属性规格。

鉴权方式：账号密码登录，或 `userId + passToken`（免密码）。token 缓存在 `MI_TOKEN_DIR`（默认 `/data/.mi.token`）。

## 3. 模块拓扑

```
MCP 客户端 ──(stdio / SSE / streamable-http)──┐
                                              ▼
                                  server.py  (MCP 工具注册 + 分发)
                                              │
        WebUI (浏览器) ──HTTP──▶ web_api.py  (aiohttp REST: /api/*)
                                              │
                            ┌─────────────────┼──────────────────┐
                            ▼                 ▼                  ▼
                      speaker.py        audio_server.py   audio_normalizer.py
                  (音箱控制 + 鉴权)     (静态文件/音频HTTP)  (ffmpeg 重采样缓存)
                            │
                            ▼
                     miservice (MiNAService) ──HTTPS──▶ 小米云 ──▶ 音箱
```

| 文件 | 职责 |
|---|---|
| `server.py` | MCP 服务器入口；注册工具、按 transport（sse / stdio / streamable-http）启动；与 `web_api` 共享同一个 aiohttp 站点。 |
| `auth.py` | `XiaomiAuthenticator`（无状态登录：serviceLogin → serviceLoginAuth2 → serviceToken）+ `LoginFlow`（**有状态分步登录，后端代发短信验证码 2FA**）。小米新设备登录返回 securityStatus + 空 location，且验证页固定回调 `api2.mina.mi.com/sts`（localhost 跨域拿不到 token），故验证全程在后端单会话完成：identity/list → sendPhoneTicket → verifyPhone → 重登拿全部 SID token。deviceId 持久化于 `.mi-device-id`，验证只需过一次。 |
| `speaker.py` | `XiaoaiSpeaker`：封装 MiNAService（音箱）+ MiIOService（米家通用设备），负责懒加载鉴权、播放/歌单/控制/音量/状态、列设备。**唯一持有云端会话的地方。** |
| `web_api.py` | aiohttp REST 路由（`/api/login`、`/api/login/send-code`、`/api/login/verify`、`/api/logout`、`/api/config`、`/api/play`、`/api/play-url`、`/api/control`、`/api/volume`、`/api/status`、`/api/devices`、`/api/home-devices`）。 |
| `audio_server.py` | `AudioFileServer`：HTTP 暴露音频目录、路径解析（宿主路径↔容器挂载）、URL↔本地路径互转、托管 WebUI 静态资源、`/api/*` JSON 错误兜底中间件。 |
| `audio_normalizer.py` | 音乐播放前用 ffmpeg 统一为 44.1kHz/128k mp3，带 LRU 式缓存清理（按时间 + 总大小）。 |
| `playback.py` | `prepare_playback_url(s)`：music 模式下对自有文件做归一化；once / 外部 URL 原样返回。 |
| `setup.py` | 命令行辅助：列设备拿 DID（复用 speaker 逻辑，支持 passToken）。 |
| `web/` | React + Vite + Tailwind 前端源码，构建产物输出到 `src/xiaoai_bridge/static/`。`vite.config.ts` 内置插件在 `npm run dev` 时自动拉起 Python 后端。 |

## 4. 播放模式语义

`play_mode ∈ {once, music}`（已移除 `auto`）。所有播放统一走 `player_play_music` ubus 请求，`audio_items` 支持**多个 URL（歌单）**：

- `once`（默认）：完整播放整个列表一遍后停止，不循环、不提前掐断（`loopType=1`）。
- `music`：循环播放整个列表，直到手动 stop（`loopType=0`）。
- `loop` 参数可显式覆盖：缺省时 once→不循环、music→循环；传 `loop=true/false` 强制。
- 单 URL 的 `play_url` 是 `play_list([url])` 的薄封装。
- 局域网内自有文件在 `music` 下播放前经 ffmpeg 归一化（`playback.prepare_playback_url(s)`）；`once` 与外部 URL 原样播放。

> 设计取舍：直接构造 `player_play_music` 的 playlist payload，而非用库的单首 `play_by_url` 封装，以支持多 URL 与整列表循环（LX04 类设备走 music-play API）。

## 5. 稳定性设计（关键不变量）

`speaker.py` 持有云端会话，必须保证：

0. **错误分类（精确化）**：`_classify_error()` 把云端异常分为 `auth_expired / network / timeout / upstream / unknown`，`_request()` 据此抛 `BridgeError`（带 `code`），**保留真实错误信息**。只有 miservice 明确返回 "Login failed" 等才算 `auth_expired`；曾经把 "sign/token/ssecurity" 等词一律判为过期是误报根源，已移除。MCP 返回 `error_code`、REST 按 code 映射 HTTP 状态（auth_expired→401、miio_auth→403、timeout→504、network/upstream→502）、WebUI 仅对 `auth_expired` 弹全局"重新登录"。
1. **音箱与米家凭证隔离**：MiNAService（sid `micoapi`）与 MiIOService（sid `xiaomiio`）是**两套独立 service token**。MiIO 用**独立的 `MiAccount` + 独立 token 文件 `.mi-io.token`**，因为 miservice 在登录失败时会清空整个 token 文件——隔离后，米家接口登录失败**不会连累音箱的可用 token**。MiIO 登录失败抛 `MiioAuthError`（code `miio_auth`，提示"passToken 可能不支持设备控制，建议账号密码登录"），而非误报账号整体失效。
1. **单例会话**：`_ensure_service` 用 `asyncio.Lock` + 双检锁，并发请求只建立一个 `aiohttp.ClientSession` / 只登录一次。
2. **会话不泄漏**：重新配置走 `XiaoaiSpeaker.reset()`，显式 `await session.close()` 后再置空，避免 unclosed session / FD 泄漏。
3. **无定时掐断**：`once` 模式完整播放一遍后停止，不再用 8 秒定时器提前 stop。
4. **超时 + 有界重试**：所有云端调用经 `_request()` 包裹，带 `MINA_REQUEST_TIMEOUT`（默认 10s）超时，仅对超时做一次重试；`ClientSession` 也设了总超时。
5. **状态归一化**：`player_get_play_status` 真实数据埋在 `data.info`（JSON 字符串）里；`_parse_play_status` 统一解析出 `state / is_playing / volume / loop_type / song`，对无法解析的载荷返回 `state="unknown"`。
6. **代理策略**：小米云是国内服务，默认**直连**（`ClientSession(trust_env=False)`），避免系统 VPN/clash 代理把请求绕出国导致慢/超时/偶发空响应。可通过 WebUI 开关或 `MI_USE_PROXY=true`（写入 `config.json` 的 `mi_use_proxy`）显式启用代理，供必须靠代理才能出网的主机使用。`_use_proxy()` 的优先级：config.json > 环境变量 > 默认 false。
7. **API 永远返回 JSON**：`_api_json_error_middleware` 兜底，`/api/*` 下任何未捕获异常都返回结构化 JSON（而非空 body / HTML 500），前端 `apiGet/apiPost` 先读 text 再解析、带 AbortController 超时，彻底消除 “Unexpected end of JSON input”。

## 6. 部署形态

- **本地开发一键启动**：`cd web && npm run dev`。`vite.config.ts` 内置 `backendPlugin` 会自动以 `python -m xiaoai_bridge` 拉起后端（`MCP_TRANSPORT=sse`、`PYTHONPATH=src`），并随 dev server 退出而关闭。访问 Vite 打印的 `:5173`，`/api` 反代到 `:8766`。设 `NO_BACKEND=1` 可只跑前端、自己另起后端。
- **日常使用 / 生产**：构建一次前端（`npm run build` → 产物进 `static/`），再 `python -m xiaoai_bridge`，打开 `:8766`。UI 与 API 同端口，**无前端代理、不会出现 502/ECONNREFUSED**。
- **Docker（compose）**：`docker-compose.yml` + `Dockerfile`（已装 ffmpeg）。卷 `/audio`（音频目录）、`/data`（token + config）。容器内无法可靠探测宿主 LAN IP，故 `HTTP_HOST` 由 WebUI 向导填写（或 `.env` 指定）。
- **本地直跑（打包后）**：`pip install -e .` 后 `xiaoai-tts-bridge`（console script）或 `python -m xiaoai_bridge`。`__main__._apply_local_defaults()` 会 `load_dotenv()` 并在缺少容器路径 `/data`、`/audio` 时回退到用户可写的 `~/.xiaoai-tts-bridge/`，LAN IP 自动探测。
- **运行依赖**：后端需 `mcp`、`miservice-fork`、`aiohttp`、`uvicorn`、`starlette`、`python-dotenv`。装 PyPI 包走国外，**应配合代理**（与小米云相反）。
- **LAN IP 解析**：`AudioFileServer.lan_ip` 优先取环境变量 `HTTP_HOST`，否则用 `detect_lan_ip()`（基于路由表的 UDP socket 探测，不发包）。WebUI 写入的 `http_host` 通过环境变量在运行时生效。
- 配置优先级：WebUI 写入的 `config.json` > 环境变量 > 自动探测 / 默认值。`config.json` 同时承担"记住"：非敏感字段（账号/userId/auth_method/did/host）会回填到向导。
- 分发要点：代码中不再硬编码任何具体 LAN IP（`192.168.0.107` 已全部清除），`deploy.sh` 接受 `user@host` 参数而非写死目标主机。

## 7. 路线图（迭代方向）

- **Phase 1（已完成）**：音箱播放/控制稳定性根因修复（见 §5）+ 前端状态读取适配。
- **Phase 2（已完成）**：WebUI 重构、全面去硬编码 IP、本地直跑支持、修复 `setup.py`、小米云默认直连 + WebUI 代理开关、API JSON 兜底 + 前端防弹客户端。
- **Phase 3（已完成）**：
  - 移除 `auto` 模式，默认 once-full（完整播一遍）、music 循环、`loop` 显式覆盖、**多 URL 歌单**；错误分类精确化（auth_expired / miio_auth / network / timeout / upstream）；音箱与米家凭证隔离（独立 token 文件）；`npm run dev` 整合后端；向导"记住"非敏感字段；移除测试语音。
  - **账号安全验证（2FA）流程**：`LoginFlow` 全程后端单会话代发短信验证码。WebUI 密码登录 → 后端 `begin()` 检测 need_verify → 「发送验证码」调 `/api/login/send-code`（小米 `sendPhoneTicket`）→ 用户在**我们自己的输入框**填码 → `/api/login/verify`（`verifyPhone` + 完成可信设备 + 重登）→ 写入 micoapi + xiaomiio 两套 service token，密码不落盘。**不再跳小米验证页**（其固定回调 `api2.mina.mi.com/sts` 会让 localhost 跨域拿不到 token）。deviceId 持久化，验证一次后续免验。
  - 已接入：`MiIOService` + `/api/home-devices` + WebUI「米家设备」卡片，可列出账号下**所有米家设备（含灯）**；MCP 暴露 `list_home_devices`、`miot_get_props`、`miot_set_props`、`miot_action` 作为通用米家中继控制入口。
- **Phase 4（已完成）**：
  - **WebUI 多页面架构重构**：从单页应用改造为基于 React Router 的多页面应用，包含：
    - **登录页**（`/login`）：集成原有的 SetupWizard，支持账号密码登录 + 2FA 验证
    - **总览页**（`/`）：Dashboard 展示所有设备，支持网格/列表视图切换，音箱状态实时监控
    - **设备详情页**（`/device/:did`）：根据设备类型提供专门控制界面（音箱：播放控制 + 音量；其他设备：预留 MIoT 控制接口）
    - **MCP 工具页**（`/mcp-tools`）：展示所有 MCP 暴露的工具定义、参数说明、JSON Schema、调用示例、接入方式
  - **设备卡片化布局**：网格视图（3 列响应式）和列表视图，设备按类型分组（音箱设备 / 其他设备），显示在线状态、设备图标、型号信息
  - **统一导航栏**：顶部 Header（Logo + 标题 + 退出按钮）+ Tab 导航（总览 / MCP 工具），保持原有 Tailwind CSS + Lucide Icons 设计风格
  - **后端 API 扩展**：新增 `/api/mcp-tools` 端点，暴露 MCP 工具定义供前端展示和文档化
  - **认证流程优化**：基于路由的认证保护，未登录自动跳转到登录页，登录成功后跳转到总览页
- **Phase 5（已完成）**：
  - **MIoT 设备控制 UI 重构**：`DeviceControl.tsx` 按照 miot-spec type URN 对属性分类——`on/switch/toggle→电源`、`brightness/dvalue→亮度滑块`、`color-temperature→色温滑块`、`mode→模式选择`。已知属性以大控件渲染（大型拨动开关、即时滑块），其余属性折叠在「其他设置」详情面板下。后端 `/api/device/{did}/spec` 返回时自动将 miot-spec 的 `iid` 映射为 `siid`/`piid`/`aiid`，消除前端 `undefined-undefined` key 警告。中文标签覆盖常见 miot-spec 原始描述（`toggle`、`notify-switch`、`night-light-en` 等）。
  - **设备卡片化布局**：总览页网格/列表双视图，按在线/离线分组，集成音箱实时状态指示。
  - **高等级语义 MCP 工具（7个）**：`toggle_device`、`turn_on`、`turn_off`、`set_brightness`、`get_power_usage`、`get_device_status`。这些工具通过 miot-spec 自动发现设备属性 ID，无需外部 AI 理解底层 `siid`/`piid`。其中 `get_power_usage` 专门针对智能插座，读取功率/能耗/电压/电流/温度。`get_device_status` 读取所有可读属性并返回结构化文字，便于 AI 直接汇报设备状态。

> **重要现实约束**：用 passToken 登录通常**只能拿到音箱接口（micoapi）**，米家设备接口（xiaomiio）会因从未通过新设备验证而 `Login failed`。要控制灯，需走**账号密码登录并完成一次小米安全验证**。
