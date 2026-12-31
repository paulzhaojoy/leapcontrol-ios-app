#!/usr/bin/env python3
"""把 home.html 转成 C 字符串头文件 home_html.h（LeapInject.m 通过 #include 内嵌）。

用法:
    python3 gen_home_html.py [home.html] [home_html.h]

输出为若干相邻字符串字面量（每行不超过约 2000 个转义后字符，避免超过 C 标准
对单个逻辑行的长度限制），非 ASCII 字节用三位八进制转义，保证不依赖源文件编码。
"""
from __future__ import annotations

import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
MAX_LINE_CHARS = 1800


def escape_bytes(data: bytes) -> list[str]:
    """把 UTF-8 字节流切成若干段 C 字符串字面量内容（每段转义后不超过 MAX_LINE_CHARS）。"""
    chunks: list[str] = []
    cur: list[str] = []
    cur_len = 0

    def flush() -> None:
        nonlocal cur, cur_len
        if cur:
            chunks.append("".join(cur))
            cur = []
            cur_len = 0

    for b in data:
        if b == 0x22:      # "
            piece = '\\"'
        elif b == 0x5C:    # backslash
            piece = "\\\\"
        elif b == 0x3F:    # ? 避免三字符组
            piece = "\\?"
        elif b == 0x0A:
            piece = "\\n"
        elif b == 0x0D:
            piece = "\\r"
        elif b == 0x09:
            piece = "\\t"
        elif 0x20 <= b <= 0x7E:
            piece = chr(b)
        else:
            piece = "\\%03o" % b
        if cur_len + len(piece) > MAX_LINE_CHARS:
            flush()
        cur.append(piece)
        cur_len += len(piece)
    flush()
    return chunks


def main(argv: list[str]) -> int:
    src = pathlib.Path(argv[1]) if len(argv) > 1 else HERE / "home.html"
    dst = pathlib.Path(argv[2]) if len(argv) > 2 else HERE / "home_html.h"
    data = src.read_bytes()
    if b"</script>" not in data:
        print(f"warning: {src} 看起来不含 </script>，确认是完整 HTML", file=sys.stderr)
    chunks = escape_bytes(data)
    lines = [
        "// 由 official-inject/gen_home_html.py 从 home.html 自动生成，请勿手工编辑。",
        "#ifndef LP_INJECT_HOME_HTML_H",
        "#define LP_INJECT_HOME_HTML_H",
        "",
        "static const char kHomeHTML[] =",
    ]
    for i, chunk in enumerate(chunks):
        suffix = ";" if i == len(chunks) - 1 else ""
        lines.append('    "%s"%s' % (chunk, suffix))
    lines += ["", "#endif", ""]
    dst.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    print(f"wrote {dst} ({dst.stat().st_size} bytes, {len(chunks)} chunks, html {len(data)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
