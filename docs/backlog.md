# 需求与待办记录

记录用户已经提出、但明确放到后续版本处理的需求。当前 `v0.11.1` 已实现 BUG-001/PERF-001、UI-001、UI-002；本清单目前没有待修复条目。新需求继续往下追加，不混入已发布改动。

## BUG-001 / PERF-001：Translation 响应太慢，应该走本地词典

- **提出时间**：2026-12-17（M0 验收后）。
- **状态**：✅ 已在 **v0.11.0** 实现。词典导入脚本 + SQLite 已接入插件，Translation 改为词典优先（实测 OpenCode 桥接 3–49ms；每次查询开关 SQLite 的保守测量 P95 约 2ms，且不再调用 AI）；未收录词/短语/句子仍走 AI 兜底。搭配词典已导入为 `collocations` 表，但当前卡片尚未展示搭配，属于后续功能。
- **原始现象**：点击 Translation 后要等 AI 返回（真实模型约 5–30 秒）；用户预期“不是已经接了词典吗，应该很快”。
- **原始事实**：三本 MDX 词典（牛津高阶英汉双解第 9 版、牛津英语搭配词典第 2 版、韦氏高阶英汉双解）已确认可解析，但 v0.1.0 尚未导入；Translation 实际调用 OpenCode 默认模型生成结构化 JSON。
- **v0.11.0 实现**：
  1. `scripts/import-dictionaries.py`：MDX → 本地 SQLite（`entries` / `aliases` / `entries_fts` / `collocations`）。
  2. Translation 顺序：OALD 或韦氏直接词条 → 任一来源别名（inflection）→ 简单词形还原 → 都没有才走 AI；卡片底部标注来源（`牛津高阶` / `韦氏高阶`），未标注时仍为 `AI`。
  3. 结果结构兼容（`headword / phonetic / translation / senses / examples / note`），旧历史仍可展示。
  4. 词典命中热路径不调用 LLM；词典文件缺失或出错时自动回退 AI。
- **验收结果**：真实 OpenCode 运行时（Bun + `node:sqlite`）通过桥接翻译 `evolve / evolving / bound / give up / carry out`：3.4–49.2ms，全部 `provider: "dictionary"`；详见 `docs/verification.md`。
- **剩余**：短语/句子/技术新词的 AI 兜底仍为秒级；搭配、同反义展示留待后续。

## UI-001：去掉词义前的小圆点

- **提出时间**：2026-12-17（M0 验收后，附截图）。
- **现象**：Translation 结果卡里每个词义前有默认列表圆点（`•`），用户觉得“太丑了”，要求去掉。
- **范围**：
  - 浏览器扩展结果卡 `.ev-defs`（`ul/li` 默认 `disc` 标记）——主要指这里。
  - OpenCode Vocabulary 详情页 `.evp-sense-list` 的词义列表同步去掉圆点，保持两处风格一致。
  - 例句、解释 Markdown 列表中的圆点是否保留：按原样保留（它们不是“词义前的小圆点”）；若后续也想统一，再单独提。
- **目标样式**：词义按行左对齐，使用悬挂缩进或保持现有缩进但无 marker；行距维持可读，不改变词性标签（`adj.` / `v.` 等）的样式与高亮。
- **验收方向**：截图对比扩展 Translation 卡与 Vocabulary 详情，无列表圆点、无多余空白缩进、多行词义换行对齐正常；键盘/读屏语义不回退（可用 `role="list"` 或保留 `ul` 并 `list-style: none`）。
- **状态**：✅ 已在 **v0.11.1** 修复。扩展 `.ev-defs` 与 GUI `.evp-sense-list` 改为 `list-style: none; padding: 0`，词性列固定 34px，词义无圆点且多行对齐；例句与 Explain Markdown 列表圆点保留。由 mock E2E 与 GUI harness 的 computed style 断言覆盖。

## UI-002：不要显示“已按原形 xxx 查询”的描述性提示

- **提出时间**：2026-12-17（v0.11.0 词典优先翻译验收后，附截图）。
- **现象**：选中 `Sponsors` 等变形词时，词典通过别名/词形还原命中原形，卡片底部多出一行蓝色提示：`提示 已按原形 sponsor 查询。`；用户认为这句描述性文字不应该出现，属于小 UI bug，和 UI-001 一起列入口袋清单等待修复。
- **目标**：
  1. 别名/词形还原命中仍然静默返回原形 `sponsor` 的词典结果，词头、音标、释义、例句正常显示；
  2. **不生成、不显示**“已按原形 … 查询。”这类来源说明/提示行（扩展 Translation 卡、OpenCode Vocabulary 详情页、复制结果文本都不出现）；
  3. 已经写入历史且 `result.note` 为旧提示的记录，在详情页也要隐藏该提示（旧数据无需迁移；若 `note` 以后用于真正的词典用法说明则另行区分字段）。
- **涉及位置（待修改时参考）**：
  - 扩展 `packages/extension/content.js` `renderTranslation` 的 `ev-note` 提示块；
  - 插件 `packages/plugin/src/core/service.ts` `dictionaryResult` 中 `hit.match !== "exact"` 时赋值 `result.note = "已按原形 … 查询。"`；
  - GUI `packages/plugin/src/gui.tsx` `DetailView` 的 `.evp-note` 渲染（过滤旧记录里的该提示）；
  - 更新 `dictionary-check.mjs` / 单测中对该 `note` 的断言。
- **保留**：变形词 → 原形的映射能力（`evolving → evolve`、`Sponsors → sponsor`、`modes → mode` 等），仅去掉展示的提示句。
- **状态**：✅ 已在 **v0.11.1** 修复。Service 不再给别名/词形命中写 `note`；扩展与 GUI 同时过滤旧记录里的“已按原形 … 查询。”提示（普通非提示 note 仍正常显示）；`sponsors → sponsor` 仍正常出词条。单测、`dictionary-check.mjs`、mock E2E（模拟旧记录）与 GUI harness（旧历史记录）均覆盖。

## 已解决（本轮反馈）

- 与浏览器原生/第三方划词浮层重叠：确认通过关闭 Edge 迷你菜单 / 其它划词扩展解决，不采用代码内躲避或注入原生菜单。
- “没有连接上 OpenCode”报错：实际是扩展未完成 token 配对；已确认重新配对后解决。后续可做更友好的“未配对”状态与一键配对码（见 M1 体验项）。
