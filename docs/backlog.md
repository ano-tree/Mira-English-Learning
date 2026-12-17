# 需求与待办记录

记录用户已经提出、但明确放到后续版本处理的需求。当前 `v0.1.0`（M0）不包含这些改动。

## BUG-001 / PERF-001：Translation 响应太慢，应该走本地词典

- **提出时间**：2026-12-17（M0 验收后）。
- **状态**：✅ 已在 **v0.2.0** 实现。词典导入脚本 + SQLite 已接入插件，Translation 改为词典优先（实测 OpenCode 桥接 3–49ms；每次查询开关 SQLite 的保守测量 P95 约 2ms，且不再调用 AI）；未收录词/短语/句子仍走 AI 兜底。搭配词典已导入为 `collocations` 表，但当前卡片尚未展示搭配，属于后续功能。
- **原始现象**：点击 Translation 后要等 AI 返回（真实模型约 5–30 秒）；用户预期“不是已经接了词典吗，应该很快”。
- **原始事实**：三本 MDX 词典（牛津高阶英汉双解第 9 版、牛津英语搭配词典第 2 版、韦氏高阶英汉双解）已确认可解析，但 v0.1.0 尚未导入；Translation 实际调用 OpenCode 默认模型生成结构化 JSON。
- **v0.2.0 实现**：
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
- **状态**：仅记录，未排期。

## 已解决（本轮反馈）

- 与浏览器原生/第三方划词浮层重叠：确认通过关闭 Edge 迷你菜单 / 其它划词扩展解决，不采用代码内躲避或注入原生菜单。
- “没有连接上 OpenCode”报错：实际是扩展未完成 token 配对；已确认重新配对后解决。后续可做更友好的“未配对”状态与一键配对码（见 M1 体验项）。
