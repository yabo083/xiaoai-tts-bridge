# xiaoai-tts-bridge

一个运行在局域网的 **MCP 服务器**，让 AI 助手（如 Claude Desktop、Koishi Chatluna 等 MCP 客户端）能够控制小米智能音箱和米家设备。

## 功能特性

### 🔊 音箱控制
- 在小米智能音箱（LX04 等型号）上播放本地音频文件或 HTTP 音频 URL
- 支持播放列表（多个 URL 顺序播放）
- 查询播放状态、控制播放（暂停/恢复/停止）
- 设置音量
- 两种播放模式：
  - `once`：完整播放一遍后停止（默认）
  - `music`：循环播放直到手动停止

### 🏠 米家设备控制
- 列出账号下的所有米家/MIoT 设备（灯、插座、空调、传感器等）
- 通用设备控制接口（基于 `siid/piid` 的 MIoT 协议）
- 支持获取/设置设备属性、执行设备动作

### 🌐 Web 管理界面
- 直观的 React + Tailwind CSS 前端
- 初次使用向导（账号登录、设备选择、网络配置）
- 实时播放状态监控
- 设备列表查看
- 支持小米账号密码登录（含 2FA 短信验证）或 passToken 登录

## 快速开始

### 方式一：Docker Compose（推荐）

1. 克隆仓库并配置环境变量：

```bash
git clone <repo-url>
cd xiaoai-tts-bridge
cp .env.example .env
# 编辑 .env 文件，填入你的配置
```

2. 启动服务：

```bash
docker-compose up -d
```

3. 访问 `http://localhost:8766`，按照向导完成初始化。

### 方式二：本地运行

1. 安装依赖（需要 Python 3.11+）：

```bash
pip install -e .
# 或者
pip install -r requirements.txt
```

2. 构建前端（首次运行或前端有更新时）：

```bash
cd web
npm install
npm run build
cd ..
```

3. 启动服务：

```bash
python -m xiaoai_bridge
# 或者
xiaoai-tts-bridge
```

4. 访问 `http://localhost:8766`。

### 方式三：开发模式（前端热重载）

```bash
cd web
npm install
npm run dev
```

Vite 会自动启动后端服务，访问终端显示的端口（通常是 `:5173`）。

## 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `AUDIO_DIR` | 音频文件目录 | `/audio`（容器）或 `~/.xiaoai-tts-bridge/audio`（本地） |
| `MI_TOKEN_DIR` | 小米账号 token 缓存目录 | `/data`（容器）或 `~/.xiaoai-tts-bridge`（本地） |
| `HTTP_HOST` | 局域网 IP 地址（音箱访问音频文件用） | 自动探测 |
| `HTTP_PORT` | HTTP 服务端口 | `8766` |
| `MCP_TRANSPORT` | MCP 传输协议（`sse`/`stdio`/`streamable-http`） | `sse` |
| `MI_USE_PROXY` | 是否使用系统代理访问小米云（通常不需要） | `false` |

更多配置项见 `.env.example`。

## MCP 客户端配置

### Claude Desktop

在 `claude_desktop_config.json` 中添加：

```json
{
  "mcpServers": {
    "xiaoai-tts-bridge": {
      "command": "python",
      "args": ["-m", "xiaoai_bridge"],
      "env": {
        "MCP_TRANSPORT": "stdio",
        "AUDIO_DIR": "/path/to/your/audio",
        "MI_TOKEN_DIR": "/path/to/token/cache"
      }
    }
  }
}
```

### Koishi Chatluna

使用 SSE 传输模式，配置 MCP 服务器地址为 `http://localhost:8766/sse`。

## MCP 工具列表

| 工具名 | 说明 |
|--------|------|
| `play_audio` | 播放本地音频文件 |
| `play_url` | 播放 HTTP 音频 URL（支持播放列表） |
| `control_playback` | 控制播放（pause/resume/stop） |
| `set_volume` | 设置音量（1-100） |
| `get_status` | 获取播放状态 |
| `list_home_devices` | 列出米家设备 |
| `miot_get_props` | 获取设备属性 |
| `miot_set_props` | 设置设备属性 |
| `miot_action` | 执行设备动作 |

## 登录方式

### 账号密码登录（推荐）
- 支持完整的米家设备控制
- 首次登录需要完成小米安全验证（2FA 短信验证码）
- 验证全程在后端完成，无需跳转小米验证页
- deviceId 持久化，验证只需过一次

### passToken 登录
- 仅支持音箱控制
- 米家设备接口可能因未通过新设备验证而失败
- 适合只需要音箱播放功能的场景

## 技术架构

- **后端**：Python + aiohttp + MCP SDK
- **前端**：React + TypeScript + Vite + Tailwind CSS
- **音箱控制**：基于 `miservice-fork`（小米云端接口）
- **音频处理**：ffmpeg（音乐模式下自动归一化为 44.1kHz/128k mp3）

详细架构文档见 [PROJECT_ARCHITECTURE.md](./PROJECT_ARCHITECTURE.md)。

## 常见问题

### 音箱播放不了本地文件？
- 确保 `HTTP_HOST` 配置正确（音箱需要通过局域网 IP 访问音频文件）
- 检查防火墙是否允许 `HTTP_PORT` 端口访问
- 确认音频文件在 `AUDIO_DIR` 目录下

### 米家设备列表为空？
- 使用 **账号密码登录** 而非 passToken
- 确保已完成小米安全验证（2FA）
- 检查账号是否有绑定米家设备

### 播放一直显示"未知"状态？
- 小米云接口偶尔返回空响应，默认已配置直连（不走代理）
- 如果你的网络环境必须通过代理才能访问小米云，在 WebUI 中开启"使用代理"选项

### Docker 容器内无法探测局域网 IP？
- 在 `.env` 中手动指定 `HTTP_HOST=192.168.x.x`
- 或在 WebUI 向导中填写

## 开发

### 运行测试

```bash
PYTHONPATH=src python -m pytest tests/ -v
```

### 代码结构

```
src/xiaoai_bridge/
├── server.py           # MCP 服务器入口
├── speaker.py          # 音箱与米家设备控制
├── auth.py             # 小米账号鉴权（含 2FA 流程）
├── web_api.py          # REST API 路由
├── audio_server.py     # 音频文件 HTTP 服务
├── audio_normalizer.py # ffmpeg 音频归一化
├── playback.py         # 播放 URL 准备逻辑
└── setup.py            # 命令行辅助工具

web/                    # React 前端源码
tests/                  # 单元测试
```

## 许可证

MIT

## 致谢

- [MiService](https://github.com/Yonsm/MiService) - 小米云端接口库
- [MCP](https://github.com/modelcontextprotocol/python-sdk) - Model Context Protocol SDK
