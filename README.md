# English Learning

Windows 独立桌面软件：用 Quiet Folio（静页本）纸页风格整理每天读英文时查过的词、短语与句子；浏览器扩展负责网页划词（Copy / Translation / Explain / Ask AI）。

**当前版本：v0.22.0** · [MIT License](LICENSE)

> 旧版 OpenCode 插件 `v0.11.1` 已冻结并保留在 `packages/plugin`（与 tag `v0.11.1`），新的独立桌面软件在 `apps/desktop`。

## 当前进度（v0.22.0）

- **M0**：Electron 运行时、本地词典 SQLite、扩展协议兼容、OpenCode Go 真实 API 与两种接口格式验证。
- **M1**：独立软件骨架、本地 SQLite 数据与串行写入、日志脱敏、本地桥接与 Pairing 基础状态、旧版历史/Goal/Token 导入与核对。
- **M2**：History 完整页面：搜索、All / Words / Phrases / Sentences 筛选与计数、右侧详情卡、Note / 语境 / 来源、Copy result、加载/空/错误状态、窗口聚焦与桥接写入实时刷新。
- **M3**：Goal 学习目标（模板/字数/保存/重启保留）；Dictionary 真实词典统计、三张词典卡与本地词典路径管理；模型设置（6 家预置模板 + 自定义供应商、API Key 系统加密存储与按需回显、模型列表、默认模型、测试连接、错误分类、端口占用提示）；OpenAI Chat Completions 与 Anthropic Messages 适配器与网络失败自动重试一次。
- **M4**：扩展端到端 Translation / Explain / Ask 接入软件默认模型与加密 API Key；词典优先翻译保持不变；AI 失败返回可读错误且不写坏历史；扩展文案更新为 English Learning 独立软件。
- **代理与本机直连**：Pairing 页检测 Windows 系统代理绕过名单，支持只在备份后追加 `127.0.0.1` / `localhost`，并提供扩展连接失败时的代理排查提示。
- **M5**：Pairing 完善：扩展心跳（版本与最近活动）、Token 显示/隐藏/复制/重新生成（确认弹窗与旧 Token 立即失效）、错误 Token 反馈、排错步骤与端口切换提示。
- **界面清理与本地词典**：全项目滚动条滚动时出现、静止后隐藏；取消自述性说明与样板文案；网络代理卡片精简；侧栏只留版本号与设置；Dictionary 支持添加 MDX / SQLite 词典（选择文件或扫描文件夹批量添加），新增词典参与本地查询，底部卡片只保留修改默认路径。
- **M6 Learning**：全英文 `Cards / Practice / Mistakes` 学习模块；AI 每日选词最多 10 张新卡（短语少量精选、同一天缓存、空 History 不调用 AI），卡片使用本地词典真实音标/释义/例句/来源；FSRS 风格调度（认词与拼写分开）；卡片 3D 翻面与四档评分、Again/Hard 当轮重排、Too easy/Skip、右侧 Today 进度卡；Practice 先做全部选择题（英→中四选一）再做全部拼写题（中→英），错题优先重做留在各自阶段、右侧进度卡遮罩拼写答案，每日基础题上限 100（选择 50 + 拼写 50）；错题本支持单条 Mark mastered 与 Clear all 确认清空；支持本机 Windows 语音朗读与英文空态/错误重试。
- **A1 History 管理**：History 支持选择模式（复选框、全选/取消全选、批量制作单词卡片、删除所选并确认记录/事件数量）；单词记录右键菜单支持 `制作单词卡片` 与 `删除`；手动卡片使用本地词典真实快照、不依赖 AI、已有同词自动跳过，History 删除后卡片快照仍保留并可在 Learning 使用。
- **A2 Dictionary 管理**：词典卡片可点击选中，右键支持 `设为主词典` / `删除`；主词典可替换为添加的 MDX/SQLite 词典或内置韦氏/牛津，查询优先级、来源标签与桥接翻译同步变化；删除内置词典只隐藏不删原文件，删除添加词典只删应用副本不碰原始文件；删除当前主词典自动回退下一个可用词典或回退 AI；设主词典/删除前自动写配置备份；重启保留。
- 已记入后续计划：M7 打包发布。

## 目录结构

```text
apps/desktop/          # 独立桌面软件（Electron + 原生 HTML/CSS/JS + node:sqlite）
  src/main.mjs         # 主进程：窗口、IPC、桥接、数据目录
  src/preload.cjs      # 安全 IPC 暴露
  src/core/            # 本地数据库、历史查询、旧数据导入、日志、桥接运行时
  src/renderer/        # B2 Quiet Folio 界面
  scripts/             # 命令行工具（如 import-legacy）
  test/                # node:test 单元/回归测试
packages/extension/    # Chrome / Edge MV3 浏览器扩展（划词）
packages/plugin/       # 旧版 OpenCode 插件（已冻结，仅作参考与核心逻辑来源）
scripts/               # 本地词典 MDX → SQLite 导入脚本
docs/                  # 词典实现等文档
```

## 本地运行桌面软件

环境：Windows 10/11 x64、Node.js 26+（开发时使用 Node 26.13.1）。

```powershell
cd apps\desktop
npm install
npm test        # 自动检查
npm start       # 启动独立窗口
```

- **数据目录**：默认 `%APPDATA%\EnglishLearning\`（`english-learning.sqlite`、`logs\app.log`、`backups\`）；可由环境变量 `ENGLISH_LEARNING_DATA_DIR` 指向任意其它盘/目录。
- **旧版数据导入**：首次打开且本地无历史时，History 页会提示导入旧版 OpenCode 记录（导入前自动热备份旧库并核对事件、聚合、Goal、Token）；也可运行 `cd apps\desktop && npm run import-legacy`。重复导入会被拒绝。
- **本地词典**：可选但推荐。把 MDX 词典导入为 `data/dictionaries/dictionary.sqlite`（git 忽略，不随仓库分发），导入脚本与说明见 [docs/dictionaries.md](docs/dictionaries.md)。词典只读、短连接查询，不上传网络。
- **本地桥接**：软件启动后在 `127.0.0.1:37821` 启动桥接（端口被占用时顺延），关闭软件即停止；Pairing 页显示真实状态、Bridge URL 与配对 Token（默认掩码，点击眼睛显示，离开页面/失焦重新遮罩）。

## 浏览器扩展配对

1. 在 Edge / Chrome 打开 `edge://extensions` 或 `chrome://extensions`，开启开发人员模式，选择“加载解压缩的扩展”并选中仓库里的 `packages/extension`。
2. 启动桌面软件，打开左侧 **Pairing** 页，复制 **Bridge URL** 与 **Token**（点眼睛显示后复制）。
3. 在扩展选项页填入并点击“保存并测试连接”；之后在任意 http/https 网页划选英文即可使用。

## 数据与安全

- 所有学习历史、目标、设置保存在本机 SQLite；不联网、不做云同步。
- 日志中的 API Key、Bearer Token、32 位桥接 Token 自动脱敏；数据库/日志/备份不提交仓库。
- 旧版备份只保留在本地 `backups/`；`data/`、`docs/local/` 等均被 git 忽略。
- 浏览器扩展划词协议只监听 `127.0.0.1`，除 `/v1/health` 外需要 Bearer Token，并限制扩展 Origin。

## 测试

```powershell
cd apps\desktop
npm test
```

覆盖：本地 SQLite 建表/WAL/串行写入、旧数据导入备份与核对/拒重复、History 查询/搜索/筛选、旧 store 聚合与 2000 条上限、损坏数据降级、日志脱敏、桥接翻译与数据库备份、桥接写入通知、Goal/词典/模型设置/扩展 AI 运行时/Pairing/代理、Learning FSRS 调度与每日选词、Practice 排题与上限、错题本与重启持久化。
