export interface MCPTool {
  name: string
  description: string
  inputSchema: {
    type: string
    properties: Record<string, any>
    required?: string[]
  }
}

export interface MCPToolCategory {
  name: string
  icon: string
  tools: MCPTool[]
}
