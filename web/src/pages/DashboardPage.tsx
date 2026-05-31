import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { apiGet, type HomeDevice, ApiError } from '@/lib/api'
import {
  Volume2, Lightbulb, Plug, Grid3x3, List, RefreshCw, AlertTriangle,
  ChevronRight
} from 'lucide-react'

type ViewMode = 'grid' | 'list'

export function DashboardPage() {
  const navigate = useNavigate()
  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [devices, setDevices] = useState<HomeDevice[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    loadDevices()
  }, [])

  async function loadDevices() {
    setLoading(true)
    setError('')
    try {
      const res = await apiGet<{ success: boolean; devices: HomeDevice[]; error?: string }>('/api/home-devices')
      if (res.success) {
        // Filter out phones - only show IoT devices
        const iotDevices = res.devices.filter(d => {
          const did = d.did.toLowerCase()
          const model = d.model.toLowerCase()
          // Exclude devices with "phone" in DID or model
          return !did.includes('phone') && !model.includes('phone') && !model.includes('mobile')
        })
        setDevices(iotDevices)
      } else {
        setError(res.error || '加载失败')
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

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold">我的设备</h2>
          <div className="flex items-center gap-2">
            <Button
              variant={viewMode === 'grid' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setViewMode('grid')}
            >
              <Grid3x3 className="w-4 h-4" />
            </Button>
            <Button
              variant={viewMode === 'list' ? 'default' : 'outline'}
              size="sm"
              onClick={() => setViewMode('list')}
            >
              <List className="w-4 h-4" />
            </Button>
            <Button variant="outline" size="sm" onClick={loadDevices} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        {error && (
          <div className="flex items-center gap-3 bg-destructive/10 border border-destructive/30 text-destructive p-3 rounded-md mb-4">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <p className="text-sm">{error}</p>
          </div>
        )}

        {loading && !devices && (
          <div className="text-center py-12">
            <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">加载设备中...</p>
          </div>
        )}

        {devices && devices.length === 0 && (
          <Card>
            <CardContent className="py-12 text-center">
              <p className="text-muted-foreground">未发现设备</p>
            </CardContent>
          </Card>
        )}

        {devices && devices.length > 0 && (
          <div className={viewMode === 'grid' ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4' : 'space-y-2'}>
            {devices.map(device => (
              <DeviceCard key={device.did} device={device} viewMode={viewMode} onClick={() => navigate(`/device/${device.did}`)} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

interface DeviceCardProps {
  device: HomeDevice
  viewMode: ViewMode
  onClick: () => void
}

function DeviceCard({ device, viewMode, onClick }: DeviceCardProps) {
  const Icon = getDeviceIcon(device.model)

  if (viewMode === 'list') {
    return (
      <button
        onClick={onClick}
        className="w-full flex items-center justify-between p-4 rounded-lg border bg-card hover:bg-accent transition-colors text-left"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <Icon className="w-5 h-5 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-medium truncate">{device.name || '(未命名)'}</h3>
            <p className="text-xs text-muted-foreground truncate">{device.model}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-xs ${device.online ? 'text-green-500' : 'text-muted-foreground'}`}>
            {device.online === false ? '离线' : device.online ? '在线' : ''}
          </span>
          <ChevronRight className="w-4 h-4 text-muted-foreground" />
        </div>
      </button>
    )
  }

  return (
    <button
      onClick={onClick}
      className="w-full p-4 rounded-lg border bg-card hover:bg-accent transition-colors text-left"
    >
      <div className="flex items-start justify-between mb-3">
        <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
          <Icon className="w-6 h-6 text-primary" />
        </div>
        <span className={`text-xs px-2 py-1 rounded-full ${
          device.online ? 'bg-green-500/10 text-green-500' : 'bg-muted text-muted-foreground'
        }`}>
          {device.online === false ? '离线' : device.online ? '在线' : '未知'}
        </span>
      </div>
      <h3 className="font-medium truncate mb-1">{device.name || '(未命名)'}</h3>
      <p className="text-xs text-muted-foreground truncate">{device.model}</p>
    </button>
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
