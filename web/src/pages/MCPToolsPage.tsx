import { useState, useEffect } from 'react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { apiGet } from '@/lib/api'
import { Code, ChevronDown, ChevronRight, Copy, Check } from 'lucide-react'

interface MCPTool {
  name: string
  description: string
  inputSchema: {
    type: string
    properties: Record<string, any>
    required?: string[]
  }
}

export function MCPToolsPage() {
  const [tools, setTools] = useState<MCPTool[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedTool, setExpandedTool] = useState<string | null>(null)
  const [copiedTool, setCopiedTool] = useState<string | null>(null)

  useEffect(() => {
    loadTools()
  }, [])

  async function loadTools() {
    setLoading(true)
    setError('')
    try {
      const res = await apiGet<{ success: boolean; tools: MCPTool[]; error?: string }>('/api/mcp-tools')
      if (res.success) {
        setTools(res.tools)
      } else {
        setError(res.error || '加载失败')
      }
    } catch (e: any) {
      console.error('loadTools error:', e)
      setError(`加载失败: ${e.message}`)
    } finally {
      setLoading(false)
    }
  }

  function toggleTool(name: string) {
    setExpandedTool(expandedTool === name ? null : name)
  }

  function copyToolExample(tool: MCPTool) {
    const example = {
      tool: tool.name,
      description: tool.description,
      parameters: tool.inputSchema.properties,
      required: tool.inputSchema.required || [],
    }
    navigator.clipboard.writeText(JSON.stringify(example, null, 2))
    setCopiedTool(tool.name)
    setTimeout(() => setCopiedTool(null), 2000)
  }

  const categories = [
    {
      name: '音箱控制',
      tools: tools.filter(t => ['play_audio', 'play_url', 'control_playback', 'get_status'].includes(t.name)),
    },
    {
      name: '米家设备（高级）',
      tools: tools.filter(t => ['list_home_devices', 'miot_get_props', 'miot_set_props', 'miot_action'].includes(t.name)),
    },
    {
      name: '智能设备快捷控制',
      tools: tools.filter(t => ['toggle_device', 'turn_on', 'turn_off', 'set_brightness', 'get_power_usage', 'get_device_status'].includes(t.name)),
    },
  ]

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin w-6 h-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-3" />
        <p className="text-sm text-muted-foreground">加载 MCP 工具中...</p>
      </div>
    )
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <p className="text-destructive">{error}</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold mb-2">MCP 工具</h1>
        <p className="text-muted-foreground">
          本服务通过 MCP 协议暴露的所有工具。AI 应用可以通过这些工具控制小米智能设备。
        </p>
      </div>

      {categories.map(category => (
        <div key={category.name}>
          <h2 className="text-lg font-semibold mb-3">{category.name}</h2>
          <div className="space-y-3">
            {category.tools.map(tool => (
              <Card key={tool.name}>
                <CardHeader className="pb-3">
                  <div
                    onClick={() => toggleTool(tool.name)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTool(tool.name) } }}
                    role="button"
                    tabIndex={0}
                    className="w-full flex items-center justify-between cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      {expandedTool === tool.name ? (
                        <ChevronDown className="w-4 h-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-muted-foreground" />
                      )}
                      <Code className="w-4 h-4 text-primary" />
                      <div>
                        <CardTitle className="text-base font-mono">{tool.name}</CardTitle>
                        <p className="text-sm text-muted-foreground mt-1">{tool.description}</p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation()
                        copyToolExample(tool)
                      }}
                    >
                      {copiedTool === tool.name ? (
                        <Check className="w-4 h-4 text-green-500" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </Button>
                  </div>
                </CardHeader>

                {expandedTool === tool.name && (
                  <CardContent className="space-y-4 border-t pt-4">
                    {/* Parameters */}
                    <div>
                      <h4 className="text-sm font-medium mb-2">参数</h4>
                      {Object.keys(tool.inputSchema.properties).length === 0 ? (
                        <p className="text-xs text-muted-foreground">无参数</p>
                      ) : (
                        <div className="space-y-2">
                          {Object.entries(tool.inputSchema.properties).map(([key, schema]: [string, any]) => (
                            <div key={key} className="p-3 rounded-md bg-muted/50 border">
                              <div className="flex items-start justify-between mb-1">
                                <code className="text-sm font-mono text-primary">{key}</code>
                                <div className="flex items-center gap-2">
                                  <span className="text-xs text-muted-foreground">{schema.type}</span>
                                  {tool.inputSchema.required?.includes(key) && (
                                    <span className="text-xs px-1.5 py-0.5 rounded bg-destructive/10 text-destructive">必需</span>
                                  )}
                                </div>
                              </div>
                              {schema.description && (
                                <p className="text-xs text-muted-foreground mt-1">{schema.description}</p>
                              )}
                              {schema.enum && (
                                <p className="text-xs text-muted-foreground mt-1">
                                  可选值: {schema.enum.map((v: any) => `"${v}"`).join(', ')}
                                </p>
                              )}
                              {schema.items && (
                                <p className="text-xs text-muted-foreground mt-1">
                                  数组元素: {schema.items.type || JSON.stringify(schema.items)}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* JSON Schema */}
                    <div>
                      <h4 className="text-sm font-medium mb-2">JSON Schema</h4>
                      <pre className="text-xs bg-muted p-3 rounded-md overflow-x-auto">
                        {JSON.stringify(tool.inputSchema, null, 2)}
                      </pre>
                    </div>

                    {/* Usage Example */}
                    <div>
                      <h4 className="text-sm font-medium mb-2">调用示例</h4>
                      <pre className="text-xs bg-muted p-3 rounded-md overflow-x-auto">
{`// MCP 客户端调用
await client.callTool("${tool.name}", {
${Object.keys(tool.inputSchema.properties).map(key => `  ${key}: ...`).join(',\n')}
})`}
                      </pre>
                    </div>
                  </CardContent>
                )}
              </Card>
            ))}
          </div>
        </div>
      ))}

      {/* Connection Info */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">接入方式</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <h4 className="text-sm font-medium mb-1">MCP stdio 模式</h4>
            <pre className="text-xs bg-muted p-3 rounded-md overflow-x-auto">
{`{
  "mcpServers": {
    "xiaoai-bridge": {
      "command": "python",
      "args": ["-m", "xiaoai_bridge"],
      "env": {
        "MCP_TRANSPORT": "stdio"
      }
    }
  }
}`}
            </pre>
          </div>
          <div>
            <h4 className="text-sm font-medium mb-1">MCP SSE 模式</h4>
            <pre className="text-xs bg-muted p-3 rounded-md overflow-x-auto">
{`// 服务地址
http://localhost:8766/sse

// 适用于 Koishi/Chatluna 等支持 SSE 的客户端`}
            </pre>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
