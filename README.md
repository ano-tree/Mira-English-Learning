# English Vocab · OpenCode

在浏览器网页里拖选英文，弹出操作卡片：**Copy / Translation / Explain / Ask AI**。翻译、讲解和追问会自动写入本地历史，并在 OpenCode Desktop 的 **Vocabulary** 侧边栏面板中查看。

这是一个适合“边读英文资料边积累”的个人英语学习插件：网页划词只是入口，历史是数据底座，后续会基于真实遇到的词和你的学习目标生成每日记忆卡。

**当前版本：M0（v0.1.0）** · [MIT License](LICENSE)

- 规格与验收契约：[docs/spec.md](docs/spec.md)
- 验收记录与已知限制：[docs/verification.md](docs/verification.md)
- 待办与后续需求：[docs/backlog.md](docs/backlog.md)
- 词典（M2）导入方案：[docs/dictionaries.md](docs/dictionaries.md)

## 功能

- **浏览器划词**：在 http/https 网页按住左键拖选英文（或双击选词），松开后弹出操作条。纯中文、空选区、超长文本（>600 字符）、输入框内选择不会触发。
- **Copy**：复制到剪贴板，不联网、不写历史。
- **Translation**：词头、英/美音标、按词性分组的释义、带中文翻译的词典风格例句、语境提示；短语/句子显示译文。当前由 AI 直接生成（见“已知限制”）。
- **Explain**：结合所在句、所在段落一键讲解单词/短语/句子；Markdown 展示。
- **Ask AI**：卡片底部输入追问，同一卡片内可连续追问。
- **选区高亮**：卡片打开期间用半透明蓝色覆盖层保持选区高亮；点击卡片、原生选区收起后仍可见。
- **防遮挡**：浮层根据选区位置自动放在上方或下方，水平/垂直方向夹在视口内，不覆盖选中的文字。
- **悬停 / 选中态**：鼠标悬停操作按钮时浅蓝高亮，当前打开的功能显示选中态；支持键盘 focus 和 `Esc` 关闭。
- **错误与重试**：桥接不可用、token 错误、AI 失败时显示可读错误卡和 Retry；失败请求不写历史。
- **Vocabulary 历史面板**（OpenCode Desktop）：按文本聚合、搜索、按类型筛选、按日期分组、查看详情、复制结果、显示连接信息；数据变更通过 RPC 事件通知并有 5 秒轮询兜底。
- **本地优先与安全**：历史存于 OpenCode 插件 storage；桥接只监听 `127.0.0.1`，接口需要 Bearer token，且只允许浏览器扩展来源。

![浏览器划词操作条与悬停态](docs/screenshots/01-toolbar-hover.png)

![真实模型生成的 Translation 结果卡](docs/screenshots/10-real-translation.png)

![Ask AI 卡片](docs/screenshots/05-ask.png)

![Vocabulary 历史面板（GUI harness）](docs/screenshots/20-gui-history.png)

![Vocabulary 翻译详情（GUI harness）](docs/screenshots/22-gui-detail-translation.png)

![扩展配对页](docs/screenshots/00-options.png)

## 环境要求

- OpenCode Desktop **2.5.1**（Windows；GUI 插件 API 目前是实验性的）
- Chrome / Edge（Manifest V3；自动化测试使用 Edge）
- Node.js **22+**（开发时使用 Node 26；原生 type stripping 跑测试）

## 安装

### 1. OpenCode 插件

```bash
git clone https://github.com/ano-tree/opencode-english-vocab.git
cd opencode-english-vocab/packages/plugin
npm install
npm run build          # 生成 dist/gui-experimental.cjs
npm test               # 单元 / 集成测试
```

在全局配置 `~/.config/opencode/opencode.json`（Windows 为 `%USERPROFILE%\.config\opencode\opencode.json`）加入插件：

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-english-vocab/packages/plugin",
      "options": {
        "bridgePort": 37821,
        "bridgeToken": "replace-with-a-long-random-token"
      }
    }
  ]
}
```

Windows 路径示例：`"D:/path/to/opencode-english-vocab/packages/plugin"`。

- 保存后 OpenCode 会自动重载插件，无需重启。
- `bridgeToken` 可省略：插件会随机生成并保存到插件 storage，之后在 Vocabulary 面板的连接信息里查看/复制。
- 插件会按 OpenCode 的“位置”加载多次，但同进程内只启动**一个**本地桥接（默认 `127.0.0.1:37821`，被占用时顺延到 37830）。
- AI 调用走 OpenCode **当前默认模型**（`ctx.experimental.generate.text`），不需要在扩展或插件里额外配置 API key。

验证桥接：

```bash
curl http://127.0.0.1:37821/v1/health
# {"ok":true,"name":"english-vocab-bridge","version":"0.1.0","port":37821}
```

### 2. 浏览器扩展

扩展源码在 `packages/extension/`，纯 JS 无需构建，直接用“加载已解压的扩展程序”加载：

1. 打开 `edge://extensions` 或 `chrome://extensions`，开启“开发人员模式”。
2. 点击“加载解压缩的扩展”，选择仓库里的 `packages/extension` 目录。
3. 点击扩展图标（或右键 → 扩展选项）打开配对页。
4. 在 OpenCode 任意会话里按 `Ctrl+Alt+V`（命令面板中的 **Open Vocabulary**），或点侧边栏 **+** → **Vocabulary**，打开 Vocabulary 面板。
5. 点击面板右上角的连接图标，复制 **Bridge URL** 和 **Token**，粘贴到扩展配对页，点击“保存并测试连接”。

> 每个浏览器/用户配置文件的 token 各自保存在 `chrome.storage.local` 中，Chrome 和 Edge 需要各自配对一次。

> 如果浏览器里还装着其它划词扩展，或 Edge 开启了选中文本“迷你菜单”，请关闭它们，避免两个浮层同时出现。我们的扩展无法、也不会屏蔽浏览器原生菜单或第三方扩展的浮层。

## 使用说明

拖选英文后：

- 操作条：`Copy`、`Translation`、`Explain`、`Ask AI`。点击卡片外、按 `Esc`、滚动页面或改变窗口大小时关闭卡片并清除高亮。
- 请求会带上选区所在句、所在段落（截断）以及页面标题/URL。
- 命中相同文本的多次查询会各记一条事件，历史列表聚合显示次数、最近动作与时间。
- 卡片底部 `Saved to Vocabulary` 表示已写入历史。

## 项目结构

```text
.
├─ packages/
│  ├─ plugin/                 # OpenCode 插件（server + GUI）
│  │  ├─ src/index.ts         # server 入口：storage、AI 适配、单例桥接、RPC、清理
│  │  ├─ src/rpc.ts           # RPC 契约（status / historyList / historyGet / setGoal / historyChanged）
│  │  ├─ src/gui.tsx          # Vocabulary 面板、连接信息、命令与侧边栏菜单项
│  │  ├─ src/core/            # types / constants / text / store / prompts / service / bridge
│  │  ├─ dist/gui-experimental.cjs
│  │  ├─ test/                # node:test 单元与集成测试、GUI harness
│  │  └─ vite.config.ts
│  └─ extension/              # Chrome / Edge MV3 扩展（无需构建）
│     ├─ manifest.json
│     ├─ content.js           # 划词、浮层、高亮、结果卡、复制、Markdown、追问
│     ├─ background.js        # 桥接发现、配对配置、带 token 的请求
│     ├─ options.html/css/js  # 配对与连接测试页面
│     └─ icons/
├─ scripts/make-icons.py      # 生成扩展 PNG 图标
├─ docs/                      # 规格、验收、待办、词典方案、截图
└─ tools/e2e/                 # Playwright 端到端、真实模型、RPC、GUI harness、CSP 检查
```

## 数据与安全

- 持久化在 OpenCode 插件 storage：`profile`（学习目标，首次启动写入默认目标）、`settings`（bridgeToken）、`history/events`（最多 2000 条，超出丢弃最旧）。
- 每次成功的 `translate` / `explain` / `ask` 记录一条事件；写入在服务内串行化。损坏的历史 JSON 会先备份到 `history/events/corrupt/<时间戳>` 再按空历史处理。
- 桥接只监听 `127.0.0.1`；除 `GET /v1/health` 外均需要 `Authorization: Bearer <token>`；带 `Origin` 的请求只允许 `chrome-extension://` / `edge-extension://` / `moz-extension://`，其它来源返回 403。
- 页面上下文只在点击 Translation / Explain / Ask AI 时发送给 OpenCode 配置的模型；Copy 不联网、不写历史。
- 词典原始文件仅供个人本地使用，不随仓库分发；`data/` 已加入 `.gitignore`。

## 测试

```bash
# 1) 插件单元/集成测试、类型检查、GUI 打包
cd packages/plugin
npm test
npx tsc --noEmit
npx vite build

# 2) 真实 RPC 只读检查（需要 OpenCode 正在运行，不新增历史）
cd ../../tools/e2e
node rpc-check.mjs --readonly

# 3) 扩展 UI 端到端（Edge + mock 桥，不调用真实 AI、不污染真实历史）
node run.mjs

# 4) GUI 面板 harness（Edge headless）
node gui-check.mjs

# 5) 严格 CSP 页面下的卡片样式与高亮
node csp-check.mjs

# 6) 真实插件 + 真实 AI 模型端到端（会新增历史记录）
node run-real.mjs
```

`tools/e2e/` 依赖 `playwright-core`，默认使用本机安装的 Microsoft Edge（`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`，如路径不同请改脚本中的 `executablePath`），不下载浏览器。浏览器自动化加载扩展使用 Edge，因为 Chrome 137+ 品牌版已禁用 `--load-extension` 命令行开关；Chrome 用户请按上文手动加载。`run.mjs` 的 mock 桥使用 37835 端口，避免与真实插件冲突。

## 已知限制与路线图

- **M0 的 Translation 由 AI 直接生成**（卡片标注 `AI`），不是牛津/韦氏数据，因此单次请求通常需要数秒到二十秒；本地词典导入与“词典优先”已记录在 [docs/backlog.md](docs/backlog.md)（BUG-001 / PERF-001）。
- 结果卡词义前的列表圆点样式调整已记录在 [docs/backlog.md](docs/backlog.md)（UI-001）。
- AI 请求非流式；扩展有加载动画与 95 秒超时。Ask AI 在卡片内可连续追问，但历史里每次问答是独立事件。
- OpenCode GUI 插件 API 仍为实验性，升级 OpenCode 后需要重新 `tsc`、构建并运行 GUI 检查。
- 暂未实现：PDF 划词、每日 10 张记忆卡与复习算法、学习目标设置界面、发音播放、清空历史。
- 跨位置 RPC 事件投递不稳定，Vocabulary 面板用 5 秒轮询与窗口聚焦刷新保证最终一致。

后续顺序：本地词典导入 + 词典优先翻译（顺带去掉词义圆点）→ 学习目标/清空历史设置 → Explanation 流式输出 → 每日 10 张记忆卡 → PDF 采集适配器。

## License

[MIT](LICENSE) © 2026 ano-tree
