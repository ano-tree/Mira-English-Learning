#!/usr/bin/env python3
"""Import one MDX dictionary into a standalone SQLite file for English Learning.

The generated database uses the same entries/aliases layout as the built-in dictionary
database, with source = "custom". Only files the user legally owns should be imported;
never commit MDX files or generated dictionary databases.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sqlite3
import sys
import time
from pathlib import Path


BASE = Path(__file__).resolve().parent


def load_base_module():
    spec = importlib.util.spec_from_file_location("import_dictionaries", BASE / "import-dictionaries.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load scripts/import-dictionaries.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def detect_kind(mdx, path: Path) -> str:
    samples: list[str] = []
    for _key, value in mdx.items():
        raw = value.decode("utf-8", "replace").strip()
        if not raw or raw.startswith("@@@LINK="):
            continue
        samples.append(raw)
        if len(samples) >= 25:
            break
    joined = "\n".join(samples)
    lower = joined.lower()
    name = path.stem.lower()
    if "entry_v2" in lower or "hpron_word" in lower or "pron_w" in lower:
        return "merriam"
    if 'class="en"' in lower and 'class="cn"' in lower:
        return "collocations"
    if "pron-g-blk" in lower or "pron-gs" in lower or "<phon" in lower or ("<def" in lower and "<chn" in lower):
        return "oald"
    if "merriam" in name or "韦氏" in name:
        return "merriam"
    if "oald" in name or "牛津高阶" in name:
        return "oald"
    if "搭配" in name or "collocation" in name:
        return "collocations"
    return "generic"


def generic_parser(mod, raw: str, key: str, _cfg):
    soup = mod.BeautifulSoup(raw, "lxml")
    for tag in soup(["head", "script", "style", "link"]):
        tag.decompose()
    text = mod.clean(soup.get_text(" ", strip=True))
    if not text:
        return None
    return {
        "headword": mod.clean(key),
        "phonetic_uk": None,
        "phonetic_us": None,
        "senses": [{"partOfSpeech": "释义", "definitions": [text[:800]]}],
        "examples": [],
    }


def import_collocations(mod, conn: sqlite3.Connection, path: Path) -> dict:
    mdx = mod.MDX(str(path))
    insert = conn.cursor()
    entries = 0
    items = 0
    for key_bytes, value_bytes in mdx.items():
        items += 1
        zh_key = mod.clean(key_bytes.decode("utf-8", "replace"))
        raw = value_bytes.decode("utf-8", "replace")
        definitions: list[str] = []
        for en_html, cn_html in mod.COLLOC_PAIR_RE.findall(raw):
            en = mod.strip_html(en_html)
            cn = mod.strip_html(cn_html)
            line = f"{en} — {cn}" if en and cn else (en or cn)
            if line and line not in definitions:
                definitions.append(line)
            if len(definitions) >= 30:
                break
        if not zh_key or not definitions:
            continue
        norm = mod.normalize_key(zh_key)
        cur = insert.execute(
            "INSERT OR IGNORE INTO entries(source, normalized, headword, phonetic_uk, phonetic_us, senses_json, examples_json) VALUES (?,?,?,?,?,?,?)",
            (
                "custom",
                norm,
                zh_key,
                None,
                None,
                json.dumps([{"partOfSpeech": "搭配", "definitions": definitions}], ensure_ascii=False, separators=(",", ":")),
                "[]",
            ),
        )
        if cur.rowcount:
            entries += 1
    conn.commit()
    return {"kind": "collocations", "items": items, "entries": entries, "aliases": 0}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="source .mdx file")
    parser.add_argument("--out", required=True, help="output .sqlite path")
    parser.add_argument("--name", default="", help="display name stored in meta")
    args = parser.parse_args(argv)

    source = Path(args.input).resolve()
    out = Path(args.out).resolve()
    if not source.exists():
        print(json.dumps({"ok": False, "error": "file not found"}, ensure_ascii=False))
        return 2

    mod = load_base_module()
    cfg = argparse.Namespace(limit=0, max_per_pos=4, max_groups=4, max_examples=4)
    out.parent.mkdir(parents=True, exist_ok=True)

    mdx = mod.MDX(str(source))
    kind = detect_kind(mdx, source)
    conn = sqlite3.connect(str(out))
    conn.execute("PRAGMA journal_mode=OFF")
    conn.execute("PRAGMA synchronous=OFF")
    mod.create_schema(conn)
    started = time.time()
    try:
        if kind == "collocations":
            summary = import_collocations(mod, conn, source)
        else:
            parser_fn = mod.parse_oald if kind == "oald" else mod.parse_merriam if kind == "merriam" else lambda raw, key, c: generic_parser(mod, raw, key, c)
            result = mod.import_source(conn, "custom", str(source), parser_fn, cfg)
            summary = {
                "kind": kind,
                "items": result.get("items", 0),
                "entries": result.get("entries", 0),
                "aliases": result.get("aliases", 0),
            }
        if summary["entries"] <= 0:
            print(json.dumps({"ok": False, "error": "没有导入到可用词条"}, ensure_ascii=False))
            return 3
        conn.execute(
            "INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
            ("name", args.name or source.stem, "kind", summary["kind"], "imported_at", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "seconds", f"{time.time() - started:.1f}"),
        )
        conn.commit()
    except Exception as error:  # noqa: BLE001 - CLI boundary
        conn.close()
        print(json.dumps({"ok": False, "error": str(error)[:500]}, ensure_ascii=False))
        return 4
    finally:
        try:
            conn.close()
        except Exception:
            pass

    print(
        json.dumps(
            {
                "ok": True,
                "kind": summary["kind"],
                "entries": summary["entries"],
                "aliases": summary["aliases"],
                "items": summary.get("items", 0),
                "seconds": round(time.time() - started, 1),
            },
            ensure_ascii=False,
        ),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
