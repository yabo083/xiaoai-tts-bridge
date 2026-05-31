import { SetupWizard } from '@/components/SetupWizard'
import { Volume2 } from 'lucide-react'

interface LoginPageProps {
  onSuccess: () => void
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-lg mx-auto px-4 py-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
            <Volume2 className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">小米智能家居控制台</h1>
            <p className="text-sm text-muted-foreground">MCP Bridge for Xiaomi IoT</p>
          </div>
        </div>

        <SetupWizard onComplete={onSuccess} />
      </div>
    </div>
  )
}
