import { useState, useEffect, useRef } from 'react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { apiGet, apiPost } from '@/lib/api'
import {
  Power, Sun, RefreshCw, Loader2, ChevronRight,
  Thermometer, List,
} from 'lucide-react'

interface MiotProperty {
  iid?: number
  piid?: number
  siid?: number
  type: string
  description: string
  format: string
  access: string[]
  'value-range'?: [number, number, number]
  'value-list'?: Array<{ value: number; description: string }>
}

interface MiotService {
  iid?: number
  siid?: number
  type: string
  description: string
  properties?: MiotProperty[]
  actions?: Array<{
    iid?: number
    aiid?: number
    siid?: number
    type: string
    description: string
    in?: number[]
    out?: number[]
  }>
}

interface DeviceControlProps {
  did: string
  model: string
}

/** Extract the short property name from a miot-spec URN like
 *  "urn:miot-spec-v2:property:on:00000001:philips-light:1" → "on" */
function propName(type: string): string {
  const m = type.match(/:property:([^:]+):/)
  return m ? m[1] : ''
}

/* ─── Property classification ─── */

interface ClassifiedProps {
  power?: MiotProperty
  brightness?: MiotProperty
  colorTemp?: MiotProperty
  color?: MiotProperty
  mode?: MiotProperty
  other: MiotProperty[]
}

function classifyProps(props: MiotProperty[]): ClassifiedProps {
  const r: ClassifiedProps = { other: [] }
  for (const p of props) {
    switch (propName(p.type)) {
      case 'on': case 'switch': case 'power': case 'toggle':
        r.power = p; break
      case 'brightness': case 'dvalue':
        r.brightness = p; break
      case 'color-temperature': case 'color_temp': case 'colour-temperature':
        r.colorTemp = p; break
      case 'color': case 'colour':
        r.color = p; break
      case 'mode': case 'work-mode': case 'scene': case 'working-mode':
        r.mode = p; break
      default:
        r.other.push(p)
    }
  }
  return r
}

export function DeviceControl({ did }: DeviceControlProps) {
  const [spec, setSpec] = useState<MiotService[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [propValues, setPropValues] = useState<Record<string, any>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => { loadSpec() }, [did])

  async function loadSpec() {
    setLoading(true)
    setError('')
    try {
      const res = await apiGet<{ success: boolean; spec?: { services: MiotService[] }; error?: string }>(`/api/device/${did}/spec`)
      if (res.success && res.spec?.services) {
        setSpec(res.spec.services)
        await loadProperties(res.spec.services)
      } else {
        setError(res.error || '无法加载设备规格')
      }
    } catch (e: any) {
      setError(`加载失败: ${e.message}`)
    } finally {
      setLoading(false)
    }
  }

  async function loadProperties(services: MiotService[]) {
    const readableProps: Array<[number, number]> = []
    services.forEach(svc => {
      svc.properties?.forEach(prop => {
        if (prop.access.includes('read')) {
          readableProps.push([svc.siid ?? svc.iid!, prop.piid ?? prop.iid!])
        }
      })
    })
    if (readableProps.length === 0) return
    try {
      const res = await apiPost<{ success: boolean; values?: any[] }>(`/api/device/${did}/control`, {
        type: 'get_props', props: readableProps,
      })
      if (res.success && res.values) {
        const values: Record<string, any> = {}
        res.values.forEach((item: any, i: number) => {
          const [siid, piid] = readableProps[i]
          values[`${siid}-${piid}`] = item && typeof item === 'object' && 'value' in item ? item.value : item
        })
        setPropValues(values)
      }
    } catch (e) { console.error('Failed to load properties:', e) }
  }

  async function setProp(siid: number, piid: number, value: any) {
    setBusy(true)
    try {
      const res = await apiPost<{ success: boolean; codes?: number[] }>(`/api/device/${did}/control`, {
        type: 'set_props', props: [[siid, piid, value]],
      })
      if (res.success) {
        setPropValues(prev => ({ ...prev, [`${siid}-${piid}`]: value }))
        if (spec) await loadProperties(spec)
      } else {
        console.error('Set property failed:', res)
      }
    } catch (e: any) {
      console.error('Failed to set property:', e)
      alert(`设置失败: ${e.message || '未知错误'}`)
    } finally { setBusy(false) }
  }

  async function callAction(siid: number, aiid: number) {
    setBusy(true)
    try {
      await apiPost(`/api/device/${did}/control`, { type: 'action', siid, aiid, args: [] })
      if (spec) await loadProperties(spec)
    } catch (e: any) {
      console.error('Failed to call action:', e)
    } finally { setBusy(false) }
  }

  /* ─── Loading / Error / Empty states ─── */

  if (loading) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <Loader2 className="w-6 h-6 animate-spin mx-auto mb-3 text-primary" />
          <p className="text-sm text-muted-foreground">加载设备规格中...</p>
        </CardContent>
      </Card>
    )
  }
  if (error) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <p className="text-destructive mb-3">{error}</p>
          <Button variant="outline" size="sm" onClick={loadSpec}><RefreshCw className="w-4 h-4 mr-1" /> 重试</Button>
        </CardContent>
      </Card>
    )
  }
  if (!spec || spec.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <p className="text-muted-foreground">此设备暂无可用的控制规格</p>
        </CardContent>
      </Card>
    )
  }

  /* ─── Main render ─── */

  return (
    <div className="space-y-4">
      {spec.map((service, si) => {
        const hasControls = (service.properties?.some(p => p.access.includes('write')) || service.actions?.length)
        if (!hasControls) return null

        const sid = service.siid ?? service.iid ?? si
        const serviceDesc = service.description || getServiceDescription(service.type) || `服务 ${sid}`
        const writeProps = (service.properties || []).filter(p => p.access.includes('write'))
        const classified = classifyProps(writeProps)

        const otherProps = classified.other
        const hasAdvanced = otherProps.length > 0 || (service.actions?.length ?? 0) > 0

        return (
          <Card key={sid}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{serviceDesc}</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => spec && loadProperties(spec)} disabled={busy}>
                  <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {/* ── Known controls ── */}
              {classified.power && (
                <BigToggleControl
                  prop={classified.power}
                  currentValue={propValues[`${sid}-${classified.power.piid ?? classified.power.iid!}`]}
                  onSet={(v) => setProp(sid, classified.power!.piid ?? classified.power!.iid!, v)}
                  busy={busy}
                />
              )}
              {classified.brightness && !classified.power && (
                <SliderControl
                  prop={classified.brightness}
                  currentValue={propValues[`${sid}-${classified.brightness.piid ?? classified.brightness.iid!}`]}
                  onSet={(v) => setProp(sid, classified.brightness!.piid ?? classified.brightness!.iid!, v)}
                  busy={busy}
                  icon={<Sun className="w-4 h-4" />}
                  label="亮度"
                />
              )}
              {classified.brightness && classified.power && (
                <SliderControl
                  prop={classified.brightness}
                  currentValue={propValues[`${sid}-${classified.brightness.piid ?? classified.brightness.iid!}`]}
                  onSet={(v) => setProp(sid, classified.brightness!.piid ?? classified.brightness!.iid!, v)}
                  busy={busy}
                  icon={<Sun className="w-4 h-4" />}
                  label="亮度"
                />
              )}
              {classified.colorTemp && (
                <SliderControl
                  prop={classified.colorTemp}
                  currentValue={propValues[`${sid}-${classified.colorTemp.piid ?? classified.colorTemp.iid!}`]}
                  onSet={(v) => setProp(sid, classified.colorTemp!.piid ?? classified.colorTemp!.iid!, v)}
                  busy={busy}
                  icon={<Thermometer className="w-4 h-4" />}
                  label="色温"
                />
              )}
              {classified.mode && (
                <ModeControl
                  prop={classified.mode}
                  currentValue={propValues[`${sid}-${classified.mode.piid ?? classified.mode.iid!}`]}
                  onSet={(v) => setProp(sid, classified.mode!.piid ?? classified.mode!.iid!, v)}
                  busy={busy}
                />
              )}

              {/* ── Known props without dedicated section (e.g. color) ── */}
              {classified.color && (
                <PropertyControl
                  prop={classified.color}
                  siid={sid}
                  piid={classified.color.piid ?? classified.color.iid!}
                  currentValue={propValues[`${sid}-${classified.color.piid ?? classified.color.iid!}`]}
                  onSet={(v) => setProp(sid, classified.color!.piid ?? classified.color!.iid!, v)}
                  busy={busy}
                />
              )}

              {/* ── Advanced / other props ── */}
              {hasAdvanced && (
                <details className="group">
                  <summary className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer py-1 select-none">
                    <ChevronRight className="w-4 h-4 transition-transform group-open:rotate-90" />
                    其他设置{otherProps.length > 0 && ` (${otherProps.length})`}
                  </summary>
                  <div className="space-y-3 mt-3">
                    {otherProps.map((prop, pi) => {
                      const pid = prop.piid ?? prop.iid ?? pi
                      const key = `${sid}-${pid}`
                      return (
                        <PropertyControl
                          key={key}
                          prop={prop}
                          siid={sid}
                          piid={pid}
                          currentValue={propValues[key]}
                          onSet={(v) => setProp(sid, pid, v)}
                          busy={busy}
                        />
                      )
                    })}
                    {service.actions?.map((action, ai) => {
                      const aid = action.aiid ?? action.iid ?? ai
                      return (
                        <div key={aid} className="flex items-center justify-between p-3 rounded-md border">
                          <span className="text-sm">{getChineseLabel(action.description) || `动作 ${aid}`}</span>
                          <Button variant="outline" size="sm" onClick={() => callAction(sid, aid)} disabled={busy}>
                            执行
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </details>
              )}
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════
   Sub-components
   ═══════════════════════════════════════════════════════════ */

/* ─── Big Toggle (power / switch) ─── */

function BigToggleControl({ prop, currentValue, onSet, busy }: {
  prop: MiotProperty; currentValue: any; onSet: (v: any) => void; busy: boolean
}) {
  const label = getChineseLabel(prop.description)
  return (
    <div className="flex items-center justify-between p-4 rounded-lg border bg-card">
      <div className="flex items-center gap-3">
        <div className={`p-2.5 rounded-full transition-colors ${currentValue ? 'bg-primary/20' : 'bg-muted'}`}>
          <Power className={`w-5 h-5 ${currentValue ? 'text-primary' : 'text-muted-foreground'}`} />
        </div>
        <div>
          <p className="text-sm font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">{currentValue ? '已开启' : '已关闭'}</p>
        </div>
      </div>
      <button
        onClick={() => onSet(!currentValue)}
        disabled={busy}
        className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors shrink-0 ${
          currentValue ? 'bg-primary' : 'bg-muted'
        } ${busy ? 'opacity-50 cursor-not-allowed' : ''}`}
      >
        <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform shadow-sm ${
          currentValue ? 'translate-x-6' : 'translate-x-1'
        }`} />
      </button>
    </div>
  )
}

/* ─── Slider (brightness, color temp, etc.) ─── */

function SliderControl({ prop, currentValue, onSet, busy, icon, label }: {
  prop: MiotProperty; currentValue: any; onSet: (v: any) => void; busy: boolean
  icon?: React.ReactNode; label?: string
}) {
  const [local, setLocal] = useState<any>(currentValue)
  const dragging = useRef(false)

  useEffect(() => { if (!dragging.current) setLocal(currentValue) }, [currentValue])

  const displayLabel = label || getChineseLabel(prop.description)
  const range = prop['value-range']
  if (!range) return null
  const [min, max, step] = range
  const val = local ?? currentValue ?? min

  return (
    <div className="p-4 rounded-lg border space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {icon && <span className="text-muted-foreground">{icon}</span>}
          <span className="text-sm font-medium">{displayLabel}</span>
        </div>
        <span className="text-sm font-mono tabular-nums">{val}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={val}
        onChange={e => { dragging.current = true; setLocal(Number(e.target.value)) }}
        onMouseUp={() => { dragging.current = false; onSet(local ?? currentValue ?? min) }}
        onTouchEnd={() => { dragging.current = false; onSet(local ?? currentValue ?? min) }}
        onMouseLeave={() => { if (dragging.current) { dragging.current = false; onSet(local ?? currentValue ?? min) } }}
        disabled={busy}
        className="flex-1 w-full h-2 rounded-lg appearance-none bg-secondary cursor-pointer accent-primary"
      />
    </div>
  )
}

/* ─── Mode selector ─── */

function ModeControl({ prop, currentValue, onSet, busy }: {
  prop: MiotProperty; currentValue: any; onSet: (v: any) => void; busy: boolean
}) {
  const label = getChineseLabel(prop.description)
  const options = prop['value-list'] || []
  return (
    <div className="p-4 rounded-lg border space-y-2">
      <div className="flex items-center gap-2">
        <List className="w-4 h-4 text-muted-foreground" />
        <span className="text-sm font-medium">{label}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {options.map(opt => (
          <button
            key={opt.value}
            onClick={() => onSet(opt.value)}
            disabled={busy}
            className={`text-xs py-2 px-3 rounded-md border transition-colors ${
              currentValue === opt.value
                ? 'border-primary bg-primary/10 text-primary font-medium'
                : 'border-border text-muted-foreground hover:border-primary/50'
            } ${busy ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            {getChineseLabel(opt.description)}
          </button>
        ))}
      </div>
    </div>
  )
}

/* ─── Generic property control (fallback for unknown props) ─── */

interface PropertyControlProps {
  prop: MiotProperty
  siid: number
  piid: number
  currentValue: any
  onSet: (value: any) => void
  busy: boolean
}

function PropertyControl({ prop, currentValue, onSet, busy }: PropertyControlProps) {
  const [localValue, setLocalValue] = useState<any>(currentValue)
  const label = getChineseLabel(prop.description)

  useEffect(() => { setLocalValue(currentValue) }, [currentValue])

  /* Boolean */
  if (prop.format === 'bool') {
    return (
      <div className="flex items-center justify-between p-3 rounded-md border">
        <span className="text-sm">{label}</span>
        <button
          onClick={() => onSet(!currentValue)}
          disabled={busy}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            currentValue ? 'bg-primary' : 'bg-muted'
          } ${busy ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
            currentValue ? 'translate-x-6' : 'translate-x-1'
          }`} />
        </button>
      </div>
    )
  }

  /* Number with range → slider */
  if (prop.format === 'uint8' || prop.format === 'uint16' || prop.format === 'uint32') {
    const range = prop['value-range']
    if (range) {
      const [min, max, step] = range
      return (
        <div className="p-3 rounded-md border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm">{label}</span>
            <span className="text-sm font-mono">{localValue ?? currentValue ?? min}</span>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="range" min={min} max={max} step={step}
              value={localValue ?? currentValue ?? min}
              onChange={e => setLocalValue(Number(e.target.value))}
              onMouseUp={() => onSet(localValue)}
              onTouchEnd={() => onSet(localValue)}
              disabled={busy}
              className="flex-1 h-2 rounded-lg appearance-none bg-secondary cursor-pointer"
            />
            <Button variant="outline" size="sm" onClick={() => onSet(localValue)} disabled={busy || localValue === currentValue}>
              设置
            </Button>
          </div>
        </div>
      )
    }
  }

  /* Enum */
  if (prop['value-list']) {
    return (
      <div className="p-3 rounded-md border space-y-2">
        <span className="text-sm block">{label}</span>
        <div className="flex gap-2 flex-wrap">
          {prop['value-list'].map(item => (
            <button
              key={item.value}
              onClick={() => onSet(item.value)}
              disabled={busy}
              className={`flex-1 min-w-[80px] text-xs py-2 px-3 rounded-md border transition-colors ${
                currentValue === item.value
                  ? 'border-primary bg-primary/5 text-primary'
                  : 'border-border text-muted-foreground hover:border-primary/50'
              } ${busy ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              {getChineseLabel(item.description)}
            </button>
          ))}
        </div>
      </div>
    )
  }

  /* String / other */
  return (
    <div className="p-3 rounded-md border space-y-2">
      <span className="text-sm block">{label}</span>
      <div className="flex gap-2">
        <Input value={localValue ?? currentValue ?? ''} onChange={e => setLocalValue(e.target.value)} disabled={busy} placeholder={`输入${label}`} />
        <Button variant="outline" size="sm" onClick={() => onSet(localValue)} disabled={busy || localValue === currentValue}>
          设置
        </Button>
      </div>
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════
   Helpers
   ═══════════════════════════════════════════════════════════ */

function getChineseLabel(description: string): string {
  const desc = description.toLowerCase().trim()

  // Exact / known raw names from miot-spec
  const known: Record<string, string> = {
    'toggle': '开关',
    'on': '开关',
    'off': '关闭',
    'power': '电源',
    'power-off': '关机',
    'power-on': '开机',
    'dvalue': '亮度',
    'brightness': '亮度',
    'brightness-down': '亮度减',
    'brightness-up': '亮度加',
    'color': '颜色',
    'colour': '颜色',
    'mode': '模式',
    'speed': '速度',
    'temperature': '温度',
    'humidity': '湿度',
    'volume': '音量',
    'fan': '风扇',
    'timer': '定时',
    'delay': '延时',
    'switch': '开关',
    'notify-switch': '通知开关',
    'notify-time': '通知时间',
    'night-light': '小夜灯',
    'night-light-en': '小夜灯',
    'child-lock': '童锁',
    'childlock': '童锁',
  }
  if (known[desc]) return known[desc]

  // Partial matching
  if (desc.includes('switch on') || desc.includes('power on')) return '电源开关'
  if (desc.includes('brightness')) return '亮度'
  if (desc.includes('color temperature') || desc.includes('colour temperature')) return '色温'
  if (desc.includes('temperature')) return '温度'
  if (desc.includes('humidity')) return '湿度'
  if (desc.includes('volume')) return '音量'
  if (desc.includes('night')) return '小夜灯'
  if (desc.includes('notify')) return '通知'
  if (desc.includes('timer') || desc.includes('delay')) return '定时'
  if (desc.includes('child')) return '童锁'
  if (desc.includes('mode')) return '模式'
  if (desc.includes('speed')) return '速度'
  if (desc.includes('color') || desc.includes('colour')) return '颜色'
  if (desc.includes('fan')) return '风扇'
  if (desc.includes('swing')) return '摆风'
  if (desc.includes('power')) return '电源'

  return description
}

function getServiceDescription(type: string): string {
  if (!type) return ''
  const typeMap: Record<string, string> = {
    'light': '灯光',
    'switch': '开关',
    'outlet': '插座',
    'fan': '风扇',
    'air-conditioner': '空调',
    'heater': '加热器',
    'humidifier': '加湿器',
    'dehumidifier': '除湿器',
    'air-purifier': '空气净化器',
    'vacuum': '扫地机',
    'curtain': '窗帘',
    'lock': '门锁',
    'camera': '摄像头',
    'sensor': '传感器',
    'temperature-humidity-sensor': '温湿度传感器',
    'motion-sensor': '人体传感器',
    'door-sensor': '门窗传感器',
  }
  const match = type.match(/:device:([^:]+):/) || type.match(/:service:([^:]+):/)
  if (match && match[1]) return typeMap[match[1]] || match[1]
  return ''
}
