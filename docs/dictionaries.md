# 本地词典说明

Mira 支持离线本地词典：查单词或短语时优先查本地 SQLite 词典（毫秒级），词典未收录时才回退到 AI。没有词典数据库也可以正常使用软件，所有查词会自动走 AI。

> 词典文件受各自版权保护，仅供个人本地使用。请把合法获取的词典放在本地（例如 `data/dictionaries/`，已被 `.gitignore` 忽略），**不要提交到仓库或随安装包公开分发**。

## 在软件里添加词典

打开 Mira → 左侧 **Dictionary** → **添加新词典**：

- **选择词典文件**：支持 `.mdx`、`.sqlite`、`.sqlite3`、`.db`
- **扫描文件夹并全部添加**：递归扫描文件夹中的词典文件（最多 4 层，忽略隐藏文件与 `.mdd`）

导入 MDX 需要 Python 3.11+ 和以下依赖：

```powershell
pip install -r scripts\requirements.txt
```

（`readmdict`、`beautifulsoup4`、`lxml`；MDX v2+ 使用 zlib，不需要 `python-lzo`。）

导入后的词典可在 Dictionary 页面点击选中，右键 **设为主词典** 或 **删除**：

- 删除内置词典只会从软件中隐藏，不会删除原始文件。
- 删除添加的词典只删除应用管理的副本，不会动你选择的原始文件。
- 删除当前主词典时，会自动回退到下一个可用词典；没有可用词典时回退 AI。
- 设主词典 / 删除前会自动写配置备份。

## 默认词典路径

软件默认读取：

```text
data/dictionaries/dictionary.sqlite
```

也可以使用环境变量 `MIRA_DICTIONARY_PATH`（兼容旧变量 `ENGLISH_LEARNING_DICTIONARY_PATH`）指向其他位置，或在 Dictionary 页面修改默认路径。词典查询每次打开只读 `node:sqlite` 连接并立即关闭，文件可以随时替换。

## 批量生成默认词典（可选，命令行）

如果你有三本 MDX 词典（如牛津高阶、韦氏高阶、搭配词典），可以用脚本一次性合并导入为 `data/dictionaries/dictionary.sqlite`：

```powershell
python scripts\import-dictionaries.py `
  --oald "D:\path\to\oald.mdx" `
  --merriam "D:\path\to\merriam.mdx" `
  --collocations "D:\path\to\collocations.mdx" `
  --out data\dictionaries\dictionary.sqlite
```

- 全量导入约几分钟，生成约 90 MB 的 SQLite 文件。
- `--limit N` 可只导入小样本用于测试。
- 也可以用 `import-custom-dictionary.py` 单独导入一个 MDX 或 SQLite 文件（Mira 的“添加新词典”会自动调用它）。

## 数据表结构

- `entries(source, normalized, headword, phonetic_uk, phonetic_us, senses_json, examples_json)`：每个来源、每个规范化词头一条；`senses_json` 为 `[{partOfSpeech, definitions[]}]`，`examples_json` 为 `[{en, zh}]`。
- `aliases(source, normalized, target)`：MDX 中的跳转链接（如 `evolving → evolve`、`studies → study`）。
- `entries_fts`：FTS5 全文索引（为拼写建议/模糊查询预留）。
- `collocations(zh_key, en, cn)`：搭配词典的汉英反查对。
- `meta`：导入时间、来源统计、计数等。

## 查询顺序

1. 规范化选中文本（小写、折叠空白）。
2. 按当前主词典与词典顺序查询**直接词条**（真实词条优先于别名）。
3. 查询**别名**（`evolving → evolve`、`studies → study` 等）。
4. 仅单个单词时，做简单词形还原（`-s/-es/-ies/-ed/-ing/-er/-est` 等）后再查直接词条/别名。
5. 仍未命中 → 返回未命中，由 AI 兜底。
