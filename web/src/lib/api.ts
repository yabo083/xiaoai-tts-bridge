const API_BASE = '';
const DEFAULT_TIMEOUT_MS = 30000;

export class ApiError extends Error {
  status: number;
  code?: string;
  action?: string;
  constructor(message: string, status: number, code?: string, action?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.action = action;
  }
  get isAuthExpired() {
    return this.code === 'auth_expired';
  }
}

async function request<T>(path: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, signal: controller.signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）：${path}`);
    throw new Error(`网络错误：${e?.message || e}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();

  if (!res.ok) {
    let detail = text.slice(0, 300);
    let code: string | undefined;
    let action: string | undefined;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === 'string') detail = parsed.error;
      if (parsed && typeof parsed.error_code === 'string') code = parsed.error_code;
      if (parsed && typeof parsed.action_required === 'string') action = parsed.action_required;
    } catch {
      /* not JSON, keep raw text */
    }
    throw new ApiError(detail || `HTTP ${res.status}`, res.status, code, action);
  }

  if (!text) {
    throw new Error('服务器返回空响应，请确认后端服务在运行、且到小米云的网络正常（可配置代理）');
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`响应不是有效 JSON：${text.slice(0, 200)}`);
  }
}

export function apiGet<T>(path: string, timeoutMs?: number): Promise<T> {
  return request<T>(path, { method: 'GET' }, timeoutMs);
}

export function apiPost<T>(path: string, body: unknown, timeoutMs?: number): Promise<T> {
  return request<T>(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

export interface Config {
  mi_user: string;
  mi_user_id: string;
  mi_did: string;
  http_host: string;
  audio_host_dir: string;
  has_password: boolean;
  has_token: boolean;
  auth_method: string;
  mi_use_proxy: boolean;
}

export interface LoginResult {
  success: boolean;
  status?: 'ok' | 'need_verify' | 'error';
  phone?: string;
  wait?: number;
  error?: string;
}

export interface HomeDevice {
  name: string;
  did: string;
  model: string;
  online?: boolean | null;
}

export interface PlayStatus {
  state: 'idle' | 'playing' | 'paused' | 'buffering' | 'unknown';
  is_playing?: boolean;
  status_code?: number;
  volume?: number;
  loop_type?: number;
  song?: Record<string, unknown>;
  raw?: unknown;
}

export interface Device {
  name: string;
  did: string;
  model: string;
}

export interface ApiResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}
