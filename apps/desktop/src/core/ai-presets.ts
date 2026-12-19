export type ApiFormat = "openai" | "anthropic"
export type AuthStyle = "bearer" | "x-api-key" | "both"

export interface PresetModel {
  modelId: string
  tags: string[]
}

export interface ProviderPreset {
  key: string
  name: string
  description: string
  baseUrl: string
  apiFormat: ApiFormat
  authStyle: AuthStyle
  keyUrl?: string
  formatBaseUrls?: Partial<Record<ApiFormat, string>>
  suggestedModels: PresetModel[]
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    key: "opencode-go",
    name: "OpenCode Go",
    description: "默认推荐 · OpenAI Chat Completions（可切换 Anthropic Messages）",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiFormat: "openai",
    authStyle: "bearer",
    keyUrl: "https://console.opencode.ai/",
    formatBaseUrls: {
      openai: "https://opencode.ai/inference/go/openai/v1",
      anthropic: "https://opencode.ai/inference/go/anthropic",
    },
    suggestedModels: [
      { modelId: "deepseek-v4.1-flash", tags: [] },
      { modelId: "deepseek-v4-pro", tags: ["1M"] },
      { modelId: "glm-5.3", tags: [] },
      { modelId: "kimi-k3", tags: [] },
    ],
  },
  {
    key: "deepseek",
    name: "DeepSeek",
    description: "Anthropic Messages 模板 · 地址与模型可编辑",
    baseUrl: "https://api.deepseek.com/anthropic",
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    keyUrl: "https://platform.deepseek.com/api_keys",
    suggestedModels: [
      { modelId: "deepseek-flash", tags: ["1M", "视觉"] },
      { modelId: "deepseek-v4-pro", tags: ["1M"] },
    ],
  },
  {
    key: "kimi",
    name: "Kimi / Kimi Code",
    description: "Anthropic Messages 模板 · 地址与模型可编辑",
    baseUrl: "https://api.moonshot.cn/anthropic",
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    keyUrl: "https://platform.moonshot.cn/console/api-keys",
    suggestedModels: [{ modelId: "kimi-k2.5", tags: [] }],
  },
  {
    key: "minimax",
    name: "MiniMax",
    description: "Anthropic Messages 模板 · 地址与模型可编辑",
    baseUrl: "https://api.minimaxi.com/anthropic",
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    keyUrl: "https://platform.minimaxi.com/",
    suggestedModels: [{ modelId: "minimax-m3", tags: [] }],
  },
  {
    key: "bailian",
    name: "阿里云百炼",
    description: "Anthropic Messages 模板 · 地址与模型可编辑",
    baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic",
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    keyUrl: "https://bailian.console.aliyun.com/",
    suggestedModels: [{ modelId: "qwen3-max", tags: [] }],
  },
  {
    key: "zhipu",
    name: "智谱 BigModel",
    description: "Anthropic Messages 模板 · 地址与模型可编辑",
    baseUrl: "https://open.bigmodel.cn/api/anthropic",
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    suggestedModels: [{ modelId: "glm-5.3", tags: [] }],
  },
]

export function findProviderPreset(key: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.key === key)
}

export function apiFormatLabel(format: ApiFormat): string {
  return format === "anthropic" ? "Anthropic Messages (/v1/messages)" : "OpenAI Chat Completions (/chat/completions)"
}

export function requestEndpointPreview(baseUrl: string, format: ApiFormat): string {
  const base = String(baseUrl ?? "").trim().replace(/\/+$/, "")
  if (!base) return ""
  return format === "anthropic" ? `${base}/v1/messages` : `${base}/chat/completions`
}
