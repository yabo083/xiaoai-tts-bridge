export interface Device {
  name: string
  did: string
  model: string
  online?: boolean | null
}

export interface SpeakerDevice extends Device {
  type: 'speaker'
  volume?: number
  state?: 'idle' | 'playing' | 'paused' | 'buffering' | 'unknown'
  currentSong?: string
}

export interface LightDevice extends Device {
  type: 'light'
  on?: boolean
  brightness?: number
  colorTemp?: number
}

export interface PlugDevice extends Device {
  type: 'plug'
  on?: boolean
  power?: number
}

export interface GenericDevice extends Device {
  type: 'generic'
}

export type SmartDevice = SpeakerDevice | LightDevice | PlugDevice | GenericDevice

export interface DeviceCapability {
  siid: number
  piid: number
  name: string
  type: 'boolean' | 'number' | 'string'
  access: ('read' | 'write' | 'notify')[]
  valueRange?: [number, number]
  valueList?: any[]
}
