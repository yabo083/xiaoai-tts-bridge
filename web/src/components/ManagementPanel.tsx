import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { apiGet, apiPost, ApiError, type Config, type ApiResult, type PlayStatus, type HomeDevice } from '@/lib/api'
import {
  Volume2, Wifi, WifiOff, Play, Pause, Square, SkipForward,
  RefreshCw, Settings, FileAudio, Link as LinkIcon, Repeat, Lightbulb, AlertTriangle,
} from 'lucide-react'

interface PanelProps {
  onReconfigure: () => void
}

type PlayMode = 'once' | 'music'

const STATE_LABEL: Record<string, string> = {
  idle: '空闲', playing: '播放中', paused: '已暂停', buffering: '缓冲中', unknown: '未知',
}

export function ManagementPanel({ onReconfigure }: PanelProps) {
  const [config, setConfig] = useState<Config | null>(null)
  const [status, setStatus] = useState<PlayStatus | null>(null)
  const [statusText, setStatusText] = useState('未知')
  const [online, setOnline] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [authExpired, setAuthExpired] = useState(false)

  const [playPath, setPlayPath] = useState('')
  const [playUrls, setPlayUrls] = useState('')
  const [playMode, setPlayMode] = useState<PlayMode>('once')
  const [loop, setLoop] = useState(false)
  const [volume, setVolume] = useState(50)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const [homeDevices, setHomeDevices] = useState<HomeDevice[] | null>(null)
  const [homeLoading, setHomeLoading] = useState(false)
  const [homeError, setHomeError] = useState('')

  useEffect(() => {
    loadConfig()
    refreshStatus()
    loadHomeDevices()
  }, [])

  function showToast(msg: string, ok = true) {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 4000)
  }

  function handleError(e: any) {
    if (e instanceof ApiError && e.isAuthExpired) {
      setAuthExpired(true)
      showToast('小米账号登录已失效，请重新登录', false)
    } else {
      showToast(`错误: ${e.message}`, false)
    }
  }

  async function call(path: string, body: unknown, okMsg: string) {
    setBusy(true)
    try {
      const res = await apiPost<ApiResult>(path, body)
      if (res.success) {
        setAuthExpired(false)
        showToast(okMsg)
        refreshStatus()
      } else {
        showToast(`失败: ${res.error || '未知错误'}`, false)
      }
      return res.success
    } catch (e: any) {
      handleError(e)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function loadConfig() {
    try {
      setConfig(await apiGet<Config>('/api/config'))
    } catch {}
  }

  async function refreshStatus() {
    setStatusText('查询中...')
    try {
      const res = await apiGet<ApiResult>('/api/status')
      setAuthExpired(false)
      if (res.success) {
        setOnline(true)
        const s = res.status as PlayStatus | undefined
        if (s && typeof s === 'object') {
          setStatus(s)
          setStatusText(`${STATE_LABEL[s.state] ?? s.state} · 音量 ${s.volume ?? '未知'}`)
          if (typeof s.volume === 'number') setVolume(s.volume)
        } else {
          setStatus(null)
          setStatusText('在线')
        }
      } else {
        setOnline(false)
        setStatus(null)
        setStatusText(`离线: ${res.error || ''}`)
      }
    } catch (e: any) {
      setOnline(false)
      if (e instanceof ApiError && e.isAuthExpired) {
        setAuthExpired(true)
        setStatusText('登录已失效')
      } else {
        setStatusText(`连接失败: ${e.message}`)
      }
    }
  }

  async function loadHomeDevices() {
    setHomeLoading(true)
    setHomeError('')
    try {
      const res = await apiGet<{ success: boolean; devices: HomeDevice[]; error?: string }>('/api/home-devices')
      if (res.success) {
        setHomeDevices(res.devices)
        setAuthExpired(false)
      } else {
        setHomeError(res.error || '未知错误')
      }
    } catch (e: any) {
      if (e instanceof ApiError && e.isAuthExpired) {
        setAuthExpired(true)
        setHomeError('登录已失效，请重新登录')
      } else {
        setHomeError(e.message)
      }
    } finally {
      setHomeLoading(false)
    }
  }

  const parsedUrls = () => playUrls.split(/[\n,]+/).map(u => u.trim()).filter(Boolean)

  const handlePlayFile = () =>
    playPath.trim() && call('/api/play', { audio_path: playPath, play_mode: playMode, loop }, '开始播放文件')

  const handlePlayUrls = () => {
    const urls = parsedUrls()
    if (!urls.length) return
    return call('/api/play-url', { urls, play_mode: playMode, loop }, `开始播放 ${urls.length} 个音频`)
  }

  const handleControl = (action: 'pause' | 'resume' | 'stop', label: string) =>
    call('/api/control', { action }, label)
  const handleVolume = () => call('/api/volume', { volume }, `音量已设为 ${volume}`)

  async function handleLogout() {
    setBusy(true)
    try {
      const res = await apiPost<ApiResult>('/api/logout', {})
      if (res.success) {
        showToast('已退出登录')
        onReconfigure()
      } else {
        showToast(`失败: ${res.error || '未知错误'}`, false)
      }
    } catch (e: any) {
      handleError(e)
    } finally {
      setBusy(false)
    }
  }

  async function toggleProxy(next: boolean) {
    setBusy(true)
    try {
      const res = await apiPost<ApiResult>('/api/config', { mi_use_proxy: next })
      if (res.success) {
        setConfig(c => (c ? { ...c, mi_use_proxy: next } : c))
        showToast(next ? '已开启代理（重连小米云）' : '已关闭代理（直连小米云）')
        refreshStatus()
      } else {
        showToast(`失败: ${res.error || '未知错误'}`, false)
      }
    } catch (e: any) {
      handleError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {toast && (
        <div className={`fixed top-4 right-4 px-4 py-2 rounded-md text-sm shadow-lg z-50 ${
          toast.ok ? 'bg-primary text-primary-foreground' : 'bg-destructive text-destructive-foreground'
        }`}>
          {toast.msg}
        </div>
      )}

      {authExpired && (
        <div className="flex items-center gap-3 bg-destructive/10 border border-destructive/30 text-destructive p-3 rounded-md">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <div className="flex-1 text-sm">
            <p className="font-medium">小米账号登录已失效</p>
            <p className="text-xs opacity-80">passToken 通常会过期，请重新获取并登录。</p>
          </div>
          <Button size="sm" variant="destructive" onClick={onReconfigure}>重新登录</Button>
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            {online === true && <Wifi className="w-4 h-4 text-green-500" />}
            {online === false && <WifiOff className="w-4 h-4 text-destructive" />}
            {online === null && <Wifi className="w-4 h-4 text-muted-foreground" />}
            音箱状态
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">{statusText}</span>
            <Button variant="outline" size="sm" onClick={refreshStatus} disabled={busy}>
              <RefreshCw className="w-3 h-3 mr-1" /> 刷新
            </Button>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1" disabled={busy}
              onClick={() => handleControl('resume', '已恢复播放')}>
              <Play className="w-3 h-3 mr-1" /> 恢复
            </Button>
            <Button variant="outline" size="sm" className="flex-1" disabled={busy}
              onClick={() => handleControl('pause', '已暂停')}>
              <Pause className="w-3 h-3 mr-1" /> 暂停
            </Button>
            <Button variant="outline" size="sm" className="flex-1" disabled={busy}
              onClick={() => handleControl('stop', '已停止')}>
              <Square className="w-3 h-3 mr-1" /> 停止
            </Button>
          </div>
          {status?.song && typeof status.song.title === 'string' && (
            <p className="text-xs text-muted-foreground truncate">正在播放: {String(status.song.title)}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <FileAudio className="w-4 h-4" /> 播放音频
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            {(['once', 'music'] as PlayMode[]).map(m => (
              <button
                key={m}
                onClick={() => setPlayMode(m)}
                className={`flex-1 text-xs py-1.5 rounded-md border transition-colors ${
                  playMode === m ? 'border-primary bg-primary/5 text-primary' : 'border-border text-muted-foreground hover:border-primary/50'
                }`}
              >
                {m === 'once' ? '播放一次' : '音乐(循环)'}
              </button>
            ))}
            <button
              onClick={() => setLoop(v => !v)}
              title="循环"
              className={`px-3 py-1.5 rounded-md border transition-colors ${
                loop ? 'border-primary bg-primary/5 text-primary' : 'border-border text-muted-foreground hover:border-primary/50'
              }`}
            >
              <Repeat className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {playMode === 'once' ? '完整播放一遍后停止' : '循环播放，直到手动停止'}
            {loop && playMode === 'once' ? '（已强制循环）' : ''}
          </p>

          <div className="space-y-2">
            <label className="text-xs text-muted-foreground">本地文件路径（宿主机）</label>
            <div className="flex gap-2">
              <Input value={playPath} onChange={e => setPlayPath(e.target.value)} placeholder="/tmp/tts-audio/song.mp3" />
              <Button onClick={handlePlayFile} disabled={busy} size="icon"><Play className="w-4 h-4" /></Button>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs text-muted-foreground flex items-center gap-1">
              <LinkIcon className="w-3 h-3" /> 音频 URL（多个用换行或逗号分隔 = 歌单）
            </label>
            <textarea
              value={playUrls}
              onChange={e => setPlayUrls(e.target.value)}
              rows={2}
              placeholder={"http://host/a.mp3\nhttp://host/b.mp3"}
              className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y"
            />
            <Button onClick={handlePlayUrls} disabled={busy} className="w-full">
              <SkipForward className="w-4 h-4 mr-1" /> 播放 {parsedUrls().length > 1 ? `歌单 (${parsedUrls().length})` : 'URL'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <Volume2 className="w-4 h-4" /> 音量控制
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <input
              type="range" min={1} max={100} value={volume}
              onChange={e => setVolume(Number(e.target.value))}
              className="flex-1 h-2 rounded-lg appearance-none bg-secondary cursor-pointer"
            />
            <span className="text-sm font-mono w-8 text-right">{volume}</span>
          </div>
          <Button variant="outline" onClick={handleVolume} className="w-full" disabled={busy}>设置音量</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <Lightbulb className="w-4 h-4" /> 米家设备
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              {homeDevices === null ? '账号下的灯/插座等所有米家设备' : `共 ${homeDevices.length} 个设备`}
            </span>
            <Button variant="outline" size="sm" onClick={loadHomeDevices} disabled={homeLoading}>
              <RefreshCw className={`w-3 h-3 mr-1 ${homeLoading ? 'animate-spin' : ''}`} /> 加载
            </Button>
          </div>
          {homeError && (
            <div className="text-xs text-destructive bg-destructive/10 p-2 rounded-md break-all">
              加载失败：{homeError}
            </div>
          )}
          {homeDevices && homeDevices.length > 0 && (
            <div className="space-y-1.5 max-h-64 overflow-auto">
              {homeDevices.map(d => (
                <div key={d.did} className="flex items-center justify-between p-2 rounded-md border text-sm">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{d.name || '(未命名)'}</div>
                    <div className="text-xs text-muted-foreground truncate">{d.model}</div>
                  </div>
                  <span className={`text-xs shrink-0 ml-2 ${d.online ? 'text-green-500' : 'text-muted-foreground'}`}>
                    {d.online === false ? '离线' : d.online ? '在线' : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          {homeDevices && homeDevices.length === 0 && (
            <p className="text-xs text-muted-foreground">未发现设备。</p>
          )}
          <p className="text-xs text-muted-foreground">控制能力（开关灯等）将在后续版本接入，当前先用于确认设备可见。</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <Settings className="w-4 h-4" /> 配置信息
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {config && (
            <div className="text-sm text-muted-foreground space-y-1">
              <p>账号: {config.mi_user || config.mi_user_id || '(passToken 登录)'}</p>
              <p>设备 ID: {config.mi_did}</p>
              <p>主机 IP: {config.http_host}</p>
            </div>
          )}
          {config && (
            <label className="flex items-start gap-2 pt-2 cursor-pointer select-none">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={config.mi_use_proxy}
                disabled={busy}
                onChange={e => toggleProxy(e.target.checked)}
              />
              <span className="text-sm">
                走系统代理访问小米云
                <span className="block text-xs text-muted-foreground">
                  小米云在国内，默认直连。仅当本机必须靠代理才能上网时才勾选。
                </span>
              </span>
            </label>
          )}
          <div className="flex gap-2 mt-2">
            <Button variant="outline" size="sm" onClick={onReconfigure}>
              重新配置
            </Button>
            <Button variant="outline" size="sm" onClick={handleLogout} disabled={busy}>
              退出登录
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
