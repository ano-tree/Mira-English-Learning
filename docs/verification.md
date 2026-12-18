# M0 验收记录

日期：2026-12-17（Asia/Shanghai）
环境：Windows、OpenCode Desktop **2.5.1**、Microsoft Edge **159.0.4402.55**（自动化用，Chromium 内核）、Google Chrome **159.0.8154.58**（仅确认版本；命令行加载扩展被品牌版禁用，未做自动化）、Node **v26.13.1**、Python **3.15.2**。
真实历史：`bound` ×7、`idempotent` ×4（截至最后一次 RPC 检查，共 11 条事件）。

## 1. 自动化结果汇总

| 套件 | 命令（目录） | 结果 |
|---|---|---|
| 插件单元/集成测试 | `npm test`（`packages/plugin`） | **12 / 12 通过**（core 9、bridge 2、plugin setup 1） |
| TypeScript | `npx tsc --noEmit`（`packages/plugin`） | 通过，无输出 |
| GUI 打包 | `npx vite build`（`packages/plugin`） | 通过，生成 `dist/gui-experimental.cjs`（30.44 kB） |
| 扩展 UI E2E（Edge + mock 桥，端口 37835 隔离） | `node run.mjs`（`tools/e2e`） | **全部通过**，见 §2 |
| 扩展 + 真实插件 + 真实模型 | `node run-real.mjs`（`tools/e2e`） | **通过**：translate 27.0s / explain 7.5s / ask 6.0s；历史 total=7（bound），eventCount 由 5 → 8 |
| 真实 RPC（OpenCode 2.5.1） | `node rpc-check.mjs`（`tools/e2e`） | **通过**（status / historyList / historyGet / not_found / 写入后轮询可见） |
| GUI 面板 harness（Edge headless） | `node gui-check.mjs`（`tools/e2e`） | **9 组检查全部通过** |
| 严格 CSP 页面 | `node csp-check.mjs`（`tools/e2e`） | **通过**：`style-src 'self'` 下 Shadow DOM 样式与高亮正常 |

关键真实运行输出（第 2 次真实 E2E）：

```text
real bridge connected: 连接成功 · http://127.0.0.1:37821 · 插件 v0.1.0 · 历史 5 条
real translate OK in 27.0s: bound | UK/baʊnd/ US/baʊnd/ | senses 3 | examples 3
real explain OK in 7.5s: 在本句中的意思：be bound to do sth = 注定会/一定会做某事…
real ask OK in 6.0s: …Once the cache key includes the user's locale, this query is bound to return different results…
real history OK: {"total":7,"boundCount":7,"lastAction":"ask"}
bridge status: {"version":"0.1.0","eventCount":8,...}
REAL E2E PASSED in 41.7s
```

真实 RPC 输出（最终热重载修复后的只读复验 `node rpc-check.mjs --readonly`）：

```text
RPC status: {"version":"0.1.0","bridgeUrl":"http://127.0.0.1:37821","bridgePort":37821,"eventCount":11,"tokenLength":32}
RPC historyList: {"total":7,"keys":["bound (word, x7, last=ask)"]}
RPC historyGet: {"id":"0e018e83-...","action":"ask","hasResult":true,"keys":["kind","text","question","markdown","provider","createdAt"]}
RPC not_found error OK: History item not found
RPC CHECK PASSED (readonly: skipped live write/event check)
```

写路径 RPC 检查（较早一次，`node rpc-check.mjs`）同样通过：新增 `idempotent` 后查询 total 递增，随后出现在真实面板中。

**热重载兼容修复**：加入跨实例事件中继后，OpenCode 日志出现 `failed to load plugin ... sharedBridge.listeners.add`——旧版桥接记录缺少新字段，导致新实例加载失败、面板短暂消失。已改为 `if (!sharedBridge.listeners) sharedBridge.listeners = new Set()`；修复后日志重新出现 4 条 `loading plugin` 且无新的 `failed to load plugin`，`Ctrl+Alt+V` 可重新打开 Vocabulary 面板（截图 `36` 为修复后、最终 11 条历史时的真实画面），只读 RPC 复验通过。

## 2. 规则对照表

| 编号 | 验证方式 | 实际结果 | 结论 |
|---|---|---|---|
| INV-1 触发 | mock E2E 拖选 `learning modes`、`bound`、`execution`；CSP 页拖选 `bound` | 弹出卡片，选区文本与目标一致 | 通过（简单页面） |
| INV-2 关闭 | mock E2E：点击空白、`Esc`、滚轮滚动、resize 逻辑；代码审阅 | 三种已测路径均关闭并清除高亮；resize 未单独自动化 | 点击/Esc/滚动通过；resize **未单独验证** |
| INV-3 保留高亮 | mock E2E：点击 Copy、Translation、Ask 后检查 `.ev-hl-rect` / `data-ev-highlight`；查看 `03-translation-word.png`、`10-real-translation.png` | 点击卡片后覆盖层仍在，视觉可见 | 通过（覆盖矩形实现，已更新规格） |
| INV-4 防遮挡 | mock E2E 与真实 E2E 对 toolbar、phrase、word、explain、ask 结果计算 float / selection 矩形；1280×800 视口 | 全部在 8px 边距内且与选区不重叠；真实单词结果卡 `238,8 344×352`，选区在下方 | 通过（1280×800）；极小视口未测 |
| INV-5 悬停/选中态 | mock E2E：比较 Translation 按钮 hover 前后 `backgroundColor`；检查加载/结果态 `.is-active` | 背景由透明变为 `rgba(59,130,246,0.10)`；激活后显示选中态；截图 `01-toolbar-hover.png` | 通过 |
| INV-6 Copy | mock E2E 点击 Copy，读取 Edge 剪贴板 | 剪贴板等于 `learning modes`；按钮文案变 `Copied`；卡片与高亮保留；mock 请求数 0 | 通过 |
| INV-7 Translation | mock E2E：loading → 结果（译文、词头、UK/US 音标、2 组释义、2 条例句、语境提示、Saved）；真实 E2E 同项断言 | mock 与真实模型均通过 | 通过 |
| INV-8 Explain | mock E2E 断言请求含上下文句、Markdown 渲染；真实 E2E 断言中文讲解内容与 Saved | 通过；真实输出见上方 | 通过 |
| INV-9 Ask AI | mock E2E：首问 + 追问共 2 个 `.ev-ask-item`，请求 `previous` 含 Explain 讲解；真实 E2E 单问 + 追问可用 | 通过 | 通过 |
| INV-10 记录 | 单元测试（重复聚合 count=2、并发 4 写入无丢失）；真实历史 bound ×7；失败请求不新增记录 | 通过 | 通过 |
| INV-11 历史面板 | GUI harness 9 组检查；真实 OpenCode Desktop 手动检查（本地截图不随公开仓库发布）；真实 RPC 检查 | 列表/聚合/搜索/筛选/详情/连接信息/复制/暗色全部通过；真实面板展示真实数据并成功打开 Ask 详情 | 通过（真实面板的搜索/筛选/连接信息点击未逐一在 Desktop 内操作，由 harness 覆盖同一份代码） |
| INV-12 安全 | bridge 测试：无 token 401、错 token 401、错误 Origin 403 且无 CORS 头、`chrome-extension://` 预检 204 且允许 Authorization；真实请求带 token 成功 | 通过 | 通过 |
| INV-13 存储健壮 | 单元测试：无历史返回空；`{broken:true}` 被备份为 `history/events/corrupt/<ts>`；非法 JSON 返回空不崩溃；并发写入串行化 | 通过 | 通过 |
| INV-14 扩展离线 | mock E2E：改错 token → 错误卡（含 token 提示 + Retry），修复后 Retry 成功；代码审阅：background 在优先端口失败后扫描 37821–37830，超时/断连返回可读消息 | 错误卡与 Retry 通过；端口扫描 / 断连场景**未单独自动化**（核心逻辑简单） | 部分验证 |
| INV-15 复用模型 | 真实 E2E 通过 OpenCode 默认模型完成三次调用，无额外 API key | 通过（响应 4–27 秒） | 通过 |

## 3. 边界与失败场景

已验证：

- **空/非法输入**：空选区、纯中文选区不弹卡片；服务端拒绝中文/空/超 600 字符（`INVALID_TEXT`，400）、空问题（`INVALID_QUESTION`）、非法 JSON（`INVALID_JSON`）、超大 body（413，仅单测路径未专门触发）。
- **AI 失败**：单测模拟 provider 抛错 → `AI_UNAVAILABLE`（502），不写历史；真实错误卡路径用错 token 验证。
- **重复操作**：同一 Translation 按钮在已展示/加载中再次点击不产生重复事件（mock E2E 请求计数仍为 1）；重复拖选查询会新增事件并聚合 count。
- **刷新/重启**：真实 RPC 客户端在插件重载后仍读到相同历史（storage 持久化于 OpenCode）；扩展配置存于 `chrome.storage.local`。
- **严格 CSP 页面**：`style-src 'self'` 下卡片样式与高亮正常（`csp-check.mjs`）。
- **暗色主题**：GUI harness `prefers-color-scheme: dark` 下继承浅色文字；扩展卡片暗色样式已编写但**未截图验证**。
- **多实例桥接**：OpenCode 按位置多次加载插件，实测由 37821–37824 四个端口服从改为单例 37821（其余端口关闭），RPC status 返回 37821。

未验证或已知限制：

- **Chrome 实际加载/运行**：只确认了版本；Chrome 159 品牌版忽略 `--load-extension`（自动化不可用），需按 README 手动“加载已解压缩的扩展”。扩展只用了 MV3 标准 API，预期可用，但**未实机验证**。
- **跨位置 RPC `historyChanged` 事件**：真实客户端订阅时收到 0 或 1 次，投递不稳定；面板有 5 秒轮询 + 窗口聚焦刷新兜底（harness 内事件刷新已验证）。因此“实时更新”不能保证亚秒级。
- **resize 关闭、端口回退、断网重连、95 秒超时**：代码存在，未逐项自动化。
- **iframe / Shadow DOM 页面文本**：content script 仅顶层文档，不覆盖 iframe 内选择。
- **内容脚本对极长页面/大量选区**：`getClientRects` 高亮矩形数量未做上限；极端跨页选择未测。
- **AI 输出质量**：真实模型偶发把单词翻译的 `translation` 填成整句译文（如 `bound` 首次返回整句翻译），但 `senses` 仍正确；后续可在 prompt 中进一步约束或在有词典后优先词典。
- **Ask 多轮**：卡片内可连续追问；历史里每次问答是独立事件，详情只展示最近一次问答，不还原整条对话。
- **清空历史 / 编辑学习目标 UI**：M0 未提供；学习目标可通过 RPC `setGoal` 或桥接 `PUT /v1/profile` 修改，首次启动写入默认目标。
- **PDF、词典、每日 10 卡、发音**：不在 M0 范围，未实现。

## 4. 真实 OpenCode Desktop 界面验证

在 Windows + OpenCode Desktop 2.5.1 的真实窗口中手动验证（截图仅保存在开发者本地，不随公开仓库发布）：

- 按 `Ctrl+Alt+V`（命令 `english-vocab.open`）后右侧 **Vocabulary** 面板出现；
- 面板展示真实历史聚合（`idempotent` ×4、`bound` ×7，共 11 条事件）；
- 点击 `bound` 后显示真实 Ask 问答、Markdown 渲染、Copy result、Context sentence、Source；
- 面板也出现在侧边栏 **+** 菜单（harness 断言菜单项字段 `session.panel / Vocabulary / graduation-cap`）。

公开的 GUI 截图（`20`–`24`）来自与这段面板代码相同的 harness，用模拟 RPC 数据渲染，不含个人环境信息。

## 5. 截图索引

| 文件 | 内容 |
|---|---|
| `00-options.png` | 扩展配对页（已连接 mock 桥） |
| `01-toolbar-hover.png` | 划词操作条，Translation 悬停高亮 |
| `02-translation-phrase.png` | 短语翻译卡 |
| `03-translation-word.png` | 单词 `bound` 翻译卡（mock 数据） |
| `04-explain.png` | Explain Markdown 卡片 |
| `05-ask.png` | Ask AI 追问卡片 |
| `06-error.png` | 错误 token 错误卡 |
| `07-dictionary-alias.png` | 词典别名 `sponsors → sponsor`：无圆点、无“已按原形”提示（v0.11.1） |
| `08-extension-reloaded.png` | 扩展重载后的旧页面提示 “This page needs a refresh / Reload page”（v0.11.1） |
| `10-real-translation.png` | **真实 OpenCode 插件 + 本地词典** 翻译 `bound`（v0.11.1 更新，无词义圆点） |
| `11-real-explain.png` | **真实模型** Explain |
| `12-real-ask.png` | **真实模型** Ask 追问 |
| `20-gui-history.png` | GUI harness 历史列表（浅色） |
| `21-gui-detail-ask.png` | GUI Ask 详情 |
| `22-gui-detail-translation.png` | GUI 翻译详情（词典来源 pill、无圆点、旧提示已隐藏，v0.11.1 更新） |
| `23-gui-connect.png` | GUI 连接信息（token 默认隐藏） |
| `24-gui-dark.png` | GUI 暗色主题 |

## 6. v0.11.0 追加验收：本地词典导入 + 词典优先翻译

环境不变（Windows、OpenCode Desktop 2.5.1 / Bun 1.4.4、Node 26、Edge 159）。对应 [docs/backlog.md](backlog.md) 的 BUG-001 / PERF-001，实现说明见 [docs/dictionaries.md](dictionaries.md)。

### 导入结果（全量）

| 来源 | MDX items | 词条 | 别名 | 耗时 |
|---|---:|---:|---:|---:|
| OALD9 | 238,766 | 52,388 | 175,146 | 179.9s |
| 韦氏高阶 | 93,607 | 47,113 | 38,949 | 129.1s |
| 搭配（汉英反查） | 191,496 | — | 220,423 对搭配 | 2.8s |

输出 `data/dictionaries/dictionary.sqlite`：**90.9 MB**，99,501 个词条、214,095 个别名、220,423 条搭配（`data/` git 忽略，未上传）。导入在插件运行期间完成并原子替换数据库成功（词典查询每次开/关只读连接，不持有文件锁）。

### 实测结果

| 检查 | 命令 / 方式 | 结果 |
|---|---|---|
| 单元/集成测试 | `npm test`（`packages/plugin`） | **18 / 18 通过**（新增词典 fixture 3 项 + Service 词典优先/回退 2 项） |
| 类型检查 / GUI 构建 | `npx tsc --noEmit` / `npx vite build` | 通过；`gui-experimental.cjs` 30.75 kB |
| 直接查询基准 | `Dictionary.lookup` 2,000 次混合查询（含 miss、开关连接） | **P50 1.005ms / P95 1.804ms / max 3.169ms** |
| 真实 OpenCode 桥接（词典命中） | `node dictionary-check.mjs` | `evolve` 51.7ms（冷启动首次）、`evolving` 7.6ms、`bound` 4.2ms、`give up` 3.8ms、`carry out` 9.1ms；全部 `provider: "dictionary"` |
| 真实 OpenCode 桥接（词典未命中回退 AI） | `POST /v1/translate {text:"idempotent"}` | HTTP 200，`provider: "ai"`，11.8s（对比词典 3–52ms） |
| 真实扩展端到端 | `node run-real.mjs` | 划词 `bound` → 词典卡片 **665ms**（含 UI/扩展/桥接）；Explain 11.1s、Ask 2.9s 真实 AI；`Saved to Vocabulary · 牛津高阶`；历史 bound ×12 |
| Mock 扩展 E2E | `node run.mjs` | 10 项原有检查全部通过（AI/mock 路径未回归） |
| GUI harness | `node gui-check.mjs` | 9 组全部通过；词典详情显示来源 pill、隐藏重复摘要 |
| 严格 CSP | `node csp-check.mjs` | 通过（本次未改扩展网络/安全逻辑） |
| 热重载与运行期替换 | 真实 OpenCode 2.5.1 | 新版本接管旧版共享桥接（37821），health/status 返回 `0.11.0`；重新导入数据库时插件无需重启，后续查询立即读取新库；无 `failed to load plugin` |

典型结果：

```text
evolve    → oald    v.   （使）逐渐形成，逐步发展，逐渐演变 | 进化；演化                      3 examples
evolving  → oald    → alias to evolve（v0.11.0 当时带“已按原形 evolve 查询。”note；v0.11.1 已按 UI-002 移除） 7.6ms
bound     → oald    adj./v./n.  UK /baʊnd/ US /baʊnd/；一定会；很可能会；受…约束…           4.2ms
give up   → oald    phr. v. 投降；认输；放弃；3 examples                                    3.8ms
carry out → merriam phr. v. 实施；完成；兑现（诺言）；实施（计划）；3 examples             9.1ms
```

### 新增边界验证

- 多链接别名保留第一个目标（`carry out` 不再错误链到 `carry-out` 外卖）；真实词条优先于另一来源的跳转（`implementation`/`latency` 取韦氏直接词条，而不是 OALD 重定向到 `implement`/`latent`）。
- Merriam run-on 派生词（`implementation`、`latency`）没有正式定义，取最短中文例句译文作为简明中文释义，并从 `.pron_w` 读取音标。
- 词典缺失/损坏/查询抛错 → 仍走 AI（单测 + 插件启动测试使用不存在的 `dictionaryPath` 验证日志警告与回退）。
- `evolve` 的英美音标修正为 `/iˈvɒlv/`、`/iˈvɑːlv/`，`bound` 为 `/baʊnd/`（此前错误取到了 `bounded` 的发音，已加测试/基准校验）。

### 仍未验证 / 已知限制（v0.11.0）

- 搭配（`collocations` 表）与韦氏同反义尚未在卡片/详情展示。
- 词典未命中（如 `idempotent`）的 Translation 仍为 AI 非流式，约 10–20 秒；短语/句子同理。
- 真实 AI 兜底只在 OpenCode 桥接用 `idempotent` 验证一次（11.8s）；AI 服务不可用、错误重试等仍沿用既有单测/错误卡覆盖。
- Chrome 实机加载仍未自动化验证；Edge 已验证。
- 结果卡词义前的列表圆点（UI-001）按用户要求留待后续版本。
- 公共仓库历史中旧的 v0.1.0 截图/计数描述保留为当时验收记录；v0.11.0 小节为当时结果，v0.11.1 起的行为以第 7 节为准。

## 7. v0.11.1 追加验收：UI-001、UI-002 与旧扩展上下文提示

日期：2026-12-18。环境同上。对应 [docs/backlog.md](backlog.md) 的 UI-001 / UI-002，版本号 `0.11.1`。

### 改动

1. **UI-001 去掉词义小圆点**：扩展 `.ev-defs` 与 GUI `.evp-sense-list` 改为 `list-style: none; padding: 0`，词性列固定 `34px`；词义自然对齐，例句/Explain Markdown 列表圆点保留。
2. **UI-002 去掉“已按原形 … 查询。”提示**：`VocabService.dictionaryResult` 不再写该 `note`；扩展与 Vocabulary 详情页同时过滤旧记录中的这条提示（其他 note 仍显示）；别名/词形映射功能不变。
3. **旧内容脚本（扩展重载后）友好提示**：`bridgeRequest` 在 `chrome.runtime` 失效时返回 `EXTENSION_CONTEXT_INVALIDATED`；错误卡显示 “This page needs a refresh / 扩展已更新或重新加载，请刷新当前页面后再试。”，主按钮变成 **Reload page**，不再给出无用的 Retry，也不再抛出 `Cannot read properties of undefined (reading 'sendMessage')`。
4. **结果卡瞬态定位修复（顺带）**：结果/骨架内容显示时同步 `reposition()`、ResizeObserver 在绘制前直接重排，避免快速词典响应下结果卡在下一帧前瞬间压住选区（真实 E2E 的几何断言捕获到后修复，选区与工具栏间隙恢复正常）。

### 验证结果

| 检查 | 命令 / 方式 | 结果 |
|---|---|---|
| 插件单测/集成 | `npm test` | **18 / 18 通过**；别名命中 `note === undefined` 断言；`tsc`、`vite build` 通过 |
| mock 扩展 E2E | `node run.mjs` | 原有 10 项 + 新增 2 项全部通过；共 12 项检查 |
| — UI-001/UI-002 | mock 返回旧式 `sponsor` 词典记录（带旧 `note`） | `.ev-defs` computed `list-style-type: none`、`padding-left: 0px`；`.ev-note` 数量 0；`ev-word=sponsor`、`Saved to Vocabulary · 牛津高阶` |
| — 扩展重载旧页 | 服务端调用 `chrome.runtime.reload()` 后点 Explain | 卡片 `data-code=EXTENSION_CONTEXT_INVALIDATED`、标题 “This page needs a refresh”、按钮 “Reload page”；点击后页面刷新并重新加载扩展，随后划词 Translate 成功；截图 `08-extension-reloaded.png` |
| GUI harness | `node gui-check.mjs` | 9 组通过；`.evp-sense-list` 无 marker/无缩进；旧历史记录 `idempotent` 的“已按原形 idempotent 查询。”提示不渲染 |
| 真实桥接词典 | `node dictionary-check.mjs` | 5 个词全部 `provider: dictionary`，`note === undefined`（含 `evolving` 别名）；3–65ms |
| 真实扩展 E2E | `node run-real.mjs` | 通过；`bound` 词典卡 629ms（无 `.ev-summary`/无 `.ev-note`、底部 `牛津高阶`）；Explain 10.5s、Ask 4.0s；几何断言通过（float 与选区不重叠）；历史 bound ×19 |
| 真实 RPC / CSP | `rpc-check.mjs --readonly` / `csp-check.mjs` | 通过；桥接 live 版本 `0.11.1` |

### 未验证 / 说明

- 自动化仍只在 Edge 上加载扩展；Chrome 需手动 Reload 后使用。
- 旧内容脚本的“失效检测”依赖 `chrome.runtime`（或 `lastError`/异常）失效；若浏览器直接卸载/禁用扩展导致旧脚本完全停止运行，则不会出现此提示卡（页面刷新即可）。
- 本轮测试新增历史记录（真实桥接词典 5 条 + 真实 E2E 的 bound 等）；测试后会继续累积，不影响功能。
