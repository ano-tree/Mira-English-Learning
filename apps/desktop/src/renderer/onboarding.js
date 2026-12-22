const STEPS = ["welcome", "ai", "dictionary", "trial", "done"]
const STEP_LABELS = {
  welcome: "欢迎",
  ai: "连接 AI",
  dictionary: "本地词典",
  trial: "试一次",
  done: "完成",
}
const RECOMMENDED_PRESET_KEY = "deepseek"
const ICON_EYE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.2 9.5-6.2S21.5 12 21.5 12s-3.5 6.2-9.5 6.2S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.7"/></svg>`

function emptyTrial() {
  return { input: "", busy: false, result: null, error: null, source: null, mode: null }
}

export function createOnboarding(ctx) {
  const { api, state, $, escapeHtml, formatNumber, toast, showPage, openSettingsTab } = ctx

  const ob = {
    mode: "auto",
    returnTarget: "history",
    view: "step",
    extensionReturn: "done",
    state: null,
    summary: null,
    classification: null,
    step: "welcome",
    stepOverride: null,
    loading: false,
    error: "",
    viewToken: 0,
    currentRender: Promise.resolve(),
    ai: {
      models: null,
      modelsError: "",
      selectionInitialized: false,
      selectedPresetKey: RECOMMENDED_PRESET_KEY,
      showOthers: false,
      keyDraft: "",
      keyVisible: false,
      status: "",
      statusKind: "",
      busy: false,
      showModelSettings: false,
    },
    dict: {
      report: null,
      busy: false,
      status: "",
      statusKind: "",
      addedThisRun: false,
    },
    trial: emptyTrial(),
    done: { busy: false, status: "", statusKind: "" },
    extension: { loading: false, error: "", data: null, busy: false },
    guide: {
      token: 0,
      loading: false,
      error: "",
      stateRes: null,
      browsers: null,
      browsersError: "",
    },
  }

  /* ---------------- helpers ---------------- */

  function firstLetter(name) {
    const text = String(name ?? "").trim()
    return text ? Array.from(text)[0].toUpperCase() : "?"
  }

  function statusHtml(id, message, kind) {
    return `<p class="ob-status${kind ? ` is-${kind}` : ""}" id="${id}" role="status">${escapeHtml(message || "")}</p>`
  }

  function setBody(html) {
    const body = document.getElementById("ob-body")
    if (body) body.innerHTML = html
  }

  function setHeader() {
    const progress = document.getElementById("ob-progress")
    const exit = document.getElementById("ob-exit-btn")
    if (exit) exit.textContent = ob.mode === "replay" ? "关闭向导" : "稍后继续"
    if (!progress) return
    if (ob.view === "extension") {
      progress.hidden = true
      progress.innerHTML = ""
      return
    }
    progress.hidden = false
    const currentIndex = Math.max(0, STEPS.indexOf(ob.step))
    progress.innerHTML = STEPS.map((step, index) => {
      const cls = index === currentIndex ? " is-current" : index < currentIndex ? " is-done" : ""
      return `<span class="ob-progress-step${cls}"><i>${index + 1}</i><span>${STEP_LABELS[step]}</span></span>`
    }).join("")
  }

  function clearTransientSecrets() {
    ob.ai.keyDraft = ""
    ob.ai.keyVisible = false
    ob.ai.status = ""
    ob.ai.statusKind = ""
    ob.ai.busy = false
    ob.ai.showModelSettings = false
    ob.ai.showOthers = false
    ob.dict.busy = false
    ob.dict.status = ""
    ob.dict.statusKind = ""
    ob.dict.addedThisRun = false
    ob.trial = emptyTrial()
    ob.done.busy = false
    ob.done.status = ""
    ob.done.statusKind = ""
    ob.extension.busy = false
    ob.extension.error = ""
    ob.error = ""
  }

  function updateReturnBar() {
    const bar = document.getElementById("ob-return-bar")
    if (!bar) return
    const onboardingActive = state.currentPage === "onboarding"
    const show = !onboardingActive && ob.state?.status === "in_progress"
    bar.hidden = !show
  }

  function loadState(replay) {
    return api.onboardingGetState({ replay: Boolean(replay) })
  }

  async function persistUpdate(patch) {
    if (ob.mode === "replay") return { ok: true, state: ob.state, replay: true }
    try {
      const result = await api.onboardingUpdate(patch)
      if (result?.ok && result.state) {
        ob.state = result.state
        return result
      }
      if (result && result.ok === false) toast(result.message || "进度暂未保存，请稍后重试")
      return result || { ok: false }
    } catch {
      toast("进度暂未保存，请稍后重试")
      return { ok: false }
    }
  }

  function updateExtensionStatus(message, kind) {
    for (const el of document.querySelectorAll(".ob-ext-status")) {
      el.textContent = message || ""
      el.classList.remove("is-error", "is-ok")
      if (kind) el.classList.add(`is-${kind}`)
    }
  }

  /* ---------------- boot / page lifecycle ---------------- */

  function setBootstrap(onboardingInfo) {
    if (onboardingInfo?.state) {
      ob.state = onboardingInfo.state
      ob.classification = onboardingInfo.classification || null
    }
  }

  function onPageChanged(page) {
    if (page !== "onboarding") updateReturnBar()
    else {
      const bar = document.getElementById("ob-return-bar")
      if (bar) bar.hidden = true
    }
  }

  function onLeave() {
    clearTransientSecrets()
    ob.view = "step"
    updateReturnBar()
  }

  function onShowPage() {
    const token = ++ob.viewToken
    setHeader()
    if (ob.view === "extension") {
      ob.currentRender = (async () => {
        await loadExtensionGuide(token)
      })()
      return ob.currentRender
    }
    ob.currentRender = (async () => {
      ob.loading = true
      ob.error = ""
      renderLoading("正在读取向导状态…")
      try {
        const result = await loadState(ob.mode === "replay")
        if (token !== ob.viewToken) return
        if (!result?.ok || !result.state) throw new Error(result?.message || "读取向导状态失败。")
        ob.state = result.state
        ob.summary = result.summary || null
        ob.classification = result.classification || null
        if (result.mode === "replay") ob.mode = "replay"
        ob.step = result.state.step || "welcome"
        if (ob.stepOverride) {
          ob.step = ob.stepOverride
          ob.stepOverride = null
        }
        if (!STEPS.includes(ob.step)) ob.step = "welcome"
        updateReturnBar()
        await enterStep(ob.step, token)
      } catch (error) {
        if (token !== ob.viewToken) return
        ob.error = error instanceof Error ? error.message : "读取向导状态失败。"
        renderError(ob.error)
      } finally {
        if (token === ob.viewToken) ob.loading = false
      }
    })()
    return ob.currentRender
  }

  function open(options = {}) {
    const { replay = false, returnTarget = "history", view = "step", step = null, extensionReturn = "done" } = options
    ob.mode = replay ? "replay" : "auto"
    ob.returnTarget = returnTarget === "settings" ? "settings" : returnTarget === "goal" ? "goal" : "history"
    ob.view = view === "extension" ? "extension" : "step"
    ob.extensionReturn = extensionReturn === "done" ? "done" : extensionReturn
    ob.stepOverride = STEPS.includes(step) ? step : null
    clearTransientSecrets()
    ob.ai.selectionInitialized = false
    ob.trial = emptyTrial()
    ob.dict.report = null
    ob.extension.data = null
    ob.ai.models = null
    ob.ai.modelsError = ""
    showPage("onboarding")
    return ob.currentRender || Promise.resolve()
  }

  function exitWizard(options = {}) {
    clearTransientSecrets()
    if (options.toHistory) {
      showPage("history")
      updateReturnBar()
      return
    }
    const target = ob.returnTarget
    if (ob.mode === "replay" || target === "settings") {
      openSettingsTab("guide")
    } else if (target === "goal") {
      showPage("goal")
    } else {
      showPage("history")
    }
    updateReturnBar()
  }

  /* ---------------- step navigation / rendering ---------------- */

  async function goStep(next, patch = {}) {
    if (!STEPS.includes(next)) next = "welcome"
    const previous = ob.step
    if (previous === "ai" && next !== "ai") {
      ob.ai.keyDraft = ""
      ob.ai.keyVisible = false
      ob.ai.status = ""
      ob.ai.statusKind = ""
      ob.ai.busy = false
      ob.ai.showModelSettings = false
      ob.ai.showOthers = false
      ob.ai.selectionInitialized = false
    }
    if (previous === "trial" && next !== "trial") ob.trial = emptyTrial()
    if (previous === "dictionary" && next !== "dictionary") {
      ob.dict.status = ""
      ob.dict.statusKind = ""
      ob.dict.busy = false
      ob.dict.addedThisRun = false
    }
    ob.step = next
    if (ob.mode !== "replay") {
      await persistUpdate({ step: next, ...patch })
    }
    const token = ++ob.viewToken
    setHeader()
    await enterStep(next, token)
  }

  async function enterStep(step, token) {
    if (step === "welcome") {
      renderWelcome()
      return
    }
    if (step === "ai") {
      renderLoading("正在读取 AI 服务配置…")
      try {
        const models = await api.modelsState()
        if (token !== ob.viewToken) return
        if (models && Array.isArray(models.presets) && models.presets.length > 0) {
          ob.ai.models = models
          ob.ai.modelsError = ""
        } else {
          ob.ai.models = null
          ob.ai.modelsError = "读取 AI 服务配置失败。"
        }
      } catch {
        if (token !== ob.viewToken) return
        ob.ai.models = null
        ob.ai.modelsError = "读取 AI 服务配置失败。"
      }
      if (token !== ob.viewToken) return
      initAiSelection()
      renderAi()
      return
    }
    if (step === "dictionary") {
      renderLoading("正在读取本地词典…")
      ob.dict.report = null
      ob.dict.status = ""
      ob.dict.statusKind = ""
      ob.dict.addedThisRun = false
      ob.dict.busy = false
      try {
        const report = await api.dictionaryGet()
        if (token !== ob.viewToken) return
        if (report) ob.dict.report = report
      } catch {
        // Dictionary status is optional here; the user can still skip or retry by re-entering.
      }
      if (token !== ob.viewToken) return
      renderDictionary()
      return
    }
    if (step === "trial") {
      ob.trial = emptyTrial()
      renderTrial()
      return
    }
    if (step === "done") {
      renderLoading("正在整理配置状态…")
      try {
        const result = await loadState(ob.mode === "replay")
        if (token !== ob.viewToken) return
        if (result?.ok && result.state) {
          ob.state = result.state
          if (result.summary) ob.summary = result.summary
          if (result.mode === "replay") ob.mode = "replay"
        }
      } catch {
        // Keep the previous summary if refreshing fails.
      }
      if (token !== ob.viewToken) return
      ob.done.busy = false
      ob.done.status = ""
      ob.done.statusKind = ""
      renderDone()
      return
    }
    renderWelcome()
  }

  function renderLoading(message) {
    setHeader()
    setBody(`<div class="ob-card"><p class="ob-loading" role="status">${escapeHtml(message)}</p></div>`)
  }

  function renderError(message) {
    setHeader()
    const exitLabel = ob.mode === "replay" ? "关闭向导" : "稍后继续"
    setBody(`
      <div class="ob-card">
        <div class="ob-error-box" role="alert">
          <b>暂时无法打开向导</b>
          <p>${escapeHtml(message || "请稍后重试。")}</p>
        </div>
        <div class="ob-actions">
          <button class="btn primary" type="button" data-ob-action="retry">重试</button>
          <button class="btn ghost" type="button" data-ob-action="exit">${exitLabel}</button>
        </div>
      </div>
    `)
  }

  function renderWelcome() {
    setHeader()
    setBody(`
      <div class="ob-card ob-welcome">
        <h2 class="ob-title">欢迎使用 Mira</h2>
        <p class="ob-lead">在网页上划选英文，就能查词、翻译和讲解；结果自动保存到 History，再把查过的词变成学习卡片，每天复习巩固。</p>
        <ul class="ob-points">
          <li><b>网页划词</b><span>查词、翻译、讲解，也可以继续追问 AI</span></li>
          <li><b>自动保存 History</b><span>查过的单词、短语和句子都会留在本机</span></li>
          <li><b>学习卡片</b><span>把查过的词做成卡片，按遗忘规律复习</span></li>
        </ul>
        <div class="ob-actions">
          <button class="btn primary" type="button" id="ob-start-btn" data-ob-action="start">开始使用</button>
        </div>
      </div>
    `)
  }

  /* ---------------- AI step ---------------- */

  function presetsList() {
    return ob.ai.models?.presets || []
  }

  function providersList() {
    return ob.ai.models?.providers || []
  }

  function recommendedPreset() {
    const presets = presetsList()
    return presets.find((preset) => preset.key === RECOMMENDED_PRESET_KEY) || presets[0] || null
  }

  function selectedPreset() {
    const presets = presetsList()
    return presets.find((preset) => preset.key === ob.ai.selectedPresetKey) || recommendedPreset()
  }

  function findAiProvider(presetKey) {
    const providers = providersList().filter((provider) => provider.presetKey === presetKey)
    if (providers.length === 0) return null
    const savedId = ob.state?.providerId
    return providers.find((provider) => provider.id === savedId) || providers[0]
  }

  function aiSelectionInfo(presetKey) {
    const provider = findAiProvider(presetKey)
    const models = ob.ai.models || {}
    const dm = models.defaultModel
    const keyUnreadable = provider?.keyState === "unreadable"
    const connected = Boolean(
      provider &&
        provider.hasKey &&
        !keyUnreadable &&
        provider.keyState !== "none" &&
        provider.lastTestStatus === "success" &&
        models.defaultModelValid &&
        dm &&
        dm.providerId === provider.id,
    )
    const label = connected && dm && provider ? `${provider.name} · ${dm.modelId}` : ""
    return { provider, connected, label, keyUnreadable }
  }

  function initAiSelection() {
    const presets = presetsList()
    if (presets.length === 0) return
    if (ob.ai.selectionInitialized && presets.some((preset) => preset.key === ob.ai.selectedPresetKey)) return
    const savedId = ob.state?.providerId
    const savedProvider = savedId ? providersList().find((provider) => provider.id === savedId) : null
    const preferred = recommendedPreset()?.key || presets[0].key
    const savedPresetKey =
      savedProvider?.presetKey && presets.some((preset) => preset.key === savedProvider.presetKey)
        ? savedProvider.presetKey
        : null
    ob.ai.selectedPresetKey = savedPresetKey || preferred
    ob.ai.selectionInitialized = true
  }

  function setAiStatus(message, kind) {
    ob.ai.status = message
    ob.ai.statusKind = kind || ""
  }

  function renderAi() {
    setHeader()
    if (ob.ai.modelsError || !ob.ai.models) {
      setBody(`
        <div class="ob-card ob-ai">
          <h2 class="ob-title">连接 AI 服务</h2>
          <div class="ob-error-box" role="alert">
            <b>读取 AI 服务配置失败</b>
            <p>${escapeHtml(ob.ai.modelsError || "请稍后重试。")}</p>
          </div>
          <div class="ob-actions">
            <button class="btn primary" type="button" data-ob-action="ai-reload">重试</button>
            <button class="btn ghost" type="button" data-ob-action="exit">稍后继续</button>
          </div>
        </div>
      `)
      return
    }
    const presets = presetsList()
    const preset = selectedPreset()
    if (!preset) {
      ob.ai.modelsError = "没有可用的 AI 服务预置配置。"
      renderAi()
      return
    }
    const recommended = recommendedPreset()
    const isRecommended = preset.key === recommended?.key
    const { provider, connected, label, keyUnreadable } = aiSelectionInfo(preset.key)
    const busy = ob.ai.busy
    const others = presets.filter((entry) => entry.key !== recommended?.key)
    const statusText =
      ob.ai.status || (connected ? `已连接：${label || preset.name}` : "")
    const statusKind = ob.ai.statusKind || (connected ? "ok" : "")
    const placeholder = connected
      ? "已连接（如需更换 Key，可粘贴新的 Key）"
      : keyUnreadable
        ? "已保存的 Key 无法读取，请重新粘贴"
        : provider?.hasKey
          ? "已保存 Key（可重新粘贴覆盖）"
          : "粘贴 API Key"
    const primaryLabel = busy ? "正在测试连接…" : connected ? "继续" : "测试并继续"
    const primaryAction = connected ? "ai-continue" : "ai-test"
    const serviceCardHtml = `
      <div class="ob-service-card${connected ? " is-connected" : ""}" data-service="${escapeHtml(preset.key)}">
        <span class="ob-service-mark">${escapeHtml(firstLetter(preset.name))}</span>
        <div class="ob-service-copy">
          <b>${escapeHtml(preset.name)}</b>
          <small>${isRecommended ? "默认推荐" : ob.ai.showOthers ? "已选择" : "推荐"}</small>
        </div>
        ${connected ? `<span class="ob-pill is-ok">已连接</span>` : isRecommended ? `<span class="ob-pill is-neutral">推荐</span>` : ""}
      </div>
    `
    const othersHtml = ob.ai.showOthers
      ? `
        <div class="ob-other-services" id="ob-ai-others" role="group" aria-label="其他 AI 服务">
          ${others
            .map(
              (entry) => `
                <button class="ob-service-option${entry.key === preset.key ? " is-selected" : ""}" type="button" data-ob-action="ai-select" data-preset-key="${escapeHtml(entry.key)}">
                  <span class="ob-service-mark small">${escapeHtml(firstLetter(entry.name))}</span>
                  <span>${escapeHtml(entry.name)}</span>
                </button>
              `,
            )
            .join("")}
          ${
            !isRecommended && recommended
              ? `<button class="ob-link-btn ob-other-reset" type="button" data-ob-action="ai-select" data-preset-key="${escapeHtml(recommended.key)}">改回推荐的 ${escapeHtml(recommended.name)}</button>`
              : ""
          }
        </div>
      `
      : ""
    setBody(`
      <div class="ob-card ob-ai">
        <h2 class="ob-title">连接 AI 服务</h2>
        <p class="ob-lead">推荐使用 DeepSeek。填入 API Key 后测试连接，成功后即可继续。</p>
        ${serviceCardHtml}
        <button class="ob-link-btn" type="button" data-ob-action="ai-toggle-others">${ob.ai.showOthers ? "收起其他服务" : "使用其他 AI 服务"}</button>
        ${othersHtml}
        <div class="ob-field">
          <div class="ob-field-label-row">
            <label class="ob-field-label" for="ob-ai-key">API Key</label>
            ${preset.keyUrl ? `<button class="ob-link-btn" type="button" data-ob-action="ai-key-url">获取 API Key</button>` : ""}
          </div>
          <div class="ob-key-row">
            <input class="ob-input" id="ob-ai-key" type="${ob.ai.keyVisible ? "text" : "password"}" value="${escapeHtml(ob.ai.keyDraft)}" placeholder="${escapeHtml(placeholder)}" autocomplete="new-password" spellcheck="false" />
            <button class="icon-btn ob-eye-btn" type="button" data-ob-action="ai-toggle-key" aria-label="${ob.ai.keyVisible ? "隐藏 API Key" : "显示 API Key"}">${ICON_EYE}</button>
          </div>
        </div>
        ${statusHtml("ob-ai-status", statusText, statusKind)}
        <div class="ob-actions">
          <button class="btn primary" type="button" id="ob-ai-primary-btn" data-ob-action="${primaryAction}" ${busy ? "disabled" : ""}>${primaryLabel}</button>
          <button class="btn ghost" type="button" data-ob-action="ai-skip" ${busy ? "disabled" : ""}>稍后设置</button>
          ${ob.ai.showModelSettings ? `<button class="btn subtle" type="button" data-ob-action="open-model-settings">打开模型设置</button>` : ""}
        </div>
      </div>
    `)
  }

  async function aiTestAndContinue() {
    if (ob.ai.busy) return
    const preset = selectedPreset()
    if (!preset) return
    const existing = findAiProvider(preset.key)
    const key = String(ob.ai.keyDraft || "").trim()
    if (!key && !(existing?.hasKey)) {
      setAiStatus("请先粘贴 API Key。", "error")
      renderAi()
      document.getElementById("ob-ai-key")?.focus()
      return
    }
    if (key.length > 500) {
      setAiStatus("API Key 过长，请检查是否粘贴完整。", "error")
      renderAi()
      return
    }
    ob.ai.busy = true
    ob.ai.showModelSettings = false
    setAiStatus("正在保存并测试连接…", "busy")
    renderAi()
    let failedMessage = ""
    try {
      let providerId = existing?.id || null
      if (!providerId) {
        const created = await api.providersCreatePreset(preset.key)
        if (!created?.ok || !created.providerId) {
          failedMessage = created?.message || "创建供应商失败。"
        } else {
          providerId = created.providerId
        }
      }
      if (providerId) {
        if (ob.state?.providerId !== providerId) {
          await persistUpdate({ providerId })
        }
        if (key) {
          const saved = await api.providersSaveKey(providerId, key)
          if (!saved?.ok) failedMessage = saved?.message || "保存 API Key 失败。"
          else ob.ai.keyDraft = ""
        }
        if (!failedMessage) {
          const tested = await api.providersTestConnection(providerId)
          if (!tested?.ok) {
            failedMessage = tested?.message || "连接失败，请检查 API Key 和网络后重试。"
            ob.ai.showModelSettings = [
              "MODEL_NOT_FOUND",
              "NO_MODEL",
              "MISSING_MODEL",
              "BAD_RESPONSE",
              "INVALID_URL",
              "INVALID_FORMAT",
              "NOT_FOUND",
            ].includes(tested?.code)
          } else {
            let fresh = null
            try {
              fresh = await api.modelsState()
            } catch {
              fresh = null
            }
            if (fresh && Array.isArray(fresh.presets)) ob.ai.models = fresh
            let models = ob.ai.models
            if (!models?.defaultModelValid || !models?.defaultModel) {
              const provider = providersList().find((entry) => entry.id === providerId)
              const model = provider?.models?.find((entry) => entry.enabled) || provider?.models?.[0]
              if (!model) {
                failedMessage = "该供应商没有可用模型，请打开模型设置添加模型。"
                ob.ai.showModelSettings = true
              } else {
                const selected = await api.setDefaultModel({ providerId, modelId: model.modelId })
                if (!selected?.ok) {
                  failedMessage = selected?.message || "设置默认模型失败，请打开模型设置重试。"
                  ob.ai.showModelSettings = true
                } else {
                  try {
                    const latest = await api.modelsState()
                    if (latest && Array.isArray(latest.presets)) ob.ai.models = latest
                  } catch {
                    ob.ai.models = { ...(models || {}), ...(selected.state || {}) }
                  }
                }
              }
            }
            if (!failedMessage) {
              setAiStatus("连接成功。", "ok")
              ob.ai.busy = false
              if (ob.step === "ai" && ob.view === "step") {
                await goStep("dictionary", { skipped: { ai: false }, providerId })
              }
              return
            }
          }
        }
      }
    } catch {
      failedMessage = "测试连接失败，请检查网络后重试。"
    }
    ob.ai.busy = false
    if (failedMessage) setAiStatus(failedMessage, "error")
    if (ob.step === "ai" && ob.view === "step") {
      try {
        const fresh = await api.modelsState()
        if (fresh && Array.isArray(fresh.presets)) ob.ai.models = fresh
      } catch {
        // keep previous models view
      }
      renderAi()
    }
  }

  async function aiContinue() {
    if (ob.ai.busy) return
    const preset = selectedPreset()
    if (!preset) return
    const key = String(ob.ai.keyDraft || "").trim()
    if (key) {
      await aiTestAndContinue()
      return
    }
    const { provider, connected } = aiSelectionInfo(preset.key)
    if (!connected || !provider) {
      await aiTestAndContinue()
      return
    }
    ob.ai.busy = true
    setAiStatus("正在准备下一步…", "busy")
    renderAi()
    let failedMessage = ""
    try {
      const models = ob.ai.models
      if (!models?.defaultModelValid || !models?.defaultModel) {
        const model = provider.models?.find((entry) => entry.enabled) || provider.models?.[0]
        if (!model) {
          failedMessage = "该供应商没有可用模型，请打开模型设置添加模型。"
          ob.ai.showModelSettings = true
        } else {
          const selected = await api.setDefaultModel({ providerId: provider.id, modelId: model.modelId })
          if (!selected?.ok) {
            failedMessage = selected?.message || "设置默认模型失败，请打开模型设置重试。"
            ob.ai.showModelSettings = true
          }
        }
      }
    } catch {
      failedMessage = "读取默认模型失败，请打开模型设置重试。"
      ob.ai.showModelSettings = true
    }
    ob.ai.busy = false
    if (!failedMessage) {
      await goStep("dictionary", { skipped: { ai: false }, providerId: provider.id })
      return
    }
    setAiStatus(failedMessage, "error")
    if (ob.step === "ai" && ob.view === "step") renderAi()
  }

  /* ---------------- dictionary step ---------------- */

  function setDictStatus(message, kind) {
    ob.dict.status = message
    ob.dict.statusKind = kind || ""
  }

  function renderDictionary() {
    setHeader()
    const report = ob.dict.report
    const addedReady = (report?.added || []).filter((card) => card.status === "ready")
    const busy = ob.dict.busy
    const addedHtml =
      addedReady.length > 0
        ? `
          <div class="ob-dict-added">
            <b>已添加 ${addedReady.length} 本词典</b>
            <span>${escapeHtml(addedReady.map((card) => `${card.name}（${formatNumber(card.entries)} 词条）`).join("、"))}</span>
            <span>当前主词典：${escapeHtml(report?.primaryName || "—")}</span>
          </div>
        `
        : ""
    setBody(`
      <div class="ob-card ob-dict">
        <h2 class="ob-title">让查词更快：添加自己的词典（可选）</h2>
        <ul class="ob-points">
          <li><b>查词更快</b><span>本地词典直接返回结果，减少 AI 调用</span></li>
          <li><b>支持格式</b><span>SQLite 和 MDX 词典文件</span></li>
          <li><b>合法来源</b><span>请使用自己合法拥有的词典文件</span></li>
        </ul>
        ${addedHtml}
        ${statusHtml("ob-dict-status", ob.dict.status, ob.dict.statusKind)}
        <div class="ob-actions">
          ${addedReady.length > 0 ? `<button class="btn primary" type="button" data-ob-action="dict-continue" ${busy ? "disabled" : ""}>继续</button>` : ""}
          <button class="btn ${addedReady.length > 0 ? "ghost" : "primary"}" type="button" data-ob-action="dict-pick" ${busy ? "disabled" : ""}>${busy ? "正在处理词典…" : "选择词典文件"}</button>
          ${addedReady.length === 0 ? `<button class="btn ghost" type="button" data-ob-action="dict-skip" ${busy ? "disabled" : ""}>稍后再说</button>` : ""}
        </div>
      </div>
    `)
  }

  function dictionaryFailureSummary(result) {
    const failed = result?.failed || []
    return failed
      .slice(0, 3)
      .map((item) => `${item.file || "词典文件"}：${item.message || "添加失败"}`)
      .join("；")
  }

  async function pickDictionary() {
    if (ob.dict.busy) return
    ob.dict.busy = true
    setDictStatus("请在弹出的窗口中选择 SQLite 或 MDX 词典文件…", "")
    renderDictionary()
    let statusMessage = ""
    let statusKind = ""
    try {
      const picked = await api.dictionaryPickFiles()
      if (!picked || picked.canceled) {
        statusMessage = "已取消选择。"
      } else if (!picked.ok || !Array.isArray(picked.paths) || picked.paths.length === 0) {
        statusMessage = picked?.message || "未选择词典文件。"
        statusKind = "error"
      } else {
        setDictStatus("正在添加词典…", "")
        if (ob.step === "dictionary" && ob.view === "step") renderDictionary()
        const result = await api.dictionaryAddFiles(picked.paths)
        if (result?.report) ob.dict.report = result.report
        else {
          try {
            const report = await api.dictionaryGet()
            if (report) ob.dict.report = report
          } catch {
            // keep old report
          }
        }
        if (result?.added?.length) {
          ob.dict.addedThisRun = true
          const addedNames = result.added
            .map((item) => `${item.name}（${formatNumber(item.entries)} 词条）`)
            .join("、")
          statusMessage = `已添加：${addedNames}`
          if (result.skipped?.length) {
            statusMessage += `；已存在：${result.skipped.map((item) => item.name).join("、")}`
          }
          if (result.failed?.length) {
            statusMessage += `；未添加：${dictionaryFailureSummary(result)}`
            statusKind = "error"
          } else {
            statusKind = "ok"
          }
        } else if (result?.failed?.length) {
          statusMessage = `添加失败：${dictionaryFailureSummary(result)}`
          statusKind = "error"
        } else if (result?.skipped?.length) {
          statusMessage = `词典已在词典库中：${result.skipped.map((item) => item.name).join("、")}`
          statusKind = "ok"
        } else {
          statusMessage = result?.message || "添加词典失败。"
          statusKind = "error"
        }
      }
    } catch {
      statusMessage = "添加词典失败，请稍后重试。"
      statusKind = "error"
    }
    ob.dict.busy = false
    setDictStatus(statusMessage, statusKind)
    if (ob.step === "dictionary" && ob.view === "step") renderDictionary()
  }

  /* ---------------- trial step ---------------- */

  function sourceDisplayName(result) {
    if (ob.trial.source === "dictionary") {
      if (result?.sourceLabel) return result.sourceLabel
      if (result?.source === "oald") return "牛津高阶"
      if (result?.source === "merriam") return "韦氏高阶"
      return "本地词典"
    }
    return "AI"
  }

  function trialResultHtml() {
    const result = ob.trial.result
    if (!result) return ""
    const sourceName = sourceDisplayName(result)
    const head = `
      <div class="ob-preview-head">
        <span class="ob-preview-kicker">预览 · 来源：${escapeHtml(sourceName)}</span>
        <span class="ob-pill is-neutral">未写入 History</span>
      </div>
    `
    const actions = `
      <p class="ob-note">这次试用只显示预览；以后在网页划词的结果才会自动保存到 History。</p>
      <div class="ob-actions">
        <button class="btn primary" type="button" data-ob-action="trial-continue">继续</button>
      </div>
    `
    if (result.kind === "explain") {
      return `<div class="ob-preview" id="ob-trial-result">${head}<div class="ob-preview-md">${ctx.renderMarkdown(result.markdown || "")}</div>${actions}</div>`
    }
    const phonetic = result.phonetic && (result.phonetic.uk || result.phonetic.us)
      ? `<span class="ob-phonetic">${result.phonetic.uk ? `UK ${escapeHtml(result.phonetic.uk)}` : ""}${result.phonetic.uk && result.phonetic.us ? " · " : ""}${result.phonetic.us ? `US ${escapeHtml(result.phonetic.us)}` : ""}</span>`
      : ""
    const senses = Array.isArray(result.senses) && result.senses.length
      ? `<ul class="ob-senses">${result.senses
          .map(
            (sense) =>
              `<li><i>${escapeHtml(sense.partOfSpeech || "")}</i><span>${escapeHtml((sense.definitions || []).join("；"))}</span></li>`,
          )
          .join("")}</ul>`
      : ""
    const translation = result.translation
      ? `<p class="ob-preview-translation">${escapeHtml(result.translation)}</p>`
      : ""
    const examples = Array.isArray(result.examples) && result.examples.length
      ? `<div class="ob-examples">${result.examples
          .slice(0, 3)
          .map(
            (example) =>
              `<div class="ob-example"><span class="en">${escapeHtml(example.en || "")}</span>${example.zh ? `<span class="zh">${escapeHtml(example.zh)}</span>` : ""}</div>`,
          )
          .join("")}</div>`
      : ""
    return `
      <div class="ob-preview" id="ob-trial-result">
        ${head}
        <div class="ob-preview-word">
          <h3>${escapeHtml(result.headword || result.text || "")}</h3>
          ${phonetic}
        </div>
        ${translation}
        ${senses}
        ${examples}
        ${actions}
      </div>
    `
  }

  function trialErrorHtml() {
    const error = ob.trial.error
    if (!error) return ""
    const configRelated = error.code === "NEED_AI_OR_DICTIONARY"
    const title =
      error.code === "INVALID_TEXT" ? "提示" : configRelated ? "还不能试用" : "这次试用没有成功"
    const actions = configRelated
      ? `
        <div class="ob-actions">
          <button class="btn ghost" type="button" data-ob-action="trial-goto-ai">去连接 AI</button>
          <button class="btn ghost" type="button" data-ob-action="trial-goto-dict">添加本地词典</button>
          <button class="btn subtle" type="button" data-ob-action="trial-skip">直接完成</button>
        </div>
      `
      : ""
    return `
      <div class="ob-trial-error" id="ob-trial-error" role="alert">
        <b>${title}</b>
        <p>${escapeHtml(error.message || "请稍后重试。")}</p>
        ${actions}
      </div>
    `
  }

  function renderTrial() {
    setHeader()
    const busy = ob.trial.busy
    const translateLabel = busy && ob.trial.mode === "translate" ? "正在查询…" : "Translate"
    const explainLabel = busy && ob.trial.mode === "explain" ? "正在生成…" : "Explain"
    setBody(`
      <div class="ob-card ob-trial">
        <h2 class="ob-title">马上试一次</h2>
        <p class="ob-lead">输入一个英文单词、短语或句子，看看真实结果。这次试用只用于预览，不会写入 History。</p>
        <label class="ob-field-label" for="ob-trial-input">英文内容</label>
        <input class="ob-input" id="ob-trial-input" type="text" maxlength="600" placeholder="例如 serendipity 或 The plan evolved quickly." value="${escapeHtml(ob.trial.input)}" autocomplete="off" spellcheck="false" />
        <div class="ob-actions">
          <button class="btn primary" type="button" id="ob-trial-translate-btn" data-ob-action="trial-translate" ${busy ? "disabled" : ""}>${translateLabel}</button>
          <button class="btn ghost" type="button" id="ob-trial-explain-btn" data-ob-action="trial-explain" ${busy ? "disabled" : ""}>${explainLabel}</button>
          <button class="btn subtle" type="button" data-ob-action="trial-skip" ${busy ? "disabled" : ""}>跳过，直接完成</button>
        </div>
        ${ob.trial.error ? trialErrorHtml() : ""}
        ${ob.trial.result ? trialResultHtml() : ""}
      </div>
    `)
  }

  async function runTrial(mode) {
    if (ob.trial.busy) return
    const input = document.getElementById("ob-trial-input")
    const text = input instanceof HTMLInputElement ? input.value : ob.trial.input
    ob.trial.input = String(text ?? "")
    if (!ob.trial.input.trim()) {
      ob.trial.result = null
      ob.trial.error = { code: "INVALID_TEXT", message: "请输入英文单词、短语或句子。" }
      renderTrial()
      document.getElementById("ob-trial-input")?.focus()
      return
    }
    ob.trial.busy = true
    ob.trial.mode = mode
    ob.trial.result = null
    ob.trial.error = null
    renderTrial()
    try {
      const result = await api.onboardingTrial({ text: ob.trial.input, mode })
      if (ob.step !== "trial" || ob.view !== "step") return
      if (result?.ok && result.result) {
        ob.trial.result = result.result
        ob.trial.source = result.source || "ai"
        ob.trial.error = null
      } else {
        ob.trial.result = null
        ob.trial.error = {
          code: result?.code || "TRIAL_FAILED",
          message: result?.message || "试用失败，请稍后重试。",
        }
      }
    } catch {
      if (ob.step !== "trial" || ob.view !== "step") return
      ob.trial.result = null
      ob.trial.error = { code: "TRIAL_FAILED", message: "试用失败，请稍后重试。" }
    } finally {
      ob.trial.busy = false
      if (ob.step === "trial" && ob.view === "step") renderTrial()
    }
  }

  /* ---------------- done step ---------------- */

  function checklistItem(title, label, kind, detail) {
    const kindClass = kind ? ` is-${kind}` : ""
    return `
      <li class="ob-check-item">
        <span class="ob-check-dot${kindClass}" aria-hidden="true"></span>
        <div class="ob-check-copy">
          <b>${escapeHtml(title)}</b>
          ${detail ? `<span>${escapeHtml(detail)}</span>` : ""}
        </div>
        <span class="ob-state${kindClass}">${escapeHtml(label)}</span>
      </li>
    `
  }

  function doneStatuses() {
    const summary = ob.summary || {}
    const ai = summary.ai || {}
    const dict = summary.dictionary || {}
    const ext = summary.extension || {}
    const goal = summary.goal || {}
    let aiLabel = "未配置"
    let aiKind = "warn"
    let aiDetail = ""
    if (ai.connected) {
      aiLabel = "已连接"
      aiKind = "ok"
      aiDetail = ai.label || ""
    } else if (ai.configured) {
      aiLabel = "已配置"
      aiKind = "ok"
      aiDetail = ai.label || ""
    } else if (ai.keyNeedsAttention) {
      aiLabel = "Key 需重新填写"
      aiKind = "error"
    } else if (ob.state?.skipped?.ai) {
      aiLabel = "稍后设置"
      aiKind = ""
      aiDetail = "可稍后在 设置 → 模型设置 中完成"
    }
    let dictLabel = "稍后添加"
    let dictKind = ""
    let dictDetail = "可稍后在 Dictionary 页添加"
    if (Number(dict.addedCount || 0) > 0) {
      dictLabel = "已添加"
      dictKind = "ok"
      dictDetail = (dict.added || []).map((item) => item.name).join("、")
    }
    let extLabel = "未连接"
    let extKind = ""
    let extDetail = "可稍后连接，见下方「连接浏览器扩展」"
    if (ext.active) {
      extLabel = "已连接"
      extKind = "ok"
      extDetail = ext.lastVersion ? `扩展 v${ext.lastVersion}` : "扩展正在连接"
    }
    const goalLabel = goal.set ? "已设置" : "未设置（可选）"
    const goalKind = goal.set ? "ok" : ""
    const goalDetail = goal.set ? "可在 Goal 页随时修改" : "可在 Goal 页补充学习目标"
    return { aiLabel, aiKind, aiDetail, dictLabel, dictKind, dictDetail, extLabel, extKind, extDetail, goalLabel, goalKind, goalDetail }
  }

  function renderDone() {
    setHeader()
    const s = doneStatuses()
    const busy = ob.done.busy
    setBody(`
      <div class="ob-card ob-done">
        <h2 class="ob-title">准备好了，开始使用 Mira</h2>
        <p class="ob-lead">以下配置都可以稍后在设置中调整。</p>
        <ul class="ob-checklist">
          ${checklistItem("AI 服务", s.aiLabel, s.aiKind, s.aiDetail)}
          ${checklistItem("本地词典", s.dictLabel, s.dictKind, s.dictDetail)}
          ${checklistItem("浏览器扩展", s.extLabel, s.extKind, s.extDetail)}
          ${checklistItem("学习目标", s.goalLabel, s.goalKind, s.goalDetail)}
        </ul>
        ${statusHtml("ob-done-status", ob.done.status, ob.done.statusKind)}
        <div class="ob-actions">
          <button class="btn primary" type="button" id="ob-finish-btn" data-ob-action="finish" ${busy ? "disabled" : ""}>${busy ? "正在保存…" : "开始使用 Mira"}</button>
          <button class="btn ghost" type="button" data-ob-action="done-extension" ${busy ? "disabled" : ""}>连接浏览器扩展</button>
        </div>
        <div class="ob-done-links">
          <button class="ob-link-btn" type="button" data-ob-action="done-goal">设置学习目标</button>
          <button class="ob-link-btn" type="button" data-ob-action="done-guide">查看使用教程</button>
        </div>
      </div>
    `)
  }

  async function finishOnboarding() {
    if (ob.done.busy) return
    if (ob.mode === "replay") {
      exitWizard()
      return
    }
    ob.done.busy = true
    ob.done.status = "正在保存…"
    ob.done.statusKind = ""
    renderDone()
    let failure = ""
    let completed = false
    try {
      const result = await api.onboardingComplete({ reason: "wizard" })
      if (result?.ok && result.state) {
        ob.state = result.state
        completed = true
      } else {
        failure = result?.message || "保存完成状态失败，请重试。"
      }
    } catch {
      failure = "保存完成状态失败，请重试。"
    }
    ob.done.busy = false
    if (completed) {
      updateReturnBar()
      exitWizard({ toHistory: true })
      return
    }
    ob.done.status = failure
    ob.done.statusKind = "error"
    if (state.currentPage === "onboarding") renderDone()
  }

  /* ---------------- browser extension guide ---------------- */

  function extensionGuideHtml(options = {}) {
    const data = options.data || ob.extension.data || ob.guide.browsers || null
    const browsers = data?.browsers || []
    const extensionDir = data?.extensionDir || ""
    const error = options.error || ""
    const showBack = Boolean(options.showBack)
    const header = showBack
      ? `<button class="ob-back-link" type="button" data-ob-action="ext-back">← 返回完成页</button>`
      : ""
    const browserButtons = browsers
      .map(
        (browser) => `
          <button class="btn ghost" type="button" data-ob-action="ext-open-page" data-browser="${escapeHtml(browser.id)}">
            复制地址并打开 ${escapeHtml(browser.name)}${browser.isDefault ? "（默认）" : ""}
          </button>
        `,
      )
      .join("")
    const browserArea = error
      ? `<p class="ob-ext-note is-error">${escapeHtml(error)}</p><p class="ob-ext-note">请手动在浏览器地址栏输入 <code>edge://extensions</code> 或 <code>chrome://extensions</code>。</p>`
      : browsers.length > 0
        ? `<div class="ob-ext-browsers">${browserButtons}</div><p class="ob-ext-note">按钮会复制对应扩展页地址并打开浏览器；在地址栏按 <code>Ctrl+L</code>，再按 <code>Ctrl+V</code> 粘贴并回车。</p>`
        : `<p class="ob-ext-note">未检测到 Edge 或 Chrome。请手动在浏览器地址栏输入 <code>edge://extensions</code> 或 <code>chrome://extensions</code>。</p>`
    const extActive = ob.summary?.extension?.active
    const connLabel = extActive ? "已连接" : "尚未连接"
    return `
      ${header}
      <h2 class="ob-title">连接浏览器扩展</h2>
      <p class="ob-lead">扩展负责在网页上划词并把结果发回 Mira。按下面 3 步加载 Mira 附带的扩展，然后手动配对。</p>
      <div class="ob-ext-steps">
        <div class="ob-ext-step">
          <span class="ob-step-num">1</span>
          <div class="ob-ext-step-copy">
            <b>打开扩展管理页</b>
            <span>浏览器不允许外部程序直接打开内部扩展页，所以下面的按钮会复制地址并打开浏览器，再粘贴到地址栏。</span>
            ${browserArea}
          </div>
        </div>
        <div class="ob-ext-step">
          <span class="ob-step-num">2</span>
          <div class="ob-ext-step-copy">
            <b>开启开发人员模式</b>
            <span>在扩展管理页右上角打开「开发人员模式」开关。</span>
          </div>
        </div>
        <div class="ob-ext-step">
          <span class="ob-step-num">3</span>
          <div class="ob-ext-step-copy">
            <b>加载解压缩的扩展</b>
            <span>点击「加载解压缩的扩展」，选择 Mira 附带的扩展文件夹：</span>
            <div class="ob-ext-path-row">
              <code class="ob-ext-path" id="ob-extension-path">${escapeHtml(extensionDir || "未找到扩展文件夹")}</code>
              <div class="ob-ext-path-actions">
                <button class="btn ghost" type="button" data-ob-action="ext-open-folder" ${extensionDir ? "" : "disabled"}>打开扩展文件夹</button>
                <button class="btn subtle" type="button" data-ob-action="ext-copy-path" ${extensionDir ? "" : "disabled"}>复制路径</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="ob-ext-pairing">
        <div class="ob-ext-pairing-head">
          <b>加载后手动配对</b>
          <span class="ob-state${extActive ? " is-ok" : ""}">${connLabel}</span>
        </div>
        <p>请到 Pairing 页复制 Bridge URL 与 Token，打开扩展的选项页填入并测试连接。自动配对将在后续版本提供。</p>
        <div class="ob-actions">
          <button class="btn ghost" type="button" data-ob-action="ext-go-pairing">去 Pairing 页</button>
        </div>
      </div>
      <p class="ob-ext-status" role="status"></p>
    `
  }

  async function loadExtensionGuide(token) {
    ob.extension.loading = true
    ob.extension.error = ""
    setHeader()
    setBody(`<div class="ob-card"><p class="ob-loading" role="status">正在检测浏览器和扩展文件夹…</p></div>`)
    try {
      const data = await api.onboardingDetectBrowsers()
      if (token !== ob.viewToken) return
      if (!data?.ok) {
        ob.extension.data = data || null
        ob.extension.error = data?.message || "检测浏览器失败。"
      } else {
        ob.extension.data = data
        ob.extension.error = ""
      }
    } catch {
      if (token !== ob.viewToken) return
      ob.extension.data = null
      ob.extension.error = "检测浏览器失败。"
    }
    if (token !== ob.viewToken) return
    ob.extension.loading = false
    setHeader()
    setBody(`<div class="ob-card ob-extension-card">${extensionGuideHtml({ showBack: true, data: ob.extension.data, error: ob.extension.error })}</div>`)
  }

  async function openExtensionFolder() {
    if (ob.extension.busy) return
    ob.extension.busy = true
    try {
      const result = await api.onboardingOpenExtensionFolder()
      if (result?.ok) updateExtensionStatus("已打开扩展文件夹。", "ok")
      else updateExtensionStatus(result?.message || "打开扩展文件夹失败，请手动打开上面的路径。", "error")
    } catch {
      updateExtensionStatus("打开扩展文件夹失败，请手动打开上面的路径。", "error")
    } finally {
      ob.extension.busy = false
    }
  }

  async function openExtensionsPage(browserId) {
    if (ob.extension.busy) return
    ob.extension.busy = true
    try {
      const result = await api.onboardingOpenExtensionsPage(browserId || null)
      if (result?.ok) {
        updateExtensionStatus(
          result.message ||
            `已复制 ${result.extensionsUrl || "扩展页地址"} 并打开 ${result.name || "浏览器"}：在地址栏按 Ctrl+L，再按 Ctrl+V 粘贴并回车。`,
          "ok",
        )
      } else {
        updateExtensionStatus(
          result?.message || "打开浏览器失败，请手动在浏览器地址栏输入扩展管理页地址。",
          "error",
        )
      }
    } catch {
      updateExtensionStatus("打开浏览器失败，请手动在浏览器地址栏输入扩展管理页地址。", "error")
    } finally {
      ob.extension.busy = false
    }
  }

  async function copyExtensionPath() {
    const data = ob.extension.data || ob.guide.browsers || null
    const path = data?.extensionDir || ""
    if (!path) {
      toast("没有可复制的扩展文件夹路径")
      return
    }
    try {
      const result = await api.copyText(path)
      if (result?.ok) toast("已复制扩展文件夹路径")
      else toast(result?.message || "复制失败")
    } catch {
      toast("复制失败")
    }
  }

  /* ---------------- settings -> guide panel ---------------- */

  function setGuideToken() {
    ob.guide.token += 1
    return ob.guide.token
  }

  function renderGuidePanel() {
    const panel = document.getElementById("guide-panel")
    if (!panel) return
    if (ob.guide.loading) {
      panel.innerHTML = `<div class="ob-guide-loading">正在读取使用向导…</div>`
      return
    }
    if (ob.guide.error || !ob.guide.stateRes?.state) {
      panel.innerHTML = `
        <div class="el-panel">
          <div class="ob-error-box" role="alert">
            <b>读取使用向导失败</b>
            <p>${escapeHtml(ob.guide.error || "请稍后重试。")}</p>
          </div>
          <div class="ob-actions">
            <button class="btn primary" type="button" data-ob-action="guide-refresh">重试</button>
          </div>
        </div>
      `
      return
    }
    const result = ob.guide.stateRes
    const onboardingState = result.state
    const summary = result.summary || {}
    const ai = summary.ai || {}
    const dict = summary.dictionary || {}
    const ext = summary.extension || {}
    const goal = summary.goal || {}
    const inProgress = onboardingState.status === "in_progress"

    const aiText = ai.connected ? "已连接" : ai.configured ? "已配置" : ai.keyNeedsAttention ? "Key 需重新填写" : "未配置"
    const aiKind = ai.connected || ai.configured ? "ok" : ai.keyNeedsAttention ? "error" : "warn"
    const aiDetail = ai.configured && ai.label ? ai.label : ai.keyNeedsAttention ? "请到模型设置重新填写 Key" : "推荐 DeepSeek，填入 Key 并测试连接"
    const dictText =
      Number(dict.addedCount || 0) > 0 ? `已添加 ${dict.addedCount} 本` : dict.available ? "可用" : "不可用"
    const dictKind = dict.available ? "ok" : "error"
    const dictDetail =
      Number(dict.addedCount || 0) > 0
        ? `${(dict.added || []).map((item) => item.name).join("、")}${dict.primaryName ? ` · 主词典：${dict.primaryName}` : ""}`
        : dict.available
          ? `内置词典 · ${formatNumber(dict.entries)} 词条${dict.primaryName ? ` · 主词典：${dict.primaryName}` : ""}`
          : "尚未添加可用的本地词典"
    const extText = ext.active ? "已连接" : "未连接"
    const extKind = ext.active ? "ok" : "warn"
    const extDetail = ext.active
      ? ext.lastVersion
        ? `扩展 v${ext.lastVersion}`
        : "扩展活动正常"
      : "安装扩展后按下方步骤配对"
    const goalText = goal.set ? "已设置" : "未设置"
    const goalKind = goal.set ? "ok" : "warn"
    const goalDetail = goal.set ? "可在 Goal 页修改" : "可选，随时可以补充"

    const extGuide = extensionGuideHtml({
      data: ob.guide.browsers,
      error: ob.guide.browsersError,
      showBack: false,
    })

    panel.innerHTML = `
      <div class="ob-guide">
        <section class="el-panel">
          <div class="el-panel-head"><h3>当前配置</h3></div>
          <ul class="ob-guide-status">
            <li>
              <span class="ob-check-dot${aiKind ? ` is-${aiKind}` : ""}" aria-hidden="true"></span>
              <div class="ob-check-copy"><b>AI 服务</b><span>${escapeHtml(aiDetail)}</span></div>
              <span class="ob-state is-${aiKind}">${escapeHtml(aiText)}</span>
              <button class="btn ghost" type="button" data-ob-action="guide-goto-models">去设置 AI</button>
            </li>
            <li>
              <span class="ob-check-dot${dictKind ? ` is-${dictKind}` : ""}" aria-hidden="true"></span>
              <div class="ob-check-copy"><b>本地词典</b><span>${escapeHtml(dictDetail)}</span></div>
              <span class="ob-state is-${dictKind}">${escapeHtml(dictText)}</span>
              <button class="btn ghost" type="button" data-ob-action="guide-goto-dictionary">去添加词典</button>
            </li>
            <li>
              <span class="ob-check-dot${extKind ? ` is-${extKind}` : ""}" aria-hidden="true"></span>
              <div class="ob-check-copy"><b>浏览器扩展</b><span>${escapeHtml(extDetail)}</span></div>
              <span class="ob-state is-${extKind}">${escapeHtml(extText)}</span>
              <button class="btn ghost" type="button" data-ob-action="guide-goto-pairing">去 Pairing</button>
            </li>
            <li>
              <span class="ob-check-dot${goalKind ? ` is-${goalKind}` : ""}" aria-hidden="true"></span>
              <div class="ob-check-copy"><b>学习目标</b><span>${escapeHtml(goalDetail)}</span></div>
              <span class="ob-state is-${goalKind}">${escapeHtml(goalText)}</span>
              <button class="btn ghost" type="button" data-ob-action="guide-goto-goal">去 Goal</button>
            </li>
          </ul>
          <div class="ob-actions">
            <button class="btn primary" type="button" data-ob-action="guide-open-wizard">${inProgress ? "继续首次向导" : "重新打开首次向导"}</button>
          </div>
        </section>

        <section class="el-panel">
          <div class="el-panel-head"><h3>使用教程</h3></div>
          <ol class="ob-tutorial-list">
            <li><b>连接 AI 服务</b><span>在 设置 → 模型设置 中选择供应商、填入 API Key 并测试连接，然后选中默认模型。首次向导默认推荐 DeepSeek。</span></li>
            <li><b>添加本地词典</b><span>支持 SQLite 与 MDX 词典文件，请使用自己合法拥有的词典。可到 Dictionary 页选择词典文件或修改默认路径。</span></li>
            <li><b>安装浏览器扩展</b><span>在 Edge 或 Chrome 中按下方 3 步加载 Mira 附带的扩展文件夹，然后按 Pairing 页的地址与 Token 手动配对。</span></li>
            <li><b>第一次网页划词</b><span>安装扩展并配对后，刷新网页并划选英文，使用 Translation / Explain / Ask AI；结果会自动保存到 History。</span></li>
          </ol>
        </section>

        <section class="el-panel ob-guide-ext">
          <div class="el-panel-head"><h3>安装浏览器扩展</h3></div>
          ${extGuide}
        </section>
      </div>
    `
  }

  async function refreshGuide() {
    const panel = document.getElementById("guide-panel")
    if (!panel) return Promise.resolve()
    const token = setGuideToken()
    if (!ob.guide.stateRes) {
      ob.guide.loading = true
      renderGuidePanel()
    }
    let stateRes = null
    let browsersRes = null
    try {
      const [stateResult, browsersResult] = await Promise.all([
        api.onboardingGetState({ replay: false }),
        api.onboardingDetectBrowsers().catch(() => null),
      ])
      stateRes = stateResult
      browsersRes = browsersResult
    } catch {
      stateRes = null
    }
    if (token !== ob.guide.token) return
    ob.guide.loading = false
    if (!stateRes?.ok || !stateRes.state) {
      ob.guide.error = stateRes?.message || "读取使用向导失败。"
      renderGuidePanel()
      return
    }
    ob.guide.error = ""
    ob.guide.stateRes = stateRes
    ob.guide.browsers = browsersRes?.ok ? browsersRes : null
    ob.guide.browsersError = browsersRes?.ok ? "" : browsersRes?.message || "检测浏览器失败。"
    ob.state = stateRes.state
    ob.summary = stateRes.summary || null
    renderGuidePanel()
    updateReturnBar()
  }

  /* ---------------- actions ---------------- */

  async function handleAction(actionEl, event) {
    const action = actionEl.dataset.obAction
    if (!action) return
    if (action === "exit") {
      exitWizard()
      return
    }
    if (action === "retry") {
      await onShowPage()
      return
    }
    if (action === "start") {
      await goStep("ai")
      return
    }
    if (action === "ai-toggle-others") {
      ob.ai.showOthers = !ob.ai.showOthers
      renderAi()
      return
    }
    if (action === "ai-select") {
      const presetKey = actionEl.dataset.presetKey
      if (presetKey) {
        ob.ai.selectedPresetKey = presetKey
        ob.ai.status = ""
        ob.ai.statusKind = ""
        ob.ai.showModelSettings = false
        renderAi()
      }
      return
    }
    if (action === "ai-key-url") {
      const preset = selectedPreset()
      const url = preset?.keyUrl
      if (!url) return
      try {
        const result = await api.openExternal(url)
        if (result && result.ok === false) toast(result.message || "打开链接失败")
      } catch {
        toast("打开链接失败")
      }
      return
    }
    if (action === "ai-toggle-key") {
      ob.ai.keyVisible = !ob.ai.keyVisible
      const input = document.getElementById("ob-ai-key")
      if (input) input.type = ob.ai.keyVisible ? "text" : "password"
      actionEl.setAttribute("aria-label", ob.ai.keyVisible ? "隐藏 API Key" : "显示 API Key")
      return
    }
    if (action === "ai-test") {
      await aiTestAndContinue()
      return
    }
    if (action === "ai-continue") {
      await aiContinue()
      return
    }
    if (action === "ai-skip") {
      if (ob.ai.busy) return
      ob.ai.keyDraft = ""
      ob.ai.keyVisible = false
      ob.ai.status = ""
      ob.ai.statusKind = ""
      await goStep("dictionary", { skipped: { ai: true } })
      return
    }
    if (action === "ai-reload") {
      ob.ai.modelsError = ""
      await enterStep("ai", ++ob.viewToken)
      return
    }
    if (action === "open-model-settings") {
      openSettingsTab("models")
      return
    }
    if (action === "dict-pick") {
      await pickDictionary()
      return
    }
    if (action === "dict-continue") {
      await goStep("trial", { skipped: { dictionary: false } })
      return
    }
    if (action === "dict-skip") {
      await goStep("trial", { skipped: { dictionary: true } })
      return
    }
    if (action === "trial-translate") {
      await runTrial("translate")
      return
    }
    if (action === "trial-explain") {
      await runTrial("explain")
      return
    }
    if (action === "trial-continue" || action === "trial-skip") {
      await goStep("done")
      return
    }
    if (action === "trial-goto-ai") {
      await goStep("ai")
      return
    }
    if (action === "trial-goto-dict") {
      await goStep("dictionary")
      return
    }
    if (action === "finish") {
      await finishOnboarding()
      return
    }
    if (action === "done-extension") {
      ob.view = "extension"
      const token = ++ob.viewToken
      await loadExtensionGuide(token)
      return
    }
    if (action === "ext-back") {
      ob.view = "step"
      const token = ++ob.viewToken
      setHeader()
      if (ob.step === "done") await enterStep("done", token)
      else renderWelcome()
      return
    }
    if (action === "ext-open-page") {
      await openExtensionsPage(actionEl.dataset.browser)
      return
    }
    if (action === "ext-open-folder") {
      await openExtensionFolder()
      return
    }
    if (action === "ext-copy-path") {
      await copyExtensionPath()
      return
    }
    if (action === "ext-go-pairing") {
      showPage("pairing")
      return
    }
    if (action === "done-goal") {
      showPage("goal")
      return
    }
    if (action === "done-guide") {
      openSettingsTab("guide")
      return
    }
    if (action === "guide-goto-models") {
      openSettingsTab("models")
      return
    }
    if (action === "guide-goto-dictionary") {
      showPage("dictionary")
      return
    }
    if (action === "guide-goto-pairing") {
      showPage("pairing")
      return
    }
    if (action === "guide-goto-goal") {
      showPage("goal")
      return
    }
    if (action === "guide-open-wizard") {
      const status = ob.guide.stateRes?.state?.status
      await open({
        replay: status === "completed",
        returnTarget: "settings",
        view: "step",
        step: status === "completed" ? "welcome" : null,
      })
      return
    }
    if (action === "guide-refresh") {
      await refreshGuide()
      return
    }
  }

  function onDelegatedClick(event) {
    const target = event.target instanceof Element ? event.target : null
    const actionEl = target?.closest("[data-ob-action]")
    if (!actionEl || actionEl.disabled) return
    if (actionEl.dataset.obAction === "ai-select" || actionEl.dataset.obAction === "ai-toggle-key") {
      event.preventDefault()
    }
    void handleAction(actionEl, event)
  }

  function onPageInput(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.id === "ob-ai-key" && target instanceof HTMLInputElement) ob.ai.keyDraft = target.value
    else if (target.id === "ob-trial-input" && target instanceof HTMLInputElement) ob.trial.input = target.value
  }

  function onPageKeydown(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
    if (target.id === "ob-ai-key") {
      event.preventDefault()
      document.getElementById("ob-ai-primary-btn")?.click()
    } else if (target.id === "ob-trial-input") {
      event.preventDefault()
      document.getElementById("ob-trial-translate-btn")?.click()
    }
  }

  function wire() {
    const page = document.getElementById("page-onboarding")
    if (page) {
      page.addEventListener("click", onDelegatedClick)
      page.addEventListener("input", onPageInput)
      page.addEventListener("keydown", onPageKeydown)
    }
    document.getElementById("guide-panel")?.addEventListener("click", onDelegatedClick)
    document.getElementById("ob-return-btn")?.addEventListener("click", () => {
      void open({ replay: false, returnTarget: "history", view: "step" })
    })
  }

  return {
    wire,
    open,
    onShowPage,
    onPageChanged,
    onLeave,
    setBootstrap,
    refreshGuide,
    updateReturnBar,
    isReplay: () => ob.mode === "replay",
    returnTarget: () => ob.returnTarget,
    isExtensionView: () => ob.view === "extension",
    currentView: () => (ob.view === "extension" ? "extension" : "step"),
    debugSnapshot: () => ({ mode: ob.mode, step: ob.step, view: ob.view, state: ob.state?.status }),
  }
}
