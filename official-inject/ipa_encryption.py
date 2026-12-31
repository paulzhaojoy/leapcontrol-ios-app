#!/usr/bin/env python3
"""检查 / 修复 iOS IPA（或 .app 目录）里 Mach-O 的 FairPlay 加密标记。

背景：
  TrollStore 2.0.9+ 安装时如果发现待安装 App 的「主二进制」带
  LC_ENCRYPTION_INFO(_64) 且 cryptid != 0，会直接拒绝并报：
      Error 180: The app you tried to install has an encrypted main binary ...
  这就是「dump 的 IPA 无法安装，显示安装错误 180」的直接原因。

本脚本做两件事：
  check  扫描 IPA / .app 内所有 Mach-O（含 fat 二进制与嵌套的
         Frameworks / PlugIns / Extensions），列出 cryptid 与加密区间，
         并对 cryptoff/cryptsize 区域算信息熵：熵 >= 7.5 说明该页
         仍然是密文（属于残次砸壳包；即使把 cryptid 置 0 装上，
         程序执行到那一页也会闪退）。
  fix    把所有 Mach-O 的 cryptid 清零，输出新的 IPA（不改动任何密文数据，
         不要指望它能把残页变成明文）。.app 目录则原地修改。

用法：
  python3 ipa_encryption.py check <file.ipa | App.app>
  python3 ipa_encryption.py fix   <file.ipa> [out.ipa]
  python3 ipa_encryption.py fix   <App.app>            # 原地清零

退出码：
  check: 0 = 没有加密标记也没有残页；1 = 存在 cryptid != 0 或残页
  fix:   0 = 处理完成（可能仍有残页，会打印警告）；2 = 用法/IO 错误
"""

from __future__ import annotations

import argparse
import math
import os
import struct
import sys
import zipfile

THIN_MAGICS = {
    b"\xcf\xfa\xed\xfe": ("<", 64),  # MH_MAGIC_64 (little-endian)
    b"\xce\xfa\xed\xfe": ("<", 32),  # MH_MAGIC    (little-endian)
    b"\xfe\xed\xfa\xcf": (">", 64),  # MH_CIGAM_64
    b"\xfe\xed\xfa\xce": (">", 32),  # MH_CIGAM
}
FAT_MAGIC = b"\xca\xfe\xba\xbe"       # big-endian fat
FAT_CIGAM = b"\xbe\xba\xfe\xca"       # little-endian fat
FAT_MAGIC_64 = b"\xca\xfe\xba\xbf"    # big-endian fat64
FAT_CIGAM_64 = b"\xbf\xba\xfe\xca"    # little-endian fat64

LC_ENCRYPTION_INFO = 0x21
LC_ENCRYPTION_INFO_64 = 0x2C

CPU_ARM64 = 0x0100000C
CPU_ARM64_32 = 0x0200000C
CPU_ARM = 0x0000000C

ENTROPY_WARN = 7.5  # 明文代码通常 < 6.5；密文页接近 8.0


def entropy(data: bytes) -> float:
    if not data:
        return 0.0
    counts = [0] * 256
    for b in data:
        counts[b] += 1
    n = len(data)
    e = 0.0
    for c in counts:
        if c:
            p = c / n
            e -= p * math.log2(p)
    return e


def arch_name(cputype: int, cpusubtype: int) -> str:
    base = cputype & 0xFFFFFFFF
    if base == CPU_ARM64:
        return "arm64"
    if base == CPU_ARM64_32:
        return "arm64_32"
    if base == CPU_ARM:
        return "armv7"
    return "cpu%#x" % base


def is_macho(data: bytes) -> bool:
    if len(data) < 32:
        return False
    m = data[:4]
    return m in THIN_MAGICS or m in (FAT_MAGIC, FAT_CIGAM, FAT_MAGIC_64, FAT_CIGAM_64)


def parse_thin(buf: bytes, slice_off: int, slice_size: int, arch: str) -> list[dict]:
    """解析一个 thin Mach-O slice，返回其中所有 LC_ENCRYPTION_INFO(_64) 信息。"""
    if slice_off + 32 > len(buf):
        return []
    magic = buf[slice_off:slice_off + 4]
    if magic not in THIN_MAGICS:
        return []
    endian, bits = THIN_MAGICS[magic]
    if bits == 64:
        ncmds, sizeofcmds = struct.unpack_from(endian + "II", buf, slice_off + 16)
        lc_off = slice_off + 32
    else:
        ncmds, sizeofcmds = struct.unpack_from(endian + "II", buf, slice_off + 16)
        lc_off = slice_off + 28
    out: list[dict] = []
    off = lc_off
    end = min(slice_off + slice_size, off + sizeofcmds)
    for _ in range(ncmds):
        if off + 8 > end:
            break
        cmd, cmdsize = struct.unpack_from(endian + "II", buf, off)
        if cmdsize < 8 or off + cmdsize > slice_off + slice_size:
            break
        if cmd in (LC_ENCRYPTION_INFO, LC_ENCRYPTION_INFO_64) and cmdsize >= 20:
            cryptoff, cryptsize, cryptid = struct.unpack_from(endian + "III", buf, off + 8)
            out.append({
                "arch": arch,
                "kind": "LC_ENCRYPTION_INFO_64" if cmd == LC_ENCRYPTION_INFO_64 else "LC_ENCRYPTION_INFO",
                "cmd_off": off,           # cryptid 位于 cmd_off + 16
                "endian": endian,
                "cryptoff": cryptoff,
                "cryptsize": cryptsize,
                "cryptid": cryptid,
                "slice_off": slice_off,
                "slice_size": slice_size,
            })
        off += cmdsize
    return out


def parse_macho(data: bytes) -> list[dict]:
    """返回该文件所有 Mach-O slice 中的加密信息条目（含 slice 偏移）。"""
    magic = data[:4]
    if magic in THIN_MAGICS:
        e, _ = THIN_MAGICS[magic]
        cputype, cpusubtype = struct.unpack_from(e + "II", data, 4)
        return parse_thin(data, 0, len(data), arch_name(cputype, cpusubtype))
    if magic in (FAT_MAGIC, FAT_CIGAM, FAT_MAGIC_64, FAT_CIGAM_64):
        endian = ">" if magic in (FAT_MAGIC, FAT_MAGIC_64) else "<"
        is64 = magic in (FAT_MAGIC_64, FAT_CIGAM_64)
        nfat = struct.unpack_from(endian + "I", data, 4)[0]
        if nfat == 0 or nfat > 64:
            return []
        res: list[dict] = []
        off = 8
        for _ in range(nfat):
            if is64:
                if off + 32 > len(data):
                    break
                cputype, cpusubtype, sf_off, sf_size, _align, _res = struct.unpack_from(endian + "IIQQII", data, off)
                off += 32
            else:
                if off + 20 > len(data):
                    break
                cputype, cpusubtype, sf_off, sf_size, _align = struct.unpack_from(endian + "IIIII", data, off)
                off += 20
            if sf_off + sf_size > len(data) or sf_size == 0:
                continue
            res.extend(parse_thin(data, sf_off, sf_size, arch_name(cputype, cpusubtype)))
        return res
    return []


def inspect_entry(data: bytes, ent: dict) -> dict:
    """计算加密区间信息：是否越界、信息熵、是否残页。"""
    coff = ent["slice_off"] + ent["cryptoff"]
    csz = ent["cryptsize"]
    info = dict(ent)
    info["in_bounds"] = csz == 0 or (coff >= 0 and coff + csz <= len(data))
    info["entropy"] = None
    info["residual"] = False
    if csz >= 256 and info["in_bounds"]:
        info["entropy"] = entropy(data[coff:coff + csz])
        info["residual"] = info["entropy"] >= ENTROPY_WARN
    return info


def zero_cryptid(data: bytearray, ent: dict) -> bool:
    """把条目对应的 cryptid 清零，返回是否有改动。"""
    if ent["cryptid"] == 0:
        return False
    struct.pack_into(ent["endian"] + "I", data, ent["cmd_off"] + 16, 0)
    return True


def describe(label: str, items: list[dict]) -> tuple[int, int]:
    """打印单个 Mach-O 的检查结果，返回 (加密条目数, 残页数)。"""
    enc = 0
    residual = 0
    print("  [Mach-O] %s" % label)
    for it in items:
        ent_txt = "%s @%#x: cryptoff=%#x cryptsize=%d cryptid=%d" % (
            it["kind"], it["cmd_off"], it["cryptoff"], it["cryptsize"], it["cryptid"])
        flags = []
        if it["cryptid"] != 0:
            enc += 1
            flags.append("cryptid!=0 (TrollStore 会报 180)")
        if it.get("residual"):
            residual += 1
            flags.append("熵 %.2f，仍为密文残页（运行到该页会闪退）" % it["entropy"])
        elif it.get("entropy") is not None:
            flags.append("熵 %.2f" % it["entropy"])
        if not it.get("in_bounds", True):
            flags.append("加密区间越界(文件被截断?)")
        print("      %s%s" % (ent_txt, ("  <- " + "; ".join(flags)) if flags else ""))
    return enc, residual


def check_path(path: str) -> int:
    if os.path.isdir(path):
        total_enc = 0
        total_res = 0
        found = 0
        for root, _dirs, files in os.walk(path):
            for fn in files:
                p = os.path.join(root, fn)
                try:
                    with open(p, "rb") as f:
                        data = f.read()
                except OSError:
                    continue
                if not is_macho(data):
                    continue
                items = parse_macho(data)
                if not items:
                    continue
                found += 1
                items = [inspect_entry(data, e) for e in items]
                e, r = describe(os.path.relpath(p, path), items)
                total_enc += e
                total_res += r
        print("汇总: %d 个带加密信息的 Mach-O，cryptid!=0 共 %d 处，残页 %d 处" % (found, total_enc, total_res))
        return 1 if (total_enc or total_res) else 0

    if not zipfile.is_zipfile(path):
        print("不是 IPA/ZIP 也不是目录: %s" % path, file=sys.stderr)
        return 2
    total_enc = 0
    total_res = 0
    found = 0
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            data = z.read(info.filename)
            if not is_macho(data):
                continue
            items = parse_macho(data)
            if not items:
                continue
            found += 1
            items = [inspect_entry(data, e) for e in items]
            e, r = describe(info.filename, items)
            total_enc += e
            total_res += r
    print("汇总: %d 个带加密信息的 Mach-O，cryptid!=0 共 %d 处，残页 %d 处" % (found, total_enc, total_res))
    return 1 if (total_enc or total_res) else 0


def fix_app_dir(path: str) -> int:
    changed_files = 0
    changed_fields = 0
    residual = 0
    print("清零 .app 目录内所有 Mach-O 的 cryptid: %s" % path)
    for root, _dirs, files in os.walk(path):
        for fn in files:
            p = os.path.join(root, fn)
            try:
                with open(p, "rb") as f:
                    data = f.read()
            except OSError:
                continue
            if not is_macho(data):
                continue
            items = [inspect_entry(data, e) for e in parse_macho(data)]
            if not items:
                continue
            buf = bytearray(data)
            changed = False
            for it in items:
                if zero_cryptid(buf, it):
                    changed = True
                    changed_fields += 1
                if it["residual"]:
                    residual += 1
                    print("  warning: %s 存在残页 cryptoff=%#x cryptsize=%d 熵=%.2f —— cryptid 已清零可以安装，"
                          "但运行到该页仍会闪退，建议重新砸壳" % (
                              os.path.relpath(p, path), it["cryptoff"], it["cryptsize"], it["entropy"]))
            if changed:
                with open(p, "wb") as f:
                    f.write(bytes(buf))
                changed_files += 1
    print("完成: 修改 %d 个文件，清零 %d 处 cryptid，残页 %d 处" % (changed_files, changed_fields, residual))
    return 0


def fix_single_file(path: str) -> int:
    """原地清零单个 Mach-O 文件的 cryptid（调试/手工注入场景用）。"""
    with open(path, "rb") as f:
        data = f.read()
    if not is_macho(data):
        print("不是 Mach-O 文件: %s" % path, file=sys.stderr)
        return 2
    items = [inspect_entry(data, e) for e in parse_macho(data)]
    if not items:
        print("该 Mach-O 没有 LC_ENCRYPTION_INFO(_64): %s" % path)
        return 0
    buf = bytearray(data)
    changed = 0
    residual = 0
    for it in items:
        if zero_cryptid(buf, it):
            changed += 1
        if it["residual"]:
            residual += 1
            print("  warning: %s 存在残页 cryptoff=%#x cryptsize=%d 熵=%.2f —— cryptid 已清零可以安装，"
                  "但运行到该页仍会闪退，建议重新砸壳" % (path, it["cryptoff"], it["cryptsize"], it["entropy"]))
    if changed:
        with open(path, "wb") as f:
            f.write(bytes(buf))
    print("完成: 清零 %d 处 cryptid，残页 %d 处" % (changed, residual))
    return 0


def fix_ipa(inp: str, out: str) -> int:
    if not zipfile.is_zipfile(inp):
        print("不是 IPA/ZIP: %s" % inp, file=sys.stderr)
        return 2
    if os.path.abspath(inp) == os.path.abspath(out):
        print("输出路径不能与输入相同，请换一个文件名", file=sys.stderr)
        return 2
    changed_files = 0
    changed_fields = 0
    residual = 0
    print("清零 IPA 内所有 Mach-O 的 cryptid: %s -> %s" % (inp, out))
    with zipfile.ZipFile(inp) as zin, zipfile.ZipFile(out, "w") as zout:
        for info in zin.infolist():
            data = zin.read(info.filename) if not info.is_dir() else b""
            if not info.is_dir() and is_macho(data):
                items = [inspect_entry(data, e) for e in parse_macho(data)]
                if items:
                    buf = bytearray(data)
                    changed = False
                    for it in items:
                        if zero_cryptid(buf, it):
                            changed = True
                            changed_fields += 1
                        if it["residual"]:
                            residual += 1
                            print("  warning: %s 存在残页 cryptoff=%#x cryptsize=%d 熵=%.2f —— cryptid 已清零可以安装，"
                                  "但运行到该页仍会闪退，建议重新砸壳" % (
                                      info.filename, it["cryptoff"], it["cryptsize"], it["entropy"]))
                    if changed:
                        data = bytes(buf)
                        changed_files += 1
            if info.is_dir():
                zout.writestr(info, b"")
            else:
                zout.writestr(info, data)
    print("完成: 修改 %d 个文件，清零 %d 处 cryptid，残页 %d 处" % (changed_files, changed_fields, residual))
    if residual:
        print("NOTE: 该包是残次砸壳包（仍有密文页）。清零后 TrollStore 能安装（不再报 180），但运行到残页会闪退。")
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="检查 / 修复 iOS IPA 的 FairPlay 加密标记（TrollStore 错误 180）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_check = sub.add_parser("check", help="只检查，不修改")
    p_check.add_argument("path", help="IPA 文件或 .app 目录")
    p_fix = sub.add_parser("fix", help="清零 cryptid；IPA 输出新文件，.app 目录原地修改")
    p_fix.add_argument("path", help="IPA 文件或 .app 目录")
    p_fix.add_argument("out", nargs="?", default=None, help="输出 IPA（仅 fix IPA 时使用；默认 <原名>-fixed.ipa）")
    args = ap.parse_args(argv)

    if args.cmd == "check":
        return check_path(args.path)
    if args.cmd == "fix":
        if os.path.isdir(args.path):
            return fix_app_dir(args.path)
        if not os.path.isfile(args.path):
            print("文件不存在: %s" % args.path, file=sys.stderr)
            return 2
        with open(args.path, "rb") as f:
            head = f.read(64)
        if is_macho(head) and not zipfile.is_zipfile(args.path):
            return fix_single_file(args.path)
        out = args.out
        if not out:
            stem, ext = os.path.splitext(args.path)
            out = stem + "-fixed" + (ext or ".ipa")
        return fix_ipa(args.path, out)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
