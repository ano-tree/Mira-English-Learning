# 本地词典

`v0.11.0` 起 Translation 为**本地词典优先**：单词与常见短语直接查询本地 SQLite（毫秒级），未收录的词/短语/句子才走 AI 兜底。没有词典数据库时，插件自动回退到 v0.1.0 的 AI 生成方式，不影响启动。

> 词典文件受各自版权保护，仅供个人本地使用：请将合法获取的文件放在本地（例如 `data/dictionaries/`，已被 `.gitignore` 忽略），**不要提交到仓库或随扩展分发**。

## 导入

依赖：Python 3.11+、`pip install -r scripts/requirements.txt`（`readmdict`、`beautifulsoup4`、`lxml`）。MDX v2+ 使用 zlib，不需要 `python-lzo`；脚本会给 `readmdict` 注入一个空 `lzo` 桩。

```bash
python scripts/import-dictionaries.py \
  --oald "/path/to/oald9_en-zh.mdx" \
  --merriam "/path/to/merriam-learners_en-zh.mdx" \
  --collocations "/path/to/collocations_zh-reverse.mdx" \
  --out data/dictionaries/dictionary.sqlite
```

- 全量导入约 5 分钟，生成约 91 MB 的 `data/dictionaries/dictionary.sqlite`。
- 可加 `--limit N` 做小样本冒烟测试；`--out` 默认就是 `data/dictionaries/dictionary.sqlite`。
- 插件默认读取 `data/dictionaries/dictionary.sqlite`，也可在 OpenCode 插件 options 里设置 `dictionaryPath`；修改后替换数据库文件即可生效（每次查询开关只读连接，无需重启 OpenCode）。

### 已验证的词典与结果

三本 MDict `.mdx` 已实际导入验证（条目数包含跳转/变形词）：

| 词典 | 大小 | MDX 条目 | 导入结果 | 用途 |
|---|---|---|---|---|
| 牛津高阶英汉双解词典（第 9 版） | 51.26 MB | 238,766 | 52,388 个词条 + 175,146 个别名 | 主词典：英/美音标、词性释义、例句、用法 |
| 韦氏高阶英汉双解词典 | 22.71 MB | 93,607 | 47,113 个词条 + 38,949 个别名 | 补充：OALD 未收词、短语/run-on 派生词 |
| 牛津英语搭配词典（第 2 版 汉英反查） | 9.93 MB | 191,496 | 220,423 条搭配对（`collocations` 表） | 汉英反查搭配；当前仅入库，卡片暂未展示 |

合并数据库：99,501 个词条、214,095 个别名、220,423 条搭配（另含 FTS5 索引）。

## 数据布局（SQLite）

- `entries(source, normalized, headword, phonetic_uk, phonetic_us, senses_json, examples_json)`：每个来源、每个规范化词头一条；`senses_json` 为 `[{partOfSpeech, definitions[]}]`，`examples_json` 为 `[{en, zh}]`。每个词性最多保留 4 条释义，共最多 4 个词性组、4 条例句（卡片展示时取前 3 条）。
- `aliases(source, normalized, target)`：MDX `@@@LINK=` 跳转解析结果（如 `evolving → evolve`、`studies → study`）。同一 key 有多个链接时保留第一个（例如 `carry out` 优先指向 phrasal verb，而不是 `carry-out` 外卖）。
- `entries_fts`：FTS5 虚表（normalized / headword / definitions），为后续模糊/拼写建议预留，当前热路径不依赖。
- `collocations(zh_key, en, cn)`：搭配词典的汉英反查对。
- `meta`：导入时间、来源统计、计数。

### 解析要点

- **OALD**：词头在 `<h>`；音标在第一个 `pron-g-blk` 容器（`<pron-gs>` 或 `<pron>`；后续 `<pron-gs>` 属于 bounded/bounding 等变形）；词性 `<pos>`；释义 `<def>` 的 `<chn>` 为中文；例句 `<x wd="...">` 的 `wd` 为英文原句，内部 `<chn>` 为中文。短语音标取基础词形。
- **Merriam**：词条 `.entry_v2`，音标 `.hpron_word`（run-on 派生词用 `.pron_w`），词性 `.fl`，释义 `.def_text`（按最近 `.sense` 分组，整组有中文时只取中文），例句 `.vis_w .vi_content`。像 `implementation` / `latency` 这样的 run-on 词条没有正式 `.def_text`，取最短中文例句译文作为简明中文释义。
- **跳转**：`@@@LINK=` 只在目标词条存在时写入 `aliases`；真实词条总是优先于链接（如 OALD 的 `bound` 正文优先于 `@@@LINK=bind`）。
- **搭配词典**：key 为中文，`<span class="en">` / `<span class="cn">` 成对提取。

## 运行时查询顺序（`packages/plugin/src/core/dictionary.ts`）

1. 规范化选中文本（小写、折叠空白）。
2. **直接词条**：OALD → 韦氏（真实词条优先于另一来源的跳转；避免 OALD 把 `implementation` 重定向到 `implement`、`latency` 重定向到 `latent` 而盖住韦氏的真实词条）。
3. **别名**：OALD → 韦氏（处理 `evolving → evolve`、`studies → study` 等）。
4. 仅单个单词时，做简单词形还原（`-s/-es/-ies/-ed/-ing/-er/-est` 等）再查直接词条/别名。
5. 仍未命中 → 返回未命中，由 Service 走原 AI 路径（句子、未收录技术词等）。

每次查询打开只读 `node:sqlite` 连接并立即关闭：OpenCode 运行时可重新导入/替换词典文件而不被占用锁住，空闲实例也不持有文件句柄。实测单次查询 P50 ≈ 1.0ms、P95 ≈ 1.8ms（Node 26，本地 SSD，含开关连接）；OpenCode 桥接端到端 3–52ms。

## 结果映射与降级

- 命中时 `TranslationResult.provider = "dictionary"`、`source = "oald" | "merriam"`；`translation` 为第一组前 3 条释义的摘要（用于历史预览），`senses` / `examples` / `phonetic` 直接来自词典；别名/词形命中静默返回原形词条，**不写 `note`、不显示提示**（UI-002，v0.11.1）。
- 扩展卡片：词典单词不重复显示摘要，直接按词性分组展示释义与例句，底部标注 `Saved to Vocabulary · 牛津高阶 / 韦氏高阶`；短语顶部来源 pill 同样显示词典名；AI 结果仍标注 `AI`。
- Vocabulary 详情页：词典记录显示来源 pill，隐藏与释义重复的摘要。
- 词典文件不存在、损坏或查询出错：记录警告并回退 AI；不会使插件加载失败。

## 后续

- 展示 `collocations`（搭配）以及韦氏同反义；
- 增加 FTS 拼写建议/模糊查询；
- 句子/未收录词的 AI 兜底仍为秒级（后续可做流式输出）。
