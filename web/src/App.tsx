import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { useState, useEffect } from 'react'
import { LoginPage } from '@/pages/LoginPage'
import { DashboardPage } from '@/pages/DashboardPage'
import { DeviceDetailPage } from '@/pages/DeviceDetailPage'
import { MCPToolsPage } from '@/pages/MCPToolsPage'
import { Layout } from '@/components/Layout'
import { apiGet, type Config } from '@/lib/api'

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    checkAuth()
  }, [])

  async function checkAuth() {
    try {
      const cfg = await apiGet<Config>('/api/config')
      // Check if user has logged in (has account credentials)
      const hasAccount = Boolean(cfg.mi_user || cfg.mi_user_id)
      // Device selection is optional - user can select device later in dashboard
      setIsAuthenticated(hasAccount)
    } catch {
      setIsAuthenticated(false)
    } finally {
      setIsLoading(false)
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin w-8 h-8 border-2 border-primary border-t-transparent rounded-full mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">加载中...</p>
        </div>
      </div>
    )
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={
          isAuthenticated ? <Navigate to="/" replace /> : <LoginPage onSuccess={() => setIsAuthenticated(true)} />
        } />

        <Route element={isAuthenticated ? <Layout /> : <Navigate to="/login" replace />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/device/:did" element={<DeviceDetailPage />} />
          <Route path="/mcp-tools" element={<MCPToolsPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

export default App
