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
| `10-real-translation.png` | **真实模型**翻译 `bound` |
| `11-real-explain.png` | **真实模型** Explain |
| `12-real-ask.png` | **真实模型** Ask 追问 |
| `20-gui-history.png` | GUI harness 历史列表（浅色） |
| `21-gui-detail-ask.png` | GUI Ask 详情 |
| `22-gui-detail-translation.png` | GUI 翻译详情 |
| `23-gui-connect.png` | GUI 连接信息（token 默认隐藏） |
| `24-gui-dark.png` | GUI 暗色主题 |
