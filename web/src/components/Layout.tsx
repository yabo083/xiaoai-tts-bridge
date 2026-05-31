import { Outlet, Link, useLocation } from 'react-router-dom'
import { Home, Wrench, Volume2, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { apiPost } from '@/lib/api'

export function Layout() {
  const location = useLocation()

  async function handleLogout() {
    try {
      await apiPost('/api/logout', {})
      window.location.href = '/login'
    } catch (e) {
      console.error('Logout failed:', e)
    }
  }

  const navItems = [
    { path: '/', icon: Home, label: '总览' },
    { path: '/mcp-tools', icon: Wrench, label: 'MCP 工具' },
  ]

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b bg-card sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
              <Volume2 className="w-4 h-4 text-primary" />
            </div>
            <div>
              <h1 className="text-lg font-semibold">小米智能家居控制台</h1>
              <p className="text-xs text-muted-foreground">MCP Bridge for Xiaomi IoT</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={handleLogout}>
            <LogOut className="w-4 h-4 mr-1" />
            退出
          </Button>
        </div>
      </header>

      {/* Navigation */}
      <nav className="border-b bg-card">
        <div className="max-w-7xl mx-auto px-4">
          <div className="flex gap-1">
            {navItems.map(item => {
              const Icon = item.icon
              const isActive = location.pathname === item.path
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                    isActive
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </Link>
              )
            })}
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 py-6">
        <Outlet />
      </main>
    </div>
  )
}
