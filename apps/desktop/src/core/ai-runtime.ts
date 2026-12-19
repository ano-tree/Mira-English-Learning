import { ServiceError } from "../../../../packages/plugin/src/core/service.ts"
import { createAiAdapter, toAiErrorInfo } from "./ai-adapter.ts"
import type { LocalDatabase } from "./db.ts"
import type { Logger } from "./logger.ts"
import { getModelSettingsState } from "./providers.ts"
import type { SecretStore } from "./secrets.ts"

export interface AiRuntimeDeps {
  database: LocalDatabase
  secretStore: SecretStore
  sessionId: string
  timeoutMs?: number
  maxTokens?: number
  logger?: Logger
}

/**
 * Generates text with the user's default model (Settings -> Model settings) and the saved
 * OS-encrypted API key. Configuration problems are reported as ServiceError(400) and provider
 * failures as ServiceError(502) so the bridge never returns 401/403 (which the extension reserves
 * for bridge-token authorization errors).
 */
export async function generateWithDefaultModel(deps: AiRuntimeDeps, prompt: string): Promise<string> {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new ServiceError("AI_EMPTY_PROMPT", "AI prompt is empty.", 400)
  }
  const state = await deps.database.read((db) => getModelSettingsState(db))
  if (!state.defaultModel) {
    throw new ServiceError(
      "AI_NOT_CONFIGURED",
      "尚未设置默认模型，请在 English Learning 的 设置 → 模型设置 中添加供应商并选择默认模型。",
      400,
    )
  }
  if (!state.defaultModelValid) {
    throw new ServiceError(
      "AI_NOT_CONFIGURED",
      "默认模型不可用（供应商或模型可能已停用/删除），请在 设置 → 模型设置 重新选择默认模型。",
      400,
    )
  }
  const provider = state.providers.find((entry) => entry.id === state.defaultModel?.providerId)
  const model = provider?.models.find((entry) => entry.modelId === state.defaultModel?.modelId)
  if (!provider || !model || !provider.enabled || !model.enabled) {
    throw new ServiceError(
      "AI_NOT_CONFIGURED",
      "默认模型不可用，请在 设置 → 模型设置 重新选择默认模型。",
      400,
    )
  }

  let apiKey: string | undefined
  try {
    apiKey = await deps.secretStore.get(provider.id)
  } catch {
    throw new ServiceError(
      "AI_KEY_UNAVAILABLE",
      `无法读取供应商「${provider.name}」已保存的 API Key，请在 设置 → 模型设置 重新填写。`,
      500,
    )
  }
  if (!apiKey) {
    throw new ServiceError(
      "AI_KEY_MISSING",
      `供应商「${provider.name}」尚未配置 API Key，请在 设置 → 模型设置 中填写并测试连接。`,
      400,
    )
  }

  const extraHeaders =
    provider.presetKey === "opencode-go" ? { "x-opencode-session": `el-${deps.sessionId}` } : undefined
  const maxTokens = deps.maxTokens ?? 2048
  try {
    const adapter = createAiAdapter({
      baseUrl: provider.baseUrl,
      apiFormat: provider.apiFormat,
      authStyle: provider.authStyle,
      apiKey,
      model: model.modelId,
      extraHeaders,
      timeoutMs: deps.timeoutMs ?? 90_000,
      maxTokens,
    })
    const result = await adapter.generateText(prompt, { maxTokens })
    deps.logger?.info("ai generate ok", {
      providerId: provider.id,
      model: model.modelId,
      ms: result.ms,
      attempts: result.attempts,
      chars: result.text.length,
    })
    return result.text
  } catch (error) {
    const info = toAiErrorInfo(error, apiKey)
    deps.logger?.warn("ai generate failed", {
      providerId: provider.id,
      model: model.modelId,
      code: info.code,
      status: info.status,
      attempts: info.attempts,
    })
    throw new ServiceError(`AI_${info.code}`, `AI 请求失败：${info.message}`, 502)
  }
}
