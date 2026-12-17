#!/usr/bin/env python3
"""Import local MDX dictionaries into a single SQLite database for the OpenCode plugin.

Only dictionary files you legally obtained for personal use belong here. Never commit the
raw MDX files or the generated database (`data/dictionaries/` is git-ignored).

Example:
  python scripts/import-dictionaries.py \
    --oald "/path/to/oald9.mdx" \
    --merriam "/path/to/merriam-learners.mdx" \
    --collocations "/path/to/collocations.mdx" \
    --out data/dictionaries/dictionary.sqlite

Runtime never calls this script; the plugin reads `entries` / `aliases` by normalized headword.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sqlite3
import sys
import time
import types
from pathlib import Path

try:
    import lzo  # noqa: F401
except Exception:  # MDX v2+ files are zlib-compressed; readmdict still imports lzo at module load.
    _stub = types.ModuleType("lzo")

    def _no_lzo(*_args, **_kwargs):
        raise RuntimeError("LZO compression is not supported in this environment")

    _stub.decompress = _no_lzo
    sys.modules["lzo"] = _stub

try:
    from readmdict import MDX
    from bs4 import BeautifulSoup
except ImportError as error:  # pragma: no cover - defensive message for setup
    raise SystemExit(
        "Missing dependency: " + str(error) + "\nInstall with: pip install -r scripts/requirements.txt"
    ) from error

SOURCE_LABELS = {"oald": "OALD9", "merriam": "Merriam-Webster"}
CJK_RE = re.compile(r"[\u3400-\u9fff]")
SPACE_RE = re.compile(r"\s+")
PUNCT_SPACE_RE = re.compile(r"\s+([,.;:!?%\)\]])")
OPEN_SPACE_RE = re.compile(r"([\(\[])\s+")
CHN_SPACE_RE = re.compile(r"\s*([，；：、（）【】])\s*")
POS_MAP = {
    "adjective": "adj.",
    "adverb": "adv.",
    "noun": "n.",
    "verb": "v.",
    "phrasal verb": "phr. v.",
    "preposition": "prep.",
    "conjunction": "conj.",
    "pronoun": "pron.",
    "determiner": "det.",
    "number": "num.",
    "modal verb": "modal v.",
    "auxiliary verb": "aux. v.",
    "exclamation": "excl.",
    "indefinite article": "art.",
    "definite article": "art.",
    "linking verb": "v.",
    "modal": "modal v.",
    "prefix": "prefix",
    "suffix": "suffix",
}
MAX_PER_POS = 4
MAX_GROUPS = 4
MAX_EXAMPLES = 4


def clean(text: str | None) -> str:
    return SPACE_RE.sub(" ", text or "").strip()


def clean_en(text: str | None) -> str:
    value = clean(text)
    value = PUNCT_SPACE_RE.sub(r"\1", value)
    value = OPEN_SPACE_RE.sub(r"\1", value)
    value = value.replace("( ", "(").replace(" )", ")")
    return value.strip(" ;")


def clean_zh(text: str | None) -> str:
    value = clean(text)
    value = CHN_SPACE_RE.sub(r"\1", value)
    return value.strip(" ；;，,")


def split_cjk(text: str | None) -> tuple[str, str]:
    """Split 'English definition 中文释义' (bilingual Merriam entries) into EN and ZH."""
    value = clean(text)
    match = CJK_RE.search(value)
    if not match:
        return clean_en(value), ""
    return clean_en(value[: match.start()]), clean_zh(value[match.start() :])


def normalize_key(value: str) -> str:
    return SPACE_RE.sub(" ", value or "").strip().lower()


def pos_label(raw: str | None, headword: str) -> str:
    if not raw:
        return "phr. v." if " " in headword else "释义"
    key = clean(raw).lower()
    if key in POS_MAP:
        return POS_MAP[key]
    return clean(raw).rstrip(".") + "."


def wrap_phonetic(value: str | None) -> str | None:
    text = clean(value)
    if not text:
        return None
    text = text.strip("/[]")
    return f"/{text}/" if text else None


def cap_result(senses: list[dict], examples: list[dict], max_per_pos: int, max_groups: int, max_examples: int):
    capped = []
    for sense in senses[:max_groups]:
        definitions = []
        for definition in sense["definitions"]:
            if definition and definition not in definitions:
                definitions.append(definition)
            if len(definitions) >= max_per_pos:
                break
        if definitions:
            capped.append({"partOfSpeech": sense["partOfSpeech"], "definitions": definitions})
    useful = [example for example in examples if example["en"] and len(example["en"]) <= 220]
    with_zh = [example for example in useful if example.get("zh")]
    picked = (with_zh if len(with_zh) >= 2 else useful)[:max_examples]
    seen = set()
    final_examples = []
    for example in picked:
        key = (example["en"], example.get("zh", ""))
        if key in seen:
            continue
        seen.add(key)
        final_examples.append({"en": example["en"], "zh": example.get("zh", "")})
    return capped, final_examples


# ---------------------------------------------------------------------------
# Oxford Advanced Learner's Dictionary (9th ed., EN-ZH)
# ---------------------------------------------------------------------------
def oald_prons(soup) -> tuple[str | None, str | None]:
    uk = us = None
    # Pronunciation blocks live in either <pron-gs> (single POS entries) or <pron> (multi-POS
    # entries such as "bound"). The first such container holds the base-form BrE/NAmE pair;
    # later <pron-gs> blocks belong to inflected forms (bounded, bounding, ...).
    first_block = soup.find("pron-g-blk")
    if not first_block or not first_block.parent:
        return None, None
    container = first_block.parent
    for block in container.find_all("pron-g-blk"):
        label_el = block.find(["brelabel", "namelabel"])
        phon_el = block.find("phon")
        if not phon_el:
            continue
        label = clean(label_el.get_text(" ", strip=True)).lower() if label_el else ""
        phonetic = wrap_phonetic(phon_el.get_text(" ", strip=True))
        if not phonetic:
            continue
        if ("bre" in label or "brit" in label) and not uk:
            uk = phonetic
        elif ("name" in label or label in ("us", "na")) and not us:
            us = phonetic
        elif not uk and not label:
            uk = phonetic
        elif not us and not label:
            us = phonetic
    return uk, us


def parse_oald(raw: str, key: str, cfg: argparse.Namespace) -> dict | None:
    soup = BeautifulSoup(raw, "lxml")
    for tag in soup(["head", "script", "style", "link"]):
        tag.decompose()
    uk, us = oald_prons(soup)

    groups: dict[str, dict] = {}
    examples: list[dict] = []
    current_pos: str | None = None

    for el in soup.find_all(["pos", "def", "x"]):
        if el.name == "pos":
            text = clean(el.get_text(" ", strip=True))
            if text:
                current_pos = text
            continue
        if el.name == "def":
            label = pos_label(current_pos, key)
            zh_parts = [clean_zh(ch.get_text(" ", strip=True)) for ch in el.find_all("chn")]
            zh = "；".join(part for part in zh_parts if part)
            for ch in el.find_all("chn"):
                ch.decompose()
            en = clean_en(el.get_text(" ", strip=True))
            definition = zh or en
            if not definition:
                continue
            group = groups.setdefault(label, {"partOfSpeech": label, "definitions": []})
            if definition not in group["definitions"]:
                group["definitions"].append(definition)
            continue
        # <x wd="..."> example sentence, with a <chn> translation child
        if el.name == "x":
            wd = clean(el.get("wd") or "")
            zh = clean_zh("".join(ch.get_text(" ", strip=True) for ch in el.find_all("chn")))
            if not wd:
                continue
            if len(wd) < 8 or len(wd) > 220:
                continue
            if wd in {example["en"] for example in examples}:
                continue
            examples.append({"en": wd, "zh": zh})

    senses, final_examples = cap_result(
        list(groups.values()), examples, cfg.max_per_pos, cfg.max_groups, cfg.max_examples
    )
    if not senses and not final_examples:
        return None
    return {
        "headword": clean(key),
        "phonetic_uk": uk,
        "phonetic_us": us,
        "senses": senses,
        "examples": final_examples,
    }


# ---------------------------------------------------------------------------
# Merriam-Webster's Advanced Learner's English-Chinese Dictionary
# ---------------------------------------------------------------------------
def merriam_entries(soup) -> list:
    entries = soup.select(".entry_v2")
    return entries or [soup]


def parse_merriam(raw: str, key: str, cfg: argparse.Namespace) -> dict | None:
    soup = BeautifulSoup(raw, "lxml")
    for tag in soup(["script", "style", "link"]):
        tag.decompose()

    groups: dict[str, dict] = {}
    examples: list[dict] = []
    phon_us = None

    for entry in merriam_entries(soup):
        if not phon_us:
            # Full entries expose .hpron_word; run-on / derivative entries (e.g. implementation,
            # latency) put their pronunciation in .pron_w instead.
            phon_el = entry.select_one(".hpron_word") or entry.select_one(".pron_w")
            if phon_el:
                value = re.sub(r"\s+", "", clean(phon_el.get_text(" ", strip=True)))
                phon_us = wrap_phonetic(value)
        fl_el = entry.select_one(".fl")
        label = pos_label(fl_el.get_text(" ", strip=True) if fl_el else None, key)

        # Group def_text elements by their nearest .sense ancestor: a sense often splits its
        # English explanation over several def_text spans while the Chinese translation is
        # attached to only one of them, so pick the Chinese definitions for the whole sense
        # when any exist, and fall back to English only when the sense has no translation.
        sense_groups: dict[int, dict] = {}
        sense_order: list[int] = []
        for def_el in entry.select(".def_text"):
            if def_el.find_parent(class_="vis_w"):
                continue
            en, zh = split_cjk(def_el.get_text(" ", strip=True))
            if not en and not zh:
                continue
            sense = def_el.find_parent(class_="sense")
            sense_id = id(sense) if sense is not None else id(entry)
            if sense_id not in sense_groups:
                sense_groups[sense_id] = {"zh": [], "en": []}
                sense_order.append(sense_id)
            bucket = sense_groups[sense_id]
            if zh and zh not in bucket["zh"]:
                bucket["zh"].append(zh)
            if en and en not in bucket["en"]:
                bucket["en"].append(en)
        group = groups.setdefault(label, {"partOfSpeech": label, "definitions": []})
        entry_has_defs = False
        for sense_id in sense_order:
            bucket = sense_groups[sense_id]
            for definition in bucket["zh"] or bucket["en"]:
                if definition and definition not in group["definitions"]:
                    group["definitions"].append(definition)
                    entry_has_defs = True

        entry_examples: list[dict] = []
        ex_nodes = entry.select(".vis_w .vi_content")
        if not ex_nodes:
            ex_nodes = entry.select(".vis_w .vi")
        for node in ex_nodes:
            en, zh = split_cjk(node.get_text(" ", strip=True))
            if not en or len(en) < 8 or len(en) > 220:
                continue
            if en in {example["en"] for example in examples} or en in {example["en"] for example in entry_examples}:
                continue
            entry_examples.append({"en": en, "zh": zh})

        # Some Merriam learner entries (bilingual run-ons like "implementation" or "latency")
        # carry usage examples instead of a formal definition. Use the shortest Chinese example
        # translation as their concise Chinese definition so the card still has a meaning line.
        if not entry_has_defs and entry_examples:
            candidates = [example["zh"] for example in entry_examples if example["zh"]] or [example["en"] for example in entry_examples]
            shortest = min(candidates, key=len)
            if shortest and shortest not in group["definitions"]:
                group["definitions"].append(shortest)
        examples.extend(entry_examples)

    senses, final_examples = cap_result(
        list(groups.values()), examples, cfg.max_per_pos, cfg.max_groups, cfg.max_examples
    )
    if not senses and not final_examples:
        return None
    return {
        "headword": clean(key),
        "phonetic_uk": None,
        "phonetic_us": phon_us,
        "senses": senses,
        "examples": final_examples,
    }


# ---------------------------------------------------------------------------
# Oxford Collocations Dictionary (Chinese reverse lookup) -> optional table
# ---------------------------------------------------------------------------
COLLOC_PAIR_RE = re.compile(
    r'<span class="en">(.*?)</?en></span>\s*<span class="cn">(.*?)</?cn></span>',
    re.S,
)
TAG_RE = re.compile(r"<[^>]+>")


def strip_html(value: str) -> str:
    return clean(html.unescape(TAG_RE.sub(" ", value)))


# ---------------------------------------------------------------------------
# Import pipeline
# ---------------------------------------------------------------------------
def create_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE entries (
          source TEXT NOT NULL,
          normalized TEXT NOT NULL,
          headword TEXT NOT NULL,
          phonetic_uk TEXT,
          phonetic_us TEXT,
          senses_json TEXT NOT NULL,
          examples_json TEXT NOT NULL,
          PRIMARY KEY (source, normalized)
        );
        CREATE INDEX idx_entries_norm ON entries(normalized, source);
        CREATE TABLE aliases (
          source TEXT NOT NULL,
          normalized TEXT NOT NULL,
          target TEXT NOT NULL,
          PRIMARY KEY (source, normalized)
        );
        CREATE INDEX idx_aliases_norm ON aliases(normalized, source);
        CREATE TABLE collocations (
          zh_key TEXT NOT NULL,
          en TEXT NOT NULL,
          cn TEXT NOT NULL
        );
        """
    )
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE entries_fts USING fts5(normalized, headword, definitions, tokenize='unicode61')"
        )
    except sqlite3.OperationalError:
        pass


def import_source(conn: sqlite3.Connection, source: str, path: str, parser, cfg: argparse.Namespace) -> dict:
    started = time.time()
    if not os.path.exists(path):
        raise SystemExit(f"{source}: file not found: {path}")
    mdx = MDX(path)
    links: dict[str, str] = {}
    article_keys: set[str] = set()
    entries = aliases = links_seen = skipped = 0
    insert = conn.cursor()
    fts_ok = True

    def add_entry(norm: str, parsed: dict) -> None:
        nonlocal entries, fts_ok
        cur = insert.execute(
            "INSERT OR IGNORE INTO entries(source, normalized, headword, phonetic_uk, phonetic_us, senses_json, examples_json) VALUES (?,?,?,?,?,?,?)",
            (
                source,
                norm,
                parsed["headword"],
                parsed.get("phonetic_uk"),
                parsed.get("phonetic_us"),
                json.dumps(parsed["senses"], ensure_ascii=False, separators=(",", ":")),
                json.dumps(parsed["examples"], ensure_ascii=False, separators=(",", ":")),
            ),
        )
        if cur.rowcount:
            entries += 1
            if fts_ok:
                try:
                    insert.execute(
                        "INSERT INTO entries_fts(normalized, headword, definitions) VALUES (?,?,?)",
                        (
                            norm,
                            parsed["headword"],
                            " ".join(d for s in parsed["senses"] for d in s["definitions"]),
                        ),
                    )
                except sqlite3.OperationalError:
                    fts_ok = False

    count = 0
    for key_bytes, value_bytes in mdx.items():
        count += 1
        if cfg.limit and count > cfg.limit:
            break
        key = key_bytes.decode("utf-8", "replace").strip()
        norm = normalize_key(key)
        if not norm:
            continue
        raw = value_bytes.decode("utf-8", "replace").strip()
        if raw.startswith("@@@LINK="):
            links_seen += 1
            if norm not in article_keys:
                target = raw[len("@@@LINK=") :].strip().splitlines()[0]
                target_norm = normalize_key(target)
                if target_norm and target_norm != norm:
                    # A key can repeat with several redirects (e.g. "carry out" points first to
                    # "carry sth↔out" and later to "carry-out"): keep the first phrasal-verb target.
                    links.setdefault(norm, target_norm)
            continue
        if not raw:
            skipped += 1
            continue
        if norm in article_keys:
            # A real article earlier in the MDX wins over later duplicates / links.
            skipped += 1
            continue
        try:
            parsed = parser(raw, key, cfg)
        except Exception as error:  # keep going; a handful of malformed entries must not abort an import
            skipped += 1
            if skipped <= 5:
                print(f"[{source}] parse error for {key!r}: {error}", flush=True)
            continue
        if not parsed:
            skipped += 1
            continue
        article_keys.add(norm)
        add_entry(norm, parsed)
        if entries and entries % 20000 == 0:
            print(
                f"[{source}] parsed {count} items, wrote {entries} entries ({time.time() - started:.0f}s)",
                flush=True,
            )

    # Resolve alias chains after all articles of this source are known.
    for alias, target in links.items():
        if alias in article_keys:
            continue
        seen = {alias}
        current = target
        while current not in article_keys and current in links and current not in seen:
            seen.add(current)
            current = links[current]
        if current in article_keys and current != alias:
            insert.execute(
                "INSERT OR IGNORE INTO aliases(source, normalized, target) VALUES (?,?,?)",
                (source, alias, current),
            )
            aliases += 1

    conn.commit()
    elapsed = time.time() - started
    result = {
        "items": count,
        "entries": entries,
        "aliases": aliases,
        "links": links_seen,
        "skipped": skipped,
        "seconds": round(elapsed, 1),
    }
    print(f"[{source}] done: {json.dumps(result, ensure_ascii=False)}", flush=True)
    return result


def import_collocations(conn: sqlite3.Connection, path: str, cfg: argparse.Namespace) -> dict:
    started = time.time()
    if not os.path.exists(path):
        raise SystemExit(f"collocations: file not found: {path}")
    mdx = MDX(path)
    rows = 0
    count = 0
    insert = conn.cursor()
    for key_bytes, value_bytes in mdx.items():
        count += 1
        if cfg.limit and count > cfg.limit:
            break
        zh_key = clean(key_bytes.decode("utf-8", "replace"))
        raw = value_bytes.decode("utf-8", "replace")
        for en_html, cn_html in COLLOC_PAIR_RE.findall(raw):
            en = strip_html(en_html)
            cn = strip_html(cn_html)
            if not en and not cn:
                continue
            insert.execute("INSERT INTO collocations(zh_key, en, cn) VALUES (?,?,?)", (zh_key, en, cn))
            rows += 1
        if count and count % 40000 == 0:
            print(f"[collocations] parsed {count} items, wrote {rows} pairs ({time.time() - started:.0f}s)", flush=True)
    conn.commit()
    result = {"items": count, "pairs": rows, "seconds": round(time.time() - started, 1)}
    print(f"[collocations] done: {json.dumps(result, ensure_ascii=False)}", flush=True)
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--oald", help="Oxford Advanced Learner's Dictionary (EN-ZH) .mdx")
    parser.add_argument("--merriam", help="Merriam-Webster's Advanced Learner's EN-ZH .mdx")
    parser.add_argument("--collocations", help="Oxford Collocations Dictionary (Chinese reverse lookup) .mdx")
    repo_root = Path(__file__).resolve().parent.parent
    parser.add_argument(
        "--out",
        default=str(repo_root / "data" / "dictionaries" / "dictionary.sqlite"),
        help="output SQLite path (default: data/dictionaries/dictionary.sqlite)",
    )
    parser.add_argument("--limit", type=int, default=0, help="only import the first N MDX items of each source (smoke tests)")
    parser.add_argument("--max-per-pos", type=int, default=MAX_PER_POS)
    parser.add_argument("--max-groups", type=int, default=MAX_GROUPS)
    parser.add_argument("--max-examples", type=int, default=MAX_EXAMPLES)
    cfg = parser.parse_args(argv)

    if not (cfg.oald or cfg.merriam or cfg.collocations):
        parser.error("provide at least one of --oald / --merriam / --collocations")

    out_path = Path(cfg.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = out_path.with_name(out_path.name + ".tmp")
    if temp_path.exists():
        temp_path.unlink()

    conn = sqlite3.connect(str(temp_path))
    conn.execute("PRAGMA journal_mode=OFF")
    conn.execute("PRAGMA synchronous=OFF")
    create_schema(conn)

    summary = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sources": {}}
    if cfg.oald:
        summary["sources"]["oald"] = import_source(conn, "oald", cfg.oald, parse_oald, cfg)
    if cfg.merriam:
        summary["sources"]["merriam"] = import_source(conn, "merriam", cfg.merriam, parse_merriam, cfg)
    if cfg.collocations:
        summary["sources"]["collocations"] = import_collocations(conn, cfg.collocations, cfg)

    counts = {
        "entries": conn.execute("SELECT COUNT(*) FROM entries").fetchone()[0],
        "aliases": conn.execute("SELECT COUNT(*) FROM aliases").fetchone()[0],
        "collocations": conn.execute("SELECT COUNT(*) FROM collocations").fetchone()[0],
    }
    summary["counts"] = counts
    meta = conn.cursor()
    meta.executemany("INSERT OR REPLACE INTO meta(key, value) VALUES (?,?)", [(k, json.dumps(v, ensure_ascii=False)) for k, v in summary.items()])
    conn.commit()
    conn.execute("PRAGMA optimize")
    conn.close()

    if out_path.exists():
        out_path.unlink()
    os.replace(temp_path, out_path)
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"wrote {out_path} ({size_mb:.1f} MB): {json.dumps(counts, ensure_ascii=False)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
