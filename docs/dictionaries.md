# 本地词典（M2 使用）

`v0.1.0`（M0）**尚未导入词典**，Translation 当前由 AI 直接生成。本文件记录已确认的词典格式、解析可行性与导入方案，对应 [docs/backlog.md](backlog.md) 的 BUG-001 / PERF-001。

> 词典文件受各自版权保护，仅供个人本地使用：请将合法获取的文件放在本地目录（例如 `data/dictionaries/`，已被 `.gitignore` 忽略），**不要提交到仓库或随扩展分发**。

## 目标词典与已验证格式

以下三本 MDict 词典（`.mdx`）已实际验证可解析：

| 词典 | 大小 | MDX 条目数（含跳转/变形词） | 用途 |
|---|---|---|---|
| 牛津高阶英汉双解词典（第 9 版） | 51.26 MB | 238,766 | 主词典：音标、词性释义、例句、搭配、用法 |
| 牛津英语搭配词典（第 2 版 汉英反查） | 9.93 MB | 191,496 | 搭配与汉英反查 |
| 韦氏高阶英汉双解词典 | 22.71 MB | 93,607 | 补充：美式用法、近义/反义 |

建议**牛津高阶为主、韦氏为辅**：牛津是学习型词典，中文释义、搭配、例句和用法说明完整；韦氏补充美式用法和同反义。两者都覆盖不了技术产品、软件框架、AI 等领域的新词，这部分由 AI 兜底并进入个人术语库。

## 解析要点

- 格式：MDX（MDict）。Python 的 `readmdict` 可读取；上述文件为 Engine 2+（zlib 压缩），不需要 LZO。Python 3.15 没有 `python-lzo` 时，给 `readmdict` 注入一个空的 `lzo` 桩模块即可导入。
- 牛津高阶条目是自定义标签 HTML（`<h>`、`<pron-gs>`、`<sens-g>`、`<def>`、`<x>` 等），需要写转换器抽取词头、英美音标、词性、义项、例句、搭配、同反义、词形。
- 存在 `@@@LINK=...` 跳转条目（如 `.22 → twenty-two`），导入时展开或建立别名表。
- 输出统一为本地 SQLite（FTS5），供插件查询；音频若在 MDD 中可后续抽出用于发音。

## 导入方案（M2）

1. `scripts/import-dictionaries.py`：MDX → SQLite（不入库原始 HTML）。
2. 表结构建议：
   - `entries(source, headword, normalized, phonetic_uk, phonetic_us, raw_html)`
   - `senses(entry_id, pos, definition_zh, definition_en, order)`
   - `examples(entry_id, sense_id, en, zh, source)`
   - `collocations(entry_id, pattern, example)`
   - `relations(entry_id, kind, word)`（synonym / antonym / derivative）
3. 查询顺序：`normalized` → 词形还原 → 短语 → 模糊；未收录词走 AI 兜底并进入个人术语库。
4. Translation 的字典命中路径不调用 LLM，结果卡沿用现有结构（`headword / phonetic / translation / senses / examples / note`）；在 `provider` 字段标注来源为词典。

## 延迟目标（BUG-001 / PERF-001）

- 单词与常见短语：本地查询 P95 < 300ms；
- 断网 / AI 不可用时，词典已收录词仍可正常显示结果；
- 句子、生僻短语、技术新词才走 AI。
