# 英语学习插件 · M0 规格

> 状态：M0 已实现并验收（v0.1.0）；v0.11.0 已实现“本地词典优先翻译”；v0.11.1 已修复 UI-001（去词义圆点）、UI-002（去别名提示）与旧扩展页面友好刷新提示（见 `docs/verification.md` 的 v0.11.0 / v0.11.1 章节）。日期：2026-12-18。后续需求见 `docs/backlog.md`。

## 1. 交付边界

**目标**：在浏览器网页里拖选英文文本后弹出操作卡片，可复制、翻译、讲解、追问 AI；所有成功操作写入本地历史，并能在 OpenCode Desktop 的 Vocabulary 面板里查看。

**M0 交付物**

1. `packages/extension/`：Chrome / Edge（Manifest V3）浏览器扩展。拖选英文后弹出 Shadow DOM 浮层卡片：
   - 操作栏：Copy / Translation / Explain / Ask AI
   - Translation 结果卡：词头、英/美音标、词性分组释义、词典风格例句（英+中）
   - Explain 结果卡：结合上下文的 Markdown 讲解
   - Ask AI：在结果卡底部输入追问，单轮回答并记录
   - 悬停/选中态高亮；原始选区在卡片打开期间保持高亮；错误与重试状态
2. `packages/plugin/`：OpenCode 插件（V2，目标 2.5.1）
   - server 部分：本地 HTTP 桥（`127.0.0.1`，Bearer token，仅允许扩展来源）、AI 翻译/讲解/追问、历史存储
   - GUI 部分：OpenCode Desktop 会话侧边栏的 **Vocabulary** 面板（搜索、类型筛选、按日期分组、查看详情、显示配对信息）
3. `docs/dictionaries.md`：词典文件清单与导入方案（导入本身属于 M2）。
4. 全局安装配置与 README 使用说明。

**环境**：Windows、OpenCode Desktop 2.5.1、Chrome 与 Edge。AI 复用 OpenCode 当前默认模型。

**明确不做（M0 之外）**

- 词典文件解析与离线查词（牛津/韦氏/搭配词典）——M2；词典文件由使用者本地提供，不随仓库分发（见 `docs/dictionaries.md`）。
- PDF 采集——以后用新的采集适配器实现。
- 每日 10 张记忆卡、复习算法、学习目标设置界面、发音播放。
- 账号、云同步、多设备。

## 2. 数据模型（持久化在 OpenCode 插件 storage）

- `profile`: `{ goal: string, updatedAt: string }`；首次启动写入用户给定目标。
- `settings`: `{ bridgeToken?: string }`
- `history/events`: `HistoryEvent[]`，上限 2000 条，超出丢弃最旧。
  - `id`, `text`, `normalized`, `type: word|phrase|sentence`, `action: translate|explain|ask`
  - `result`: TranslationResult | ExplainResult | AskResult
  - `context?`: `{ sentence?, paragraph?, before?, after? }`
  - `source?`: `{ url?, title?, app? }`
  - `createdAt` (ISO)
- `TranslationResult`: `kind: "translation"`, `text`, `type`, `headword`, `phonetic?: { uk?, us? }`, `translation`, `senses: { partOfSpeech, definitions: string[] }[]`, `examples: { en, zh }[]`, `note?`, `provider`, `createdAt`
- `ExplainResult`: `kind: "explain"`, `text`, `markdown`, `provider`, `createdAt`
- `AskResult`: `kind: "ask"`, `text`, `question`, `markdown`, `provider`, `createdAt`

历史列表按 `normalized` 聚合：`{ key, text, type, count, lastSeenAt, preview, latestEventId }`，按最近时间倒序。

## 3. 不变量（硬规则）

- **INV-1 触发**：在普通 http/https 页面按住左键拖选并松开，选区包含至少一个英文字母且不含 CJK 字符、去空白后长度 1–600，必须弹出操作卡片。空选区、纯中文、纯数字/符号不得弹出。
- **INV-2 关闭**：点击卡片外任意位置、按 Esc、滚动页面或窗口尺寸变化时，卡片与其高亮必须关闭/清除。
- **INV-3 保留高亮**：卡片打开期间，原选区必须保持可见高亮；点击卡片、原生选区被浏览器收起后高亮仍不得消失。实现改为 Shadow DOM 内的 fixed 半透明覆盖矩形（按 `range.getClientRects()` 生成），不依赖页面 CSP 或 CSS Custom Highlight API（后者在内容脚本隔离世界中与页面主世界注册表不互通，2026-12-17 实测 `CSS.highlights.has` 在主世界为 false）。
- **INV-4 防遮挡**：浮层根据选区矩形定位在选区上方（空间不足时下方），水平居中并夹在视口内（边距 8px）；任何状态下（工具栏、加载中、结果卡）不得移出视口或覆盖选区本身。
- **INV-5 悬停/选中态**：操作按钮 hover 时必须有浅蓝色背景高亮；加载中/显示中的操作按钮必须显示选中态；键盘 focus-visible 可见。
- **INV-6 Copy**：点击 Copy 必须把选中文本原样（仅折叠首尾空白）写入剪贴板；成功显示 "Copied"，不关闭卡片、不写历史。
- **INV-7 Translation**：点击后显示加载骨架；成功后显示词头、音标（单词必有 UK/US 至少一项）、释义分组、例句；卡片底部显示 "Saved to Vocabulary"。AI/桥失败时显示错误信息与 Retry，不写历史。
- **INV-8 Explain**：带上选区上下文（所在句/段、页面标题、URL）请求讲解，显示 Markdown 渲染结果；成功后写入历史。
- **INV-9 Ask AI**：结果卡显示输入框与 Send；提交非空问题后带上上下文与选中文本请求回答；成功后写入历史并保留可继续追问的输入框。
- **INV-10 记录**：每次成功的 translate/explain/ask 必须新增一条历史事件，重复同一文本产生新事件并在聚合中 count+1。
- **INV-11 历史面板**：OpenCode Desktop 会话侧边栏 Vocabulary 面板必须列出历史（文本、类型、次数、预览），支持搜索、类型筛选（All/Words/Phrases/Sentences）、点击查看详情（原文、结果、上下文、来源）；桥接返回的配对信息（URL + token）可查看与复制。可通过命令面板命令 `english-vocab.open`（默认键位 `Ctrl+Alt+V`，显示名 "Open Vocabulary"）或侧边栏 **+** 菜单 → Vocabulary 打开。
- **INV-12 安全**：桥接只监听 `127.0.0.1`；`/v1/health` 无需鉴权，其余 `/v1/*` 必须校验 `Authorization: Bearer <token>`，缺失/错误返回 401；带 `Origin` 的请求只允许 `chrome-extension://` / `edge-extension://` / `moz-extension://`，其它 Origin 返回 403。
- **INV-13 存储健壮**：storage 中无历史时列表返回空且不报错；历史 JSON 损坏时服务不得崩溃（降级为空并保留恢复空间）；并发成功请求不得丢失事件（服务内串行化写入）。
- **INV-14 扩展离线**：桥不可达时扩展不得崩溃；显示可操作的错误信息（提示检查 OpenCode 或打开扩展选项配对）。桥端口变化时扩展在 37821–37830 内自动发现。
- **INV-15 复用模型**：AI 调用不新增 API key，使用 OpenCode 当前默认模型。

## 4. 验收清单

| 编号 | 步骤 | 通过条件 |
|---|---|---|
| A1 | 打开测试页，拖选英文单词，松开 | 卡片出现在选区附近；INV-1/4 满足；原选区保持高亮 |
| A2 | 拖选中文/空/超长文本 | 不出现卡片 |
| A3 | 鼠标悬停各按钮；点击 Esc、点击空白处、滚动 | 按钮浅蓝高亮；卡片关闭，高亮清除 |
| A4 | 点击 Copy，读取剪贴板 | 剪贴板等于选中文本；按钮显示 Copied；卡片仍在 |
| A5 | 点击 Translation | 先骨架后结果：含词头、音标、释义、例句、Saved to Vocabulary |
| A6 | 断桥/错误 token 时点击 Translation | 错误卡含可读原因和 Retry；恢复后 Retry 成功 |
| A7 | 选中句子点击 Explain | 结果显示结合上下文的讲解（含结构/语境说明） |
| A8 | 点击 Ask AI，输入问题并发送 | 显示回答；历史新增 ask 记录 |
| A9 | 重复翻译同一单词两次；打开 OpenCode Vocabulary 面板 | 列表出现该词 count=2；搜索/筛选/详情可用 |
| A10 | 单测：无历史、损坏历史、并发写入、鉴权、Origin 校验、端口发现 | 全部通过 |
| A11 | 真实 OpenCode 2.5.1 加载插件，桥 `/v1/health` 返回 OK；日志无插件加载错误 | 通过 |
| A12 | 真实扩展（Chrome/Edge）加载，配对后完成 A1–A8 | 通过 |

## 5. 优先级

- **硬要求**：INV-1 至 INV-14、A1–A11。
- **可协商**：卡片精确视觉像素、Ask AI 多轮、动画细节。
- **可选**：A12 中两种浏览器都截图验证（至少完成一种，另一种给出加载方式）。

## 6. 不在场测试（可能误解处与补充）

- "上下文" 指选区所在句 + 所在块级元素文本（截断到约 400 字符），不是整页；扩展必须传 `context.sentence/paragraph`。
- "词典风格例句" 在 M0 由 AI 生成并标注 `provider: "ai"`，不得宣称来自牛津/韦氏。
- "短语/句子" 与单词共用 `TranslationResult`：短语/句子 `senses` 可为空，`translation` 为译文，`examples` 可为空。
- "重复操作" 只有成功请求写历史；Copy 不写；失败的翻译不写。
- 扩展无法关闭浏览器自身或其它扩展的选区菜单，这是用户侧设置（关闭其它划词扩展 / Edge 迷你菜单）；本规格只保证自身卡片不覆盖选区。
