import { APP_VERSION } from "./paths.ts"
import type { ApiFormat, AuthStyle } from "./ai-presets.ts"

export class AiAdapterError extends Error {
  readonly code: string
  readonly status?: number
  readonly attempts?: number

  constructor(code: string, message: string, status?: number, attempts?: number) {
    super(message)
    this.name = "AiAdapterError"
    this.code = code
    this.status = status
    this.attempts = attempts
  }
}

export interface AiErrorInfo {
  code: string
  message: string
  status?: number
  attempts?: number
}

export interface AiAdapterConfig {
  baseUrl: string
  apiFormat: ApiFormat
  authStyle?: AuthStyle
  apiKey: string
  model: string
  extraHeaders?: Record<string, string>
  timeoutMs?: number
  maxTokens?: number
  userAgent?: string
}

export interface AiGenerationResult {
  text: string
  model?: string
  usage?: unknown
  ms: number
  status: number
  endpoint: string
  attempts: number
}

export interface AiJsonResult extends AiGenerationResult {
  data: unknown
}

export interface AiAdapter {
  endpoint: string
  generateText(prompt: string, options?: { maxTokens?: number }): Promise<AiGenerationResult>
  generateJson(prompt: string, options?: { maxTokens?: number }): Promise<AiJsonResult>
  listModels(): Promise<{ models: Array<{ id: string }>; ms: number; status: number; attempts: number }>
}

const MAX_NETWORK_ATTEMPTS = 2
const NETWORK_RETRY_DELAY_MS = 350

const ERROR_MESSAGES: Record<string, string> = {
  AUTH: "API Key 无效或已过期（401 鉴权失败），请检查后重试。",
  FORBIDDEN: "没有权限访问该模型或接口（403），请检查 Key 权限与模型权限。",
  RATE_LIMIT: "请求过于频繁或额度不足（429），请稍后重试或检查用量。",
  MODEL_NOT_FOUND: "模型不存在或不可用，请检查模型 ID。",
  NOT_FOUND: "接口地址不存在或方法不被允许（404/405），请检查 Base URL 与 API 格式是否匹配。",
  TIMEOUT: "请求超时，请检查网络或稍后重试。",
  NETWORK: "网络连接失败，请检查 Base URL 与网络。",
  INVALID_URL: "Base URL 无效，必须是以 http:// 或 https:// 开头的地址。",
  BAD_RESPONSE: "供应商返回了无法识别的响应，请检查 API 格式与地址。",
  BAD_JSON: "模型输出不是有效 JSON。",
  SERVER: "供应商服务暂时出错（5xx），请稍后重试。",
  BAD_REQUEST: "请求被拒绝（400/其它），请检查地址、格式与模型。",
  MISSING_KEY: "尚未配置 API Key。",
  MISSING_MODEL: "尚未配置可用模型，请先添加并启用至少一个模型。",
  INVALID_FORMAT: "不支持的 API 格式。",
  UNSUPPORTED: "当前接口格式不支持该操作。",
  NO_MODEL: "请先添加并启用至少一个模型，再测试连接。",
}

export function errorMessageForCode(code: string): string {
  return ERROR_MESSAGES[code] ?? "请求失败，请稍后重试。"
}

export function toAiErrorInfo(error: unknown, apiKey = ""): AiErrorInfo {
  if (error instanceof AiAdapterError) {
    return {
      code: error.code,
      message: apiKey ? error.message.split(apiKey).join("[REDACTED]") : error.message,
      status: error.status,
      attempts: error.attempts,
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: "UNKNOWN", message: apiKey ? message.split(apiKey).join("[REDACTED]") : message }
}

export function normalizeBaseUrl(baseUrl: string): string {
  const raw = String(baseUrl ?? "").trim().replace(/\/+$/, "")
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new AiAdapterError("INVALID_URL", ERROR_MESSAGES.INVALID_URL)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AiAdapterError("INVALID_URL", ERROR_MESSAGES.INVALID_URL)
  }
  return raw
}

export function buildEndpoint(baseUrl: string, apiFormat: ApiFormat): string {
  const base = normalizeBaseUrl(baseUrl)
  if (apiFormat === "anthropic") return `${base}/v1/messages`
  if (apiFormat === "openai") return `${base}/chat/completions`
  throw new AiAdapterError("INVALID_FORMAT", ERROR_MESSAGES.INVALID_FORMAT)
}

function buildHeaders(config: AiAdapterConfig, contentType: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": config.userAgent ?? `EnglishLearning/${APP_VERSION}`,
    ...config.extraHeaders,
  }
  if (contentType) headers["Content-Type"] = contentType
  const style: AuthStyle = config.authStyle ?? (config.apiFormat === "anthropic" ? "x-api-key" : "bearer")
  if (config.apiFormat === "openai") {
    headers.Authorization = `Bearer ${config.apiKey}`
    return headers
  }
  headers["anthropic-version"] = "2023-06-01"
  if (style === "bearer" || style === "both") headers.Authorization = `Bearer ${config.apiKey}`
  if (style === "x-api-key" || style === "both") headers["x-api-key"] = config.apiKey
  return headers
}

function classifyHttpError(status: number, bodyText: string, apiKey: string): AiAdapterError {
  let message = String(bodyText ?? "")
  try {
    const json = JSON.parse(bodyText)
    message = json?.error?.message || json?.message || message
  } catch {
    // keep raw preview
  }
  message = String(message).split(apiKey).join("[REDACTED]").slice(0, 300)
  if (status === 401) return new AiAdapterError("AUTH", `${ERROR_MESSAGES.AUTH} ${message}`.trim(), status)
  if (status === 403) return new AiAdapterError("FORBIDDEN", `${ERROR_MESSAGES.FORBIDDEN} ${message}`.trim(), status)
  if (status === 429) return new AiAdapterError("RATE_LIMIT", `${ERROR_MESSAGES.RATE_LIMIT} ${message}`.trim(), status)
  if ((status === 404 || status === 400) && /model/i.test(message) && /(not found|not exist|does not exist|unknown|不存在|未找到)/i.test(message)) {
    return new AiAdapterError("MODEL_NOT_FOUND", `${ERROR_MESSAGES.MODEL_NOT_FOUND} ${message}`.trim(), status)
  }
  if (status === 404 || status === 405) return new AiAdapterError("NOT_FOUND", `${ERROR_MESSAGES.NOT_FOUND} ${message}`.trim(), status)
  if (status >= 500) return new AiAdapterError("SERVER", `${ERROR_MESSAGES.SERVER} ${message}`.trim(), status)
  return new AiAdapterError("BAD_REQUEST", `${ERROR_MESSAGES.BAD_REQUEST} ${message}`.trim(), status)
}

export function parseJsonLoose(text: string): unknown {
  const trimmed = String(text ?? "").trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim())
      } catch {
        // fall through
      }
    }
    throw new AiAdapterError("BAD_JSON", ERROR_MESSAGES.BAD_JSON)
  }
}

export function createAiAdapter(config: AiAdapterConfig): AiAdapter {
  if (!config.apiFormat || (config.apiFormat !== "openai" && config.apiFormat !== "anthropic")) {
    throw new AiAdapterError("INVALID_FORMAT", ERROR_MESSAGES.INVALID_FORMAT)
  }
  if (!config.apiKey) throw new AiAdapterError("MISSING_KEY", ERROR_MESSAGES.MISSING_KEY)
  if (!config.model) throw new AiAdapterError("MISSING_MODEL", ERROR_MESSAGES.MISSING_MODEL)
  const endpoint = buildEndpoint(config.baseUrl, config.apiFormat)
  const timeoutMs = config.timeoutMs ?? 90_000
  const defaultMaxTokens = config.maxTokens ?? 256
  const apiKey = config.apiKey

  async function requestJson(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ): Promise<{ response: Response; json: Record<string, unknown>; ms: number; attempts: number }> {
    const started = performance.now()
    let response: Response | undefined
    let text = ""
    let attempts = 0
    for (let attempt = 1; attempt <= MAX_NETWORK_ATTEMPTS; attempt += 1) {
      attempts = attempt
      try {
        response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
        text = await response.text()
        break
      } catch (error) {
        const name = (error as { name?: string })?.name || ""
        if (name === "TimeoutError" || name === "AbortError") {
          throw new AiAdapterError("TIMEOUT", ERROR_MESSAGES.TIMEOUT, undefined, attempt)
        }
        const message = String((error as { message?: string })?.message || error).split(apiKey).join("[REDACTED]")
        const cause = (error as { cause?: { code?: unknown; name?: unknown } } | undefined)?.cause
        const causeCode =
          typeof cause?.code === "string" ? cause.code : typeof cause?.name === "string" ? cause.name : ""
        const causeHint = causeCode ? `（${causeCode}）` : ""
        const retrySuffix = attempt > 1 ? `（已自动重试 ${attempt - 1} 次）` : ""
        const networkError = new AiAdapterError(
          "NETWORK",
          `${ERROR_MESSAGES.NETWORK}${causeHint} ${message}${retrySuffix}`.trim(),
          undefined,
          attempt,
        )
        if (attempt < MAX_NETWORK_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_DELAY_MS))
          continue
        }
        throw networkError
      }
    }
    if (!response) throw new AiAdapterError("NETWORK", ERROR_MESSAGES.NETWORK, undefined, attempts)
    if (!response.ok) throw classifyHttpError(response.status, text, apiKey)
    let json: Record<string, unknown>
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not object")
      json = parsed as Record<string, unknown>
    } catch {
      throw new AiAdapterError("BAD_RESPONSE", ERROR_MESSAGES.BAD_RESPONSE, response.status)
    }
    return { response, json, ms: Number((performance.now() - started).toFixed(1)), attempts }
  }

  async function generateText(prompt: string, options: { maxTokens?: number } = {}): Promise<AiGenerationResult> {
    const maxTokens = options.maxTokens ?? defaultMaxTokens
    let body: Record<string, unknown>
    if (config.apiFormat === "openai") {
      body = {
        model: config.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: maxTokens,
        stream: false,
      }
    } else {
      body = {
        model: config.model,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
      }
    }
    const headers = buildHeaders(config, "application/json")
    const { response, json, ms, attempts } = await requestJson(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
    let text = ""
    if (config.apiFormat === "openai") {
      const choices = json.choices as Array<{ message?: { content?: unknown } }> | undefined
      const content = choices?.[0]?.message?.content
      if (typeof content !== "string") throw new AiAdapterError("BAD_RESPONSE", ERROR_MESSAGES.BAD_RESPONSE, response.status)
      text = content
    } else {
      const blocks = json.content as Array<{ type?: string; text?: unknown }> | undefined
      if (!Array.isArray(blocks)) throw new AiAdapterError("BAD_RESPONSE", ERROR_MESSAGES.BAD_RESPONSE, response.status)
      text = blocks
        .filter((block) => block?.type === "text" && typeof block.text === "string")
        .map((block) => String(block.text))
        .join("")
      if (!text && blocks.length > 0) throw new AiAdapterError("BAD_RESPONSE", ERROR_MESSAGES.BAD_RESPONSE, response.status)
    }
    return {
      text,
      model: typeof json.model === "string" ? json.model : undefined,
      usage: json.usage,
      ms,
      status: response.status,
      endpoint,
      attempts,
    }
  }

  async function generateJson(prompt: string, options: { maxTokens?: number } = {}): Promise<AiJsonResult> {
    const result = await generateText(prompt, options)
    return { ...result, data: parseJsonLoose(result.text) }
  }

  async function listModels(): Promise<{ models: Array<{ id: string }>; ms: number; status: number; attempts: number }> {
    if (config.apiFormat !== "openai") throw new AiAdapterError("UNSUPPORTED", "当前 API 格式不支持自动获取模型列表。")
    const base = normalizeBaseUrl(config.baseUrl)
    const url = `${base}/models`
    const headers = buildHeaders(config, "")
    const { response, json, ms, attempts } = await requestJson(url, { method: "GET", headers })
    const raw = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : Array.isArray(json) ? json : []
    const models = raw
      .map((item) => (typeof item === "string" ? item : (item as { id?: unknown; name?: unknown })?.id ?? (item as { name?: unknown })?.name))
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .map((id) => ({ id }))
    return { models, ms, status: response.status, attempts }
  }

  return { endpoint, generateText, generateJson, listModels }
}

export interface TestConnectionOptions {
  baseUrl: string
  apiFormat: ApiFormat
  authStyle?: AuthStyle
  apiKey: string
  model?: string
  extraHeaders?: Record<string, string>
  timeoutMs?: number
  userAgent?: string
}

export interface TestConnectionResult {
  ok: boolean
  ms: number
  endpoint: string
  model?: string
  sample?: string
  modelCount?: number
  attempts?: number
  error?: AiErrorInfo
}

export async function testProviderConnection(options: TestConnectionOptions): Promise<TestConnectionResult> {
  const started = performance.now()
  let endpoint = ""
  try {
    endpoint = buildEndpoint(options.baseUrl, options.apiFormat)
  } catch (error) {
    return {
      ok: false,
      ms: 0,
      endpoint: "",
      error: toAiErrorInfo(error, options.apiKey),
    }
  }
  if (!options.apiKey) {
    return {
      ok: false,
      ms: 0,
      endpoint,
      error: { code: "MISSING_KEY", message: errorMessageForCode("MISSING_KEY") },
    }
  }
  const model = options.model?.trim()
  if (model) {
    try {
      const adapter = createAiAdapter({
        baseUrl: options.baseUrl,
        apiFormat: options.apiFormat,
        authStyle: options.authStyle,
        apiKey: options.apiKey,
        model,
        extraHeaders: options.extraHeaders,
        timeoutMs: options.timeoutMs ?? 60_000,
        userAgent: options.userAgent,
      })
      const result = await adapter.generateText("Reply with exactly: OK", { maxTokens: 16 })
      return {
        ok: true,
        ms: Number((performance.now() - started).toFixed(1)),
        endpoint,
        model: result.model || model,
        sample: result.text.slice(0, 80),
        attempts: result.attempts,
      }
    } catch (error) {
      const info = toAiErrorInfo(error, options.apiKey)
      return {
        ok: false,
        ms: Number((performance.now() - started).toFixed(1)),
        endpoint,
        model,
        attempts: info.attempts,
        error: info,
      }
    }
  }
  if (options.apiFormat === "openai") {
    try {
      const adapter = createAiAdapter({
        baseUrl: options.baseUrl,
        apiFormat: options.apiFormat,
        authStyle: options.authStyle,
        apiKey: options.apiKey,
        model: "models",
        extraHeaders: options.extraHeaders,
        timeoutMs: options.timeoutMs ?? 60_000,
        userAgent: options.userAgent,
      })
      const result = await adapter.listModels()
      return {
        ok: true,
        ms: Number((performance.now() - started).toFixed(1)),
        endpoint: `${normalizeBaseUrl(options.baseUrl)}/models`,
        modelCount: result.models.length,
        attempts: result.attempts,
      }
    } catch (error) {
      const info = toAiErrorInfo(error, options.apiKey)
      return {
        ok: false,
        ms: Number((performance.now() - started).toFixed(1)),
        endpoint: `${options.baseUrl.replace(/\/+$/, "")}/models`,
        attempts: info.attempts,
        error: info,
      }
    }
  }
  return {
    ok: false,
    ms: Number((performance.now() - started).toFixed(1)),
    endpoint,
    error: { code: "NO_MODEL", message: errorMessageForCode("NO_MODEL") },
  }
}
