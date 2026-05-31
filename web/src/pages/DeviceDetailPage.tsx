import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { DeviceControl } from '@/components/DeviceControl'
import { apiGet, apiPost, type HomeDevice, type PlayStatus, ApiError } from '@/lib/api'
import {
  ArrowLeft, Volume2, Lightbulb, Plug, RefreshCw, Pause, Square,
  SkipForward, Repeat, Link as LinkIcon, Play
} from 'lucide-react'

type PlayMode = 'once' | 'music'

const STATE_LABEL: Record<string, string> = {
  idle: '空闲', playing: '播放中', paused: '已暂停', buffering: '缓冲中', unknown: '未知',
}

export function DeviceDetailPage() {
  const { did } = useParams<{ did: string }>()
  const navigate = useNavigate()
  const [device, setDevice] = useState<HomeDevice | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  // Speaker-specific state
  const [status, setStatus] = useState<PlayStatus | null>(null)
  const [playUrls, setPlayUrls] = useState('')
  const [playMode, setPlayMode] = useState<PlayMode>('once')
  const [volume, setVolume] = useState(50)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    loadDevice()
  }, [did])

  async function loadDevice() {
    setLoading(true)
    setError('')
    try {
      const res = await apiGet<{ success: boolean; devices: HomeDevice[] }>('/api/home-devices')
      if (res.success) {
        const found = res.devices.find(d => d.did === did)
        if (found) {
          setDevice(found)
          if (isSpeaker(found)) {
            loadSpeakerStatus()
          }
        } else {
          setError('设备未找到')
        }
      } else {
        setError('加载设备失败')
      }
    } catch (e: any) {
      if (e instanceof ApiError && e.isAuthExpired) {
        navigate('/login')
      } else {
        setError(e.message)
      }
    } finally {
      setLoading(false)
    }
  }

  async function loadSpeakerStatus() {
    try {
      const res = await apiGet<{ success: boolean; status?: PlayStatus; error?: string }>('/api/status')
      if (res.success && res.status) {
        setStatus(res.status)
        if (typeof res.status.volume === 'number') {
          setVolume(res.status.volume)
        }
      } else {
        console.warn('Speaker status failed:', res.error)
        // Show a user-friendly message if speaker is not configured
        if (res.error && (res.error.includes('invalid admin') || res.error.includes('无控制权限'))) {
          showToast('请先选择音箱设备', false)
        }
      }
    } catch (e: any) {
      console.error('Failed to load speaker status:', e)
      if (e.message && e.message.includes('invalid admin')) {
        showToast('音箱未配置或无控制权限', false)
      }
    }
  }

  function showToast(msg: string, ok = true) {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 4000)
  }

  async function call(path: string, body: unknown, okMsg: string) {
    setBusy(true)
    try {
      const res = await apiPost<{ success: boolean; error?: string }>(path, body)
      if (res.success) {
        showToast(okMsg)
        if (isSpeaker(device)) {
          loadSpeakerStatus()
        }
      } else {
        showToast(`失败: ${res.error || '未知错误'}`, false)
      }
      return res.success
    } catch (e: any) {
      showToast(`错误: ${e.message}`, false)
      return false
    } finally {
      setBusy(false)
    }
  }

  function isSpeaker(dev: HomeDevice | null) {
    if (!dev) return false
    const m = dev.model.toLowerCase()
    return m.includes('lx') || m.includes('speaker')
  }

  const parsedUrls = () => playUrls.split(/[\n,]+/).map(u => u.trim()).filter(Boolean)

  const handlePlayUrls = () => {
    const urls = parsedUrls()
    if (!urls.length) return
    return call('/api/play-url', { urls, play_mode: playMode }, `开始播放 ${urls.length} 个音频`)
  }

  const handleControl = (action: 'pause' | 'resume' | 'stop', label: string) =>
    call('/api/control', { action }, label)

  const handleVolume = () => call('/api/volume', { volume }, `音量已设为 ${volume}`)

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-3" />
        <p className="text-sm text-muted-foreground">加载设备中...</p>
      </div>
    )
  }

  if (error || !device) {
    return (
      <div>
        <Button variant="ghost" onClick={() => navigate('/')} className="mb-4">
          <ArrowLeft className="w-4 h-4 mr-1" /> 返回
        </Button>
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-destructive">{error || '设备未找到'}</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  const DeviceIcon = getDeviceIcon(device.model)

  return (
    <div className="space-y-4">
      {toast && (
        <div className={`fixed top-4 right-4 px-4 py-2 rounded-md text-sm shadow-lg z-50 ${
          toast.ok ? 'bg-primary text-primary-foreground' : 'bg-destructive text-destructive-foreground'
        }`}>
          {toast.msg}
        </div>
      )}

      <Button variant="ghost" onClick={() => navigate('/')}>
        <ArrowLeft className="w-4 h-4 mr-1" /> 返回
      </Button>

      {/* Device Info */}
      <Card>
        <CardHeader>
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
              <DeviceIcon className="w-8 h-8 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <CardTitle className="text-xl mb-1">{device.name || '(未命名)'}</CardTitle>
              <p className="text-sm text-muted-foreground">{device.model}</p>
              <p className="text-xs text-muted-foreground mt-1">DID: {device.did}</p>
              <span className={`inline-block text-xs px-2 py-1 rounded-full mt-2 ${
                device.online ? 'bg-green-500/10 text-green-500' : 'bg-muted text-muted-foreground'
              }`}>
                {device.online === false ? '离线' : device.online ? '在线' : '未知'}
              </span>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Speaker Controls */}
      {isSpeaker(device) && (
        <>
          {/* Status */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-lg">播放状态</CardTitle>
                <Button variant="outline" size="sm" onClick={loadSpeakerStatus}>
                  <RefreshCw className="w-3 h-3 mr-1" /> 刷新
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {status && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">
                      {STATE_LABEL[status.state] || status.state} · 音量 {status.volume ?? '未知'}
                    </span>
                  </div>
                  {status.song && typeof status.song.title === 'string' && (
                    <p className="text-xs text-muted-foreground truncate">正在播放: {String(status.song.title)}</p>
                  )}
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
                </>
              )}
              {!status && <p className="text-sm text-muted-foreground">无法获取状态</p>}
            </CardContent>
          </Card>

          {/* Play Audio */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <LinkIcon className="w-4 h-4" /> 播放音频
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">播放模式</span>
                <button
                  onClick={() => setPlayMode(m => m === 'once' ? 'music' : 'once')}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-primary bg-primary/5 text-primary text-sm"
                >
                  {playMode === 'once' ? '播放一次' : '循环播放'}
                  <Repeat className={`w-4 h-4 ${playMode === 'music' ? 'text-primary' : 'text-muted-foreground'}`} />
                </button>
              </div>

              <div className="space-y-2">
                <label className="text-xs text-muted-foreground flex items-center gap-1">
                  <LinkIcon className="w-3 h-3" /> 音频 URL（多个用换行或逗号分隔 = 歌单）
                </label>
                <textarea
                  value={playUrls}
                  onChange={e => setPlayUrls(e.target.value)}
                  rows={3}
                  placeholder={"http://example.com/audio1.mp3\nhttp://example.com/audio2.mp3"}
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y"
                />
                <Button onClick={handlePlayUrls} disabled={busy} className="w-full">
                  <SkipForward className="w-4 h-4 mr-1" /> 播放 {parsedUrls().length > 1 ? `歌单 (${parsedUrls().length})` : 'URL'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Volume */}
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
        </>
      )}

      {/* Generic Device - MIoT Controls */}
      {!isSpeaker(device) && (
        <DeviceControl did={device.did} model={device.model} />
      )}
    </div>
  )
}

function getDeviceIcon(model: string) {
  const m = model.toLowerCase()
  if (m.includes('light') || m.includes('lamp') || m.includes('bulb')) {
    return Lightbulb
  }
  if (m.includes('plug') || m.includes('socket')) {
    return Plug
  }
  return Volume2
}
