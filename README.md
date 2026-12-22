# Mira

**Mira** 是一款 Windows 英语学习桌面软件：在网页上划选英文，随手查词、翻译、看讲解或追问 AI；所有查过的词、短语和句子自动整理成 History，并可以用本地词典和 AI 生成学习卡片、做选择题与拼写练习。

界面采用 Quiet Folio（静页本）纸页风格，数据保存在你自己的电脑里。

**当前版本：v1.01.0** · [MIT License](LICENSE)

**下载安装包**：[GitHub Releases](https://github.com/ano-tree/Mira-English-Learning/releases/latest) · [Mira-Setup-1.01.0.exe](https://github.com/ano-tree/Mira-English-Learning/releases/download/v1.01.0/Mira-Setup-1.01.0.exe) · [Mira-v1.01.0-win-x64.zip](https://github.com/ano-tree/Mira-English-Learning/releases/download/v1.01.0/Mira-v1.01.0-win-x64.zip) · [更新说明](#更新说明)

---

## 界面预览

> 以下截图使用演示数据，仅用于展示界面与功能。

| History 划词历史 | Goal 学习目标 |
| --- | --- |
| <img src="docs/screenshots/01-history.png" alt="History 划词历史" width="520"> | <img src="docs/screenshots/02-goal.png" alt="Goal 学习目标" width="520"> |
| **Learning · Cards 学习卡片** | **翻面查看释义与评分** |
| <img src="docs/screenshots/03-learning-cards.png" alt="Learning 卡片正面" width="520"> | <img src="docs/screenshots/04-learning-cards-meaning.png" alt="Learning 卡片背面" width="520"> |
| **Learning · Practice 练习** | **Learning · Mistakes 错题本** |
| <img src="docs/screenshots/05-learning-practice.png" alt="Learning Practice" width="520"> | <img src="docs/screenshots/06-learning-mistakes.png" alt="Learning Mistakes" width="520"> |
| **Dictionary 本地词典** | **模型设置** |
| <img src="docs/screenshots/07-dictionary.png" alt="Dictionary 本地词典" width="520"> | <img src="docs/screenshots/08-model-settings.png" alt="模型设置" width="520"> |

---

## 主要功能

### 📖 History · 划词历史

- 自动保存每一次查过的单词、短语和句子，按时间倒序整理。
- 支持搜索、按 `All / Words / Phrases / Sentences` 筛选。
- 右侧详情显示音标、释义、例句、当时语境、来源，支持 `Copy result` 一键复制。
- 支持选择模式：全选、取消全选、批量删除；单词和词组可以右键 **制作单词卡片** 或 **删除**。
- 制作卡片优先使用本地词典的真实音标、释义和例句；本地词典没有收录时，自动使用 History 中保存的 AI 翻译结果与语境生成卡片，不额外消耗 AI 调用次数。

### 🧠 Learning · 学习卡片

Learning 页面为全英文学习界面，分为三个页签：

- **Cards**：每天根据 History 和你的 Goal，由 AI 选出最多 10 个新词/短语生成卡片；卡片使用本地词典的真实数据。点击卡片或按空格翻面，按 `1–4` 或点击四档评分：`Again / Hard / Good / Easy`；支持 `Too easy / Skip`、发音朗读和右侧 `Today` 进度卡。
- **Practice**：先做全部选择题（看英文选中文释义），再做全部拼写题（看中文拼写英文）。拼写阶段右侧进度卡会用 `••••••` 遮住答案；答错自动进入错题本并获得更高复习优先级。
- **Mistakes**：只收集 Practice 中的错题，显示你的答案与正确答案；可以单条 `Mark mastered`，或 `Clear all` 一键清空。

记忆调度采用 FSRS 风格算法，认词和拼写分别记录熟练度；短语卡片只考选择题，不考拼写。

### 🎯 Goal · 学习目标

填写你的英语学习目标（最多 1000 字），也可以直接从模板开始。保存后会用于每日学习卡片的选词，并保存在本地数据库中。

### 📚 Dictionary · 本地词典

- 显示本地词典的条目数、别名数、搭配数和占用大小。
- 支持添加新的 **MDX** 或 **SQLite** 词典文件，也支持扫描文件夹批量添加。
- 点击词典卡片可选中；右键可 **设为主词典** 或 **删除**。
- 删除内置词典只会从软件中隐藏，不会删除原始文件；删除添加的词典只会删除应用管理的副本，不会碰你的原始文件。删除当前主词典时会自动回退到下一个可用词典。
- 设置主词典或删除前会自动生成配置备份。
- **添加新词典** 卡片始终排在其他词典卡片最后。

本地词典完全离线查询；没有本地词典时，查词会走 AI 翻译。

### 🤖 AI 模型设置

- 预置多家供应商模板：OpenCode Go（默认推荐）、DeepSeek、Kimi / Kimi Code、MiniMax、阿里云百炼、智谱 BigModel，也支持创建自定义供应商。
- 支持 `OpenAI Chat Completions` 与 `Anthropic Messages` 两种 API 格式，可填写 Base URL、API 格式、API Key，管理模型列表并选择全局默认模型。
- API Key 使用 Windows 系统加密存储，数据库只记录“是否已保存 Key”；界面默认掩码，点击眼睛可临时查看。
- 支持测试连接，错误提示会区分鉴权失败、地址/格式错误、限流、超时和网络问题；连接级网络失败会自动重试一次。

### 🔌 浏览器扩展 · 网页划词

Mira 自带一个适用于 Edge / Chrome 的划词扩展，划选网页上的英文后可：

- **Copy**：复制原文
- **Translation**：翻译（有本地词典时优先查词典）
- **Explain**：用 AI 讲解词义和用法
- **Ask AI**：继续追问

每次查询都会自动写入 Mira 的 History。

### 🖥️ 托盘、备份与稳定性

- 点击窗口关闭按钮会最小化到系统托盘，桥接继续运行；右键托盘图标可重新打开或 **退出**。
- 设置 → 数据：支持 **开机自动启动**、手动 **备份数据库**、查看备份列表并一键恢复；恢复前会自动再备份当前数据库并重新加载界面。
- 异常退出后再次启动，会提示从最近备份恢复或继续使用。
- 日志中的 API Key、Bearer Token、桥接 Token 自动脱敏，超过 2 MB 自动轮转。
- 桥接只监听 `127.0.0.1`，除健康检查外都需要 Bearer Token，并校验扩展来源。

### 🧭 首次启动向导与「使用向导」

- 全新安装第一次打开 Mira 时会进入首次启动向导：**欢迎 → 连接 AI（默认推荐 DeepSeek）→ 本地词典（可跳过）→ 马上试一次 → 完成**。
- AI 步骤只显示供应商选择、API Key 输入、测试连接和获取 Key 链接；`Base URL`、`API 格式`、模型列表仍只在 设置 → 模型设置 中显示。
- 试用步骤只在向导里预览真实结果，**不会写入 History**；没有配置 AI 也没有本地词典时会明确提示，不会伪造结果。
- 中途关闭窗口到托盘或完全退出后再次打开，会继续上次未完成的步骤；完成后不会反复弹出向导。
- 老用户升级或已有数据不会被首次向导打断；旧版 OpenCode 数据也沿用原来的导入入口。
- 设置中新增 **使用向导** 页：随时查看 AI / 本地词典 / 浏览器扩展 / 学习目标状态、阅读使用教程，或主动重新打开向导回放（不会改变已完成状态）。
- 安装包已附带浏览器扩展文件夹；向导和引导页提供 3 步加载说明，以及 **复制地址并打开 Edge / Chrome / 打开扩展文件夹 / 复制路径** 按钮（浏览器出于安全限制不能让外部程序直接打开 `edge://extensions`，所以按钮会复制扩展页地址并打开浏览器，再在地址栏按 `Ctrl+L`、`Ctrl+V` 粘贴回车）。自动配对将在后续版本提供，目前仍按 Pairing 页的 Bridge URL 与 Token 手动配对。

---

## 系统要求与运行环境

| 项目 | 要求 |
| --- | --- |
| 操作系统 | **Windows 10 / 11（64 位）**；macOS、Linux 暂不支持 |
| 安装版 / 便携版 | 无需安装 Node.js，解压或安装后直接运行 |
| 源码运行 / 自行打包 | Node.js **26 或更高版本** + npm |
| 浏览器扩展 | Microsoft Edge 或 Google Chrome（Manifest V3） |
| 语音朗读 | Windows 自带英文语音（SAPI en-US） |
| 自定义 MDX 词典导入（可选） | Python 3.11+，并安装 `scripts/requirements.txt` 中的依赖（`readmdict`、`beautifulsoup4`、`lxml`）；导入 SQLite 词典不需要 Python |
| AI 功能（可选） | 需要网络和你在对应供应商申请的 API Key；不配置时仍可手动使用本地词典与本地学习数据 |

---

## 安装 Mira

### 方式一：使用安装包（推荐）

前往 [GitHub Releases](https://github.com/ano-tree/Mira-English-Learning/releases/latest) 下载 [Mira-Setup-1.01.0.exe](https://github.com/ano-tree/Mira-English-Learning/releases/download/v1.01.0/Mira-Setup-1.01.0.exe)（或使用你已有的同名文件）：

1. 双击 `Mira-Setup-1.01.0.exe`。
2. 如果 Windows 弹出 SmartScreen 提示（提示“Windows 已保护你的电脑”），点击 **更多信息 → 仍要运行**。当前安装包没有购买商业代码签名，这属于正常提示。
3. 安装程序会自动把 Mira 解压安装到 `%LOCALAPPDATA%\Programs\Mira`，并在**桌面**和**开始菜单**创建 **Mira** 快捷方式。
4. 安装完成后会自动启动 Mira。之后双击桌面的 **Mira** 图标即可打开。

> 以后更新版本时，重新运行新版本安装包即可，原有学习数据保存在数据目录中，不会被覆盖。

### 方式二：使用便携版压缩包

前往 [GitHub Releases](https://github.com/ano-tree/Mira-English-Learning/releases/latest) 下载 [Mira-v1.01.0-win-x64.zip](https://github.com/ano-tree/Mira-English-Learning/releases/download/v1.01.0/Mira-v1.01.0-win-x64.zip)（或使用你已有的同名文件）：

1. 右键压缩包 → **全部解压缩**，解压到一个固定文件夹（例如 `D:\Apps\Mira`）。
2. 进入解压后的文件夹，双击 `Mira.exe` 即可运行。
3. 请保留整个文件夹，不要只把 `Mira.exe` 单独复制出来。

便携版不会创建桌面快捷方式；你可以右键 `Mira.exe` → 发送到 → 桌面快捷方式。

### 方式三：从源码运行或自行生成安装包

适合想自己构建或修改源码的用户：

1. 安装 **Node.js 26+**：前往 [nodejs.org](https://nodejs.org/) 下载 Windows Installer（64 位）并按提示安装。
2. 下载本项目源码（GitHub 页面 → `Code` → `Download ZIP`，或使用 `git clone`）。
3. 在项目根目录打开 **PowerShell**，运行：

```powershell
cd apps\desktop
npm install
npm start
```

4. 运行测试（可选）：

```powershell
cd apps\desktop
npm test
```

5. 生成 Windows 安装包与便携版（可选）：

```powershell
# 在项目根目录执行
node scripts\package-windows.mjs
```

生成的文件位于 `dist\`：

- `dist\Mira-v1.01.0-win-x64\`：便携版目录，双击里面的 `Mira.exe`
- `dist\Mira-v1.01.0-win-x64.zip`：便携版压缩包
- `dist\Mira-Setup-1.01.0.exe`：自解压安装包

可选参数：`--no-dictionary` 不打包本地词典；`--no-installer` 只生成便携版和 zip；`--python-deps <目录>` 打包自定义 MDX 解析所需的 Python 依赖。浏览器扩展文件夹（仅运行文件，不含任何个人配置或密钥）始终会打包到 `resources\app\extension`。

> 公开仓库和 Release 下载包**不内置第三方版权词典**，安装即可使用全部学习功能；如需离线词典，请在 Dictionary 页面添加你自己的 SQLite / MDX 词典，或参考 [docs/dictionaries.md](docs/dictionaries.md)。从源码打包时，若你本机存在 `data\dictionaries\dictionary.sqlite` 并想打进本地安装包，脚本会自动复制。

---

## 快速上手

### 第 0 步：首次启动向导

第一次打开 Mira 会自动进入欢迎页，按 5 步完成基础配置即可：

1. **欢迎** → 点击 **开始使用**。
2. **连接 AI 服务**：默认推荐 **DeepSeek**；点击 **获取 API Key** 去官网申请，粘贴 Key 后点 **测试并继续**。成功后会自动选好默认模型。也可以点 **使用其他 AI 服务** 切换，或先点 **稍后设置**。
3. **本地词典**（可选）：可点击 **选择词典文件** 添加自己的 SQLite / MDX 词典，或点 **稍后再说** 跳过。
4. **马上试一次**：输入英文单词或句子，点 `Translate` 或 `Explain` 预览真实结果；预览不会写入 History。
5. **完成**：确认状态清单，点击 **开始使用 Mira** 进入 History。之后可从 **设置 → 使用向导** 随时再看教程或重新打开向导。

### 第 1 步：设置学习目标

打开 Mira，点击左侧 **Goal**，写下你的英语目标（或点击一个模板），点击 **保存目标**。

### 第 2 步：配置 AI（可选）

如果只使用本地词典和本地卡片，可以跳过这一步。需要 AI 翻译、讲解、追问或每日自动选卡时：

1. 点击左下角 **设置** → **模型设置**。
2. 在左侧选择预置供应商（默认推荐 **OpenCode Go**），或点击右上角 **＋ 添加供应商** 创建自定义供应商。
3. 在右侧填写或确认 `Base URL`、`API 格式`，粘贴你从供应商控制台获取的 **API Key**（不要使用别人的 Key）。
4. 点击 **保存 Key**，再点击 **测试连接**。
5. 在顶部 **默认模型** 下拉框中选择一个可用模型。

> API Key 只保存在本机，并通过 Windows 安全存储加密；不会提交到仓库，也不会写进日志。

### 第 3 步：安装并配对浏览器扩展

Mira 安装包和便携版已附带扩展文件夹，安装后可直接在软件里操作：

1. 打开首次向导完成页的 **连接浏览器扩展**，或进入 **设置 → 使用向导** 的「安装浏览器扩展」卡片。
2. 点击 **复制地址并打开 Microsoft Edge** 或 **复制地址并打开 Google Chrome**：按钮会把对应扩展页地址（`edge://extensions` 或 `chrome://extensions`）复制到剪贴板并打开浏览器。在浏览器地址栏按 `Ctrl+L`，再按 `Ctrl+V` 粘贴并回车，就会进入扩展管理页；然后在右上角打开 **开发人员模式**。
3. 点击 **打开扩展文件夹**（或 **复制路径**），在浏览器的 **加载解压缩的扩展** 文件选择框中选择该文件夹。
   - 安装版 / 便携版：使用软件内置的 `extension` 文件夹（引导页会显示完整路径）。
   - 从源码运行：对应项目里的 `packages\extension` 文件夹。
4. 启动 Mira，点击左侧 **Pairing** 页面：
   - 复制 **Bridge URL**（默认 `http://127.0.0.1:37821`）
   - 点击 Token 右侧的眼睛按钮显示 **配对 Token**，再复制 Token
5. 在浏览器扩展列表中找到 Mira 扩展，打开它的选项页，把 Bridge URL 和 Token 粘贴进去，点击 **保存并测试连接**。
6. 打开或刷新任意网页，用鼠标划选英文，就会出现 Mira 的划词工具栏。

> 如果网络代理导致扩展连不上 Mira：在 Mira 的 **Pairing** 页面查看「网络代理」卡片，点击 **确保本机直连**，把 `127.0.0.1` / `localhost` 加入代理直连名单，然后刷新旧网页重新划词。

### 第 4 步：开始积累和使用 History

1. 在网页上划选英文，点击 `Translation / Explain / Ask AI`，结果会自动保存到 Mira 的 **History**。
2. 回到 Mira 的 History 页面：
   - 顶部搜索框可搜索；点击 `All / Words / Phrases / Sentences` 筛选。
   - 右键单词或词组可选择 **制作单词卡片** / **删除**。
   - 点击右上角 **选择** 进入多选模式，可全选、批量制作卡片或批量删除。

### 第 5 步：使用 Learning 学习卡片

1. 点击左侧 **Learning**。
2. 如果是当天第一次使用，在 Cards 页按界面提示生成今日卡片（每天最多 10 张新卡；短语最多 2 个，且比例不超过 20%）。
3. 在 **Cards** 页：
   - 点击卡片或按空格翻转
   - 点击喇叭朗读单词
   - 翻面后按 `1 Again / 2 Hard / 3 Good / 4 Easy` 评分，也可点击 `Too easy` 或 `Skip`
   - 右侧 `Today` 显示今日队列和进度
4. 切到 **Practice** 页：先完成全部选择题，再进入拼写题；答错的题会进入错题本，并在当前阶段内稍后重做。
5. 切到 **Mistakes** 页：查看错题、`Mark mastered` 移除单条，或 `Clear all` 清空全部错题。

### 第 6 步：管理本地词典（可选但推荐）

1. 点击左侧 **Dictionary**。
2. 点击 **添加新词典** 卡片：
   - **选择词典文件**：支持 `.mdx`、`.sqlite`、`.sqlite3`、`.db`
   - **扫描文件夹并全部添加**：批量扫描文件夹中的词典文件
3. 导入 MDX 词典需要 Python 依赖，请先安装：

```powershell
pip install -r scripts\requirements.txt
```

4. 点击词典卡片选中，右键可 **设为主词典** 或 **删除**。
5. 词典文件读取顺序为：主词典优先 → 其他词典直接词条 → 别名 → 简单词形还原 → 找不到时回退 AI。

### 数据保存与备份

- 默认数据目录：`%APPDATA%\Mira\`（包含本地数据库、日志和备份）。
- 如果高级用户需要通过环境变量指定位置，可使用 `MIRA_DATA_DIR`（仍兼容旧的 `ENGLISH_LEARNING_DATA_DIR`）。
- 设置 → **数据** 页面可以：
  - 打开数据文件夹
  - 开关 **开机自动启动**
  - 点击 **备份数据库**
  - 在备份列表点击 **恢复**（恢复前会自动备份当前数据库并重新加载界面）

---

## 关闭、卸载与数据清理

### 如何真正退出 Mira

- 点击窗口右上角 `×` 只会把 Mira 隐藏到系统托盘，浏览器扩展和本地桥接仍会继续工作。
- 要完全退出：在任务栏右下角托盘找到 Mira 图标，右键选择 **退出**。

### 卸载

- **安装版**：先完全退出 Mira，然后删除桌面/开始菜单的 Mira 快捷方式，以及 `%LOCALAPPDATA%\Programs\Mira` 文件夹。
- **便携版**：直接删除解压出来的文件夹。
- 你的学习数据保存在 `%APPDATA%\Mira\`（或你通过 `MIRA_DATA_DIR` 指定的目录）；如确认不再需要，可在备份后手动删除该数据目录。

---

## 数据与隐私

- 学习历史、Goal、设置、学习进度都保存在本机 SQLite 数据库，不上传到云端，也不做云同步。
- AI 请求只会在你主动使用翻译/讲解/追问或生成学习卡片时，发送到你配置的 AI 供应商。
- API Key 使用 Windows 系统加密存储，数据库只保存是否存在 Key；日志中的 API Key、Bearer Token、桥接 Token 会自动脱敏。
- 本地桥接只监听 `127.0.0.1`，除 `/v1/health` 外均需要 Bearer Token，并限制浏览器扩展来源。
- 本仓库通过 `.gitignore` 排除了 `node_modules/`、`dist/`、`data/`、日志、本地词典数据库、构建产物和本地测试数据；仓库中不包含任何个人学习记录、个人配置文件、API Key 或桥接 Token。
- 修改词典主词典/删除词典、恢复数据库前，应用会自动创建备份。

---

## 常见问题（FAQ）

**Q：浏览器扩展一直提示无法连接 Mira？**
1. 确认 Mira 正在运行（窗口隐藏到托盘也可以）。
2. 打开 Mira 的 **Pairing** 页面，确认 Bridge URL 与 Token，并复制最新值到扩展选项页。
3. 如果开启了系统代理，点击 Pairing 页的 **确保本机直连**，然后刷新旧网页再划词。
4. 如果端口被占用，Mira 会自动改用下一个端口；请以 Pairing 页面显示的 URL 为准，并重新填入扩展。
5. 如果重新生成过 Token，旧 Token 会立即失效，需要重新配对。

**Q：词典页显示没有可用词典 / 查词没有走词典？**
- 本项目仓库不包含词典数据库文件。请到 **Dictionary** 页面添加你自己的 SQLite 或 MDX 词典；没有词典时查词会自动回退到 AI。
- MDX 导入需要先安装 Python 依赖：`pip install -r scripts\requirements.txt`。

**Q：Learning 显示 `No cards today` 或没有新卡片？**
- Learning 的每日卡片来自你的 History。请先在网页划词或查一些英文，积累 History。
- 每天最多生成 10 张新卡；当天生成后重启不会重复调用 AI 生成。
- 如果没有配置默认模型/API Key，生成或 AI 功能会提示先到 **设置 → 模型设置** 配置。

**Q：Windows 开机启动提示怎么处理？**
- 如不需要开机自动启动，在设置 → 数据里取消勾选 **开机自动启动**，或在 Windows 的“启动应用”中关闭 Mira 即可；手动双击打开完全不受影响。

**Q：点击关闭按钮后程序还在后台？**
- 这是为了方便浏览器扩展持续使用：关闭按钮会把 Mira 隐藏到系统托盘。需要完全退出时，请右键托盘图标选择 **退出**。

**Q：支持 macOS 或 Linux 吗？**
- 不支持。Mira 目前是 Windows 10/11 64 位桌面软件。

---

## 目录结构

```text
apps/desktop/           Windows 桌面软件（Electron + 原生前端 + 本地 SQLite）
  src/main.mjs          主进程：窗口、托盘、IPC、本地桥接
  src/preload.cjs       安全暴露给页面的接口
  src/core/             数据库、词典、学习调度、AI 适配、备份等核心逻辑
  src/renderer/         页面界面与样式
  test/                 单元测试
packages/extension/     Edge / Chrome 划词扩展
packages/core/         桌面软件共用的核心模块（词典查询、桥接、历史聚合、AI 服务接口）
scripts/                词典导入、Windows 打包/安装、隐私扫描脚本
docs/                   说明文档与界面截图
```

---

## 更新说明

### v1.01.0（2026-12-22）

首次启动向导与使用向导版本：

- **首次启动向导**：全新安装第一次启动自动进入 5 步向导：欢迎 → 连接 AI（默认推荐 DeepSeek，其他服务折叠）→ 本地词典（可跳过）→ 马上试一次 → 完成。
- **不污染 History 的试用**：向导内 `Translate` / `Explain` 只显示真实预览，不写入 History；未配置 AI 且没有本地词典时给出明确提示，不会伪造结果。
- **继续与恢复**：向导每一步即时保存；关闭窗口到托盘或完全退出后再次打开会继续未完成步骤；完成后不再自动弹出向导。
- **老用户保护**：已有数据库、已有用户数据或检测到旧版 OpenCode 数据时不会弹首次向导；不修改数据库结构。
- **设置 → 使用向导**：查看 AI / 本地词典 / 浏览器扩展 / 学习目标状态，阅读 4 条使用教程，并可重新打开向导回放（不改变已完成状态）。
- **浏览器扩展安装引导**：检测已安装的 Edge / Chrome 与默认浏览器，提供 3 步图文说明、打开扩展文件夹、复制路径；安装包与便携版附带仅含运行文件的扩展文件夹。
- **扩展管理页地址引导**：由于 Chromium/Edge 不允许外部程序直接打开 `edge://extensions` / `chrome://extensions`，按钮改为复制对应地址并打开浏览器，再按 `Ctrl+L`、`Ctrl+V` 粘贴回车进入。
- 浏览器扩展本体未改动，保持原版本。

### v1.00.1（2026-12-21）

性能瘦身与问题修复版本：

- **安装包与内存优化**：Windows 安装包从约 151 MiB 降至约 86 MiB；新增便携 zip 压缩优化；后台常驻内存明显下降（托盘隐藏时释放界面渲染进程），朗读 PowerShell 改为按需启动并在闲置后自动退出；History 长列表分片渲染。
- **API Key 兼容修复**：固定 Electron 加密配置目录，不再因软件改名导致旧 Key 无法解密；自动从旧配置目录迁移并尽量恢复已保存的 API Key；无法解密的 Key 会明确提示重新填写，不再错误显示“已保存”；数据库恢复后自动校验 Key 状态。
- **Learning 进度保持**：关闭窗口到托盘再打开时，保留 Practice 当前题目/拼写输入/已答进度、Cards 队列与翻面状态等 Learning 会话，不再从头开始。
- **Dictionary 空状态修复**：未安装本地词典时不再显示三张空的牛津/韦氏/搭配卡片，改为清晰的“尚未添加本地词典”空状态，并保留“修改默认路径”和“添加新词典”入口。
- 浏览器扩展保持原版本、不随此版本改动。

### v1.00.0（2026-12-21）

首个正式版本：

- 独立 Windows 桌面软件，Quiet Folio 风格界面，本地 SQLite 保存 History、Goal、学习进度与设置。
- 浏览器划词扩展：Copy / Translation / Explain / Ask AI，所有查询自动写入 History。
- History 搜索、类型筛选、详情、Copy result、选择模式批量制卡/删除、右键制卡/删除。
- Learning 全英文学习模块：每日最多 10 张 AI 选词卡片、FSRS 风格复习、3D 翻面、语音朗读、Practice（先选择题后拼写）、Mistakes 错题本。
- Dictionary 本地词典：支持添加 MDX / SQLite 词典、设为主词典、删除/回退、配置备份；“添加新词典”卡片始终排在最后。
- 手动制作卡片支持单词与词组；本地词典未收录时自动使用 History 中保存的 AI 翻译结果与语境，不额外消费 AI 调用。
- 多供应商模型设置（OpenCode Go、DeepSeek、Kimi、MiniMax、阿里云百炼、智谱 BigModel 及自定义），API Key 使用 Windows 安全存储加密，支持测试连接与网络重试。
- Pairing 配对、Token 显示/复制/重新生成、扩展心跳、端口占用提示与系统代理直连修复。
- 系统托盘、开机自动启动、数据库备份/恢复、异常退出恢复提示、日志自动轮转与脱敏。
- 提供 Windows 安装包与便携版 zip，支持中文界面的完整安装/卸载/备份说明。

---

## 许可证

[MIT License](LICENSE)
