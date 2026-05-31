import { defineConfig, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'

const API_TARGET = process.env.VITE_API_TARGET || 'http://localhost:8766'
const HTTP_PORT = process.env.HTTP_PORT || '8766'

async function backendAlreadyUp(): Promise<boolean> {
  try {
    const res = await fetch(`http://localhost:${HTTP_PORT}/health`, {
      signal: AbortSignal.timeout(800),
    })
    return res.ok
  } catch {
    return false
  }
}

// Starts the Python backend alongside `npm run dev` so one command runs the whole stack.
// If a backend is ALREADY listening (leftover from a previous run, or started manually),
// it reuses that one instead of spawning a second that would fail to bind the port.
// Set NO_BACKEND=1 to never spawn.
function backendPlugin(): PluginOption {
  let proc: ChildProcess | null = null
  return {
    name: 'xiaoai-backend',
    apply: 'serve',
    async configureServer() {
      if (process.env.NO_BACKEND) return
      if (await backendAlreadyUp()) {
        console.log(`[backend] reusing existing server on :${HTTP_PORT}`)
        return
      }
      const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
      const repoRoot = path.resolve(__dirname, '..')
      proc = spawn(python, ['-m', 'xiaoai_bridge'], {
        cwd: repoRoot,
        env: { ...process.env, PYTHONPATH: path.join(repoRoot, 'src'), MCP_TRANSPORT: 'sse', MCP_PORT: process.env.MCP_PORT || '8765' },
        stdio: 'inherit',
      })
      proc.on('exit', (code) => {
        if (code && code !== 0) console.error(`[backend] exited with code ${code}`)
      })
      const stop = () => {
        if (!proc || proc.killed || proc.pid == null) return
        if (process.platform === 'win32') {
          // Kill the whole tree so uvicorn/child threads don't keep the port bound.
          spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
        } else {
          proc.kill('SIGTERM')
        }
      }
      process.on('exit', stop)
      process.on('SIGINT', () => { stop(); process.exit() })
      process.on('SIGTERM', () => { stop(); process.exit() })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), backendPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: '../src/xiaoai_bridge/static',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': API_TARGET,
    },
  },
})
