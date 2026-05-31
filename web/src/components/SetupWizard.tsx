import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { apiGet, apiPost, type Config, type Device, type LoginResult } from '@/lib/api'
import { Key, Lock, ShieldCheck } from 'lucide-react'

interface WizardProps {
  onComplete: () => void
}

export function SetupWizard({ onComplete }: WizardProps) {
  const [authMethod, setAuthMethod] = useState<'password' | 'token' | ''>('')
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const [token, setToken] = useState('')
  const [host, setHost] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // SMS verification (backend-driven 2FA)
  const [needVerify, setNeedVerify] = useState(false)
  const [maskedPhone, setMaskedPhone] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  // Speaker selection
  const [speakers, setSpeakers] = useState<Device[]>([])
  const [selectedSpeaker, setSelectedSpeaker] = useState('')
  const [showSpeakerSelect, setShowSpeakerSelect] = useState(false)

  // Prefill remembered (non-secret) fields so the user doesn't re-type every time.
  useEffect(() => {
    apiGet<Config>('/api/config')
      .then(cfg => {
        if (cfg.http_host) setHost(cfg.http_host)
        if (cfg.auth_method === 'password' || cfg.auth_method === 'token') setAuthMethod(cfg.auth_method)
        if (cfg.auth_method === 'token' && cfg.mi_user_id) setUser(cfg.mi_user_id)
        if (cfg.auth_method === 'password' && cfg.mi_user) setUser(cfg.mi_user)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown(c => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  async function handleLogin() {
    if (authMethod === 'password') {
      if (!user || !pass) { setError('请填写账号和密码'); return }
    } else if (authMethod === 'token') {
      if (!user || !token) { setError('请填写 userId 和 passToken'); return }
    } else {
      setError('请选择登录方式'); return
    }

    setLoading(true); setError(''); setNeedVerify(false); setCodeSent(false); setCode('')
    try {
      if (authMethod === 'password') {
        const res = await apiPost<LoginResult>('/api/login', { user, password: pass, http_host: host })
        if (res.status === 'need_verify') {
          setNeedVerify(true)
          setMaskedPhone(res.phone || '')
          setLoading(false)
          return
        }
        if (!res.success) { setError(res.error || '登录失败'); setLoading(false); return }
        // Login successful, try to auto-detect speaker device
        const needsSelection = await autoDetectSpeaker()
        if (!needsSelection) {
          onComplete()
        }
      } else {
        await apiPost('/api/config', { http_host: host, auth_method: 'token', mi_user_id: user, mi_token: token })
        // Token login successful, try to auto-detect speaker device
        const needsSelection = await autoDetectSpeaker()
        if (!needsSelection) {
          onComplete()
        }
      }
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setLoading(false) }
  }

  async function autoDetectSpeaker(): Promise<boolean> {
    try {
      // Get devices from BOTH MiIO and MiNA APIs
      const [miioRes, minaRes] = await Promise.all([
        apiGet<{ success: boolean; devices: Device[] }>('/api/home-devices'),
        apiGet<{ success: boolean; devices: Device[] }>('/api/devices'),
      ])

      // Filter for speaker devices in MiIO (model contains 'lx', 'speaker', 'xiaoai')
      const miioSpeakers = (miioRes.devices || []).filter(d => {
        const model = d.model.toLowerCase()
        return model.includes('lx') || model.includes('speaker') || model.includes('xiaoai')
      })

      if (miioSpeakers.length === 0) {
        console.warn('No speakers found in device list')
        return false
      }

      // Match MiIO speakers with MiNA devices by name to get the correct MiNA deviceID
      const minaDevices = minaRes.devices || []
      const speakers = miioSpeakers.map(miioSpeaker => {
        const minaMatch = minaDevices.find(m => m.name === miioSpeaker.name)
        // MiNA expects its own deviceID (UUID format), not MiIO's did (numeric)
        const effectiveDid = minaMatch?.did || miioSpeaker.did
        console.log(`Speaker "${miioSpeaker.name}": MiIO did=${miioSpeaker.did}, MiNA deviceID=${minaMatch?.did || '(none)'}, using=${effectiveDid}`)
        return { ...miioSpeaker, did: effectiveDid }
      })

      console.log('Detected speakers:', speakers)

      // If only one speaker, auto-select it with the correct MiNA deviceID
      if (speakers.length === 1) {
        await apiPost('/api/config', { mi_did: speakers[0].did })
        console.log('Auto-selected speaker:', speakers[0].name, speakers[0].did)
        return false
      }

      // Multiple speakers, let user choose
      setSpeakers(speakers)
      setShowSpeakerSelect(true)
      return true  // Needs user selection
    } catch (e) {
      console.warn('Failed to auto-detect speaker:', e)
      return false
    }
  }

  async function handleSpeakerSelect() {
    if (!selectedSpeaker) {
      setError('请选择一个音箱')
      return
    }
    setLoading(true)
    setError('')
    try {
      await apiPost('/api/config', { mi_did: selectedSpeaker })
      console.log('Selected speaker:', selectedSpeaker)
      onComplete()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  async function handleSendCode() {
    setLoading(true); setError('')
    try {
      const res = await apiPost<LoginResult>('/api/login/send-code', {})
      if (!res.success) { setError(res.error || '发送验证码失败'); return }
      setCodeSent(true)
      setCooldown(res.wait || 60)
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setLoading(false) }
  }

  async function handleVerifyCode() {
    if (!code.trim()) { setError('请输入验证码'); return }
    setLoading(true); setError('')
    try {
      const res = await apiPost<LoginResult>('/api/login/verify', { code: code.trim() })
      if (!res.success) { setError(res.error || '验证失败'); setLoading(false); return }
      setNeedVerify(false)
      // Verification successful, try to auto-detect speaker device
      const needsSelection = await autoDetectSpeaker()
      if (!needsSelection) {
        onComplete()
      }
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setLoading(false) }
  }

  return (
    <div className="space-y-4">
      {error && <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">{error}</div>}

      {!showSpeakerSelect && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">小米账号</CardTitle>
            <CardDescription>选择登录方式，用于通过 MiNA 云接口控制设备。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!authMethod && (
              <div className="space-y-3">
                <div
                  onClick={() => setAuthMethod('password')}
                  className="p-4 rounded-md border cursor-pointer hover:border-primary/50 transition-colors"
                >
                  <div className="flex items-center gap-2 font-medium text-sm">
                    <Lock className="w-4 h-4" /> 账号密码登录
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">直接用小米账号密码登录</p>
                </div>
                <div
                  onClick={() => setAuthMethod('token')}
                  className="p-4 rounded-md border cursor-pointer hover:border-primary/50 transition-colors"
                >
                  <div className="flex items-center gap-2 font-medium text-sm">
                    <Key className="w-4 h-4" /> passToken 登录（不记得密码用这个）
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    从浏览器 Cookie 中提取 token，不需要密码
                  </p>
                </div>
              </div>
            )}

            {authMethod === 'password' && (
              <form onSubmit={(e) => { e.preventDefault(); handleLogin(); }}>
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium">小米账号（手机号/邮箱）</label>
                    <Input
                      name="username"
                      value={user}
                      onChange={e => setUser(e.target.value)}
                      placeholder="your@email.com"
                      autoComplete="username"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium">密码</label>
                    <Input
                      name="password"
                      type="password"
                      value={pass}
                      onChange={e => setPass(e.target.value)}
                      placeholder="••••••••"
                      autoComplete="current-password"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    密码仅用于登录换取 token，不会被保存。若小米要求安全验证（新设备登录），会引导你完成。
                  </p>
                </div>
              </form>
            )}

            {needVerify && (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-md p-3 space-y-3">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-600">
                  <ShieldCheck className="w-4 h-4" /> 小米安全验证（新设备）
                </div>
                <p className="text-xs text-muted-foreground">
                  小米需要短信验证码确认本次登录{maskedPhone ? `，将发送到 ${maskedPhone}` : ''}。
                  点击发送后，把收到的验证码填到下面。
                </p>
                <Button onClick={handleSendCode} disabled={loading || cooldown > 0} variant="secondary" className="w-full" size="sm">
                  {cooldown > 0 ? `${cooldown}s 后可重发` : (codeSent ? '重新发送验证码' : '发送验证码')}
                </Button>
                {codeSent && (
                  <>
                    <Input
                      value={code}
                      onChange={e => setCode(e.target.value)}
                      placeholder="输入短信验证码"
                      inputMode="numeric"
                      onKeyDown={e => e.key === 'Enter' && handleVerifyCode()}
                    />
                    <Button onClick={handleVerifyCode} disabled={loading} className="w-full" size="sm">
                      {loading ? '验证中...' : '验证并继续'}
                    </Button>
                  </>
                )}
              </div>
            )}

            {authMethod === 'token' && (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium">userId（数字 ID）</label>
                  <Input value={user} onChange={e => setUser(e.target.value)} placeholder="如 2509733831" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">passToken</label>
                  <Input value={token} onChange={e => setToken(e.target.value)} placeholder="从浏览器 Cookie 中复制" />
                </div>
                <div className="text-xs text-muted-foreground bg-muted p-3 rounded-md space-y-1">
                  <p className="font-medium">如何获取 userId 和 passToken：</p>
                  <p>1. 浏览器打开 <code className="bg-background px-1 rounded">https://account.xiaomi.com</code> 并登录</p>
                  <p>2. 按 F12 打开开发者工具 → Application → Cookies</p>
                  <p>3. 复制 <code className="bg-background px-1 rounded">userId</code>（纯数字）和 <code className="bg-background px-1 rounded">passToken</code> 的值</p>
                </div>
              </>
            )}

            {authMethod && (
              <>
                <div className="space-y-2">
                  <label className="text-sm font-medium">本机局域网 IP</label>
                  <Input value={host} onChange={e => setHost(e.target.value)} placeholder="留空则自动探测，如 192.168.x.x" />
                  <p className="text-xs text-muted-foreground">音箱通过此地址回连下载音频，需与音箱在同一局域网。已自动探测，可手动修正。</p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setAuthMethod('')} className="flex-1">
                    返回
                  </Button>
                  <Button onClick={handleLogin} disabled={loading} className="flex-1">
                    {loading ? '登录中...' : '登录'}
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {showSpeakerSelect && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">选择音箱</CardTitle>
            <CardDescription>检测到多个音箱设备，请选择一个作为默认音箱（用于播放音频）</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {speakers.map(s => (
              <div
                key={s.did}
                onClick={() => setSelectedSpeaker(s.did)}
                className={`p-3 rounded-md border cursor-pointer transition-colors ${
                  selectedSpeaker === s.did ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50'
                }`}
              >
                <div className="font-medium text-sm">{s.name}</div>
                <div className="text-xs text-muted-foreground">{s.model} · {s.did}</div>
              </div>
            ))}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => { setShowSpeakerSelect(false); onComplete(); }} className="flex-1">
                跳过（仅控制 IoT 设备）
              </Button>
              <Button onClick={handleSpeakerSelect} disabled={!selectedSpeaker || loading} className="flex-1">
                {loading ? '保存中...' : '完成'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
