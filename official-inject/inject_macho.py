#!/usr/bin/env python3
"""向 64 位 Mach-O 可执行文件注入一条 LC_LOAD_DYLIB（不移动已有数据）。

原理：Mach-O 头部（mach_header_64 + load commands）与第一个 section 之间有页对齐
留下的 padding（官方零跑 App 主二进制 0x3ce0 起约 14KB 全零）。只要 padding 足够
容纳新的 dylib_command，就可以就地写入并把 header 的 ncmds / sizeofcmds 各加一，
其余段、section 偏移、签名数据偏移全部保持不变。注入后需重新签名（codesign）。

用法:
    python3 inject_macho.py <MachO可执行文件> <@executable_path/Frameworks/LeapInject.dylib>
    python3 inject_macho.py --print <MachO可执行文件>

退出码: 0 成功（或已存在同路径 LC），非 0 失败。
"""
from __future__ import annotations

import struct
import sys

MH_MAGIC_64 = 0xFEEDFACF
FAT_MAGIC = 0xCAFEBABE
FAT_MAGIC_64 = 0xCAFEBABF
MH_EXECUTE = 2
LC_LOAD_DYLIB = 0x0C
LC_LOAD_WEAK_DYLIB = 0x80000018
LC_SEGMENT_64 = 0x19
LC_CODE_SIGNATURE = 0x1D
HEADER_SIZE = 32
DYLIB_CMD_BASE = 24  # cmd + cmdsize + name.offset + timestamp + current_version + compatibility_version


def align8(n: int) -> int:
    return (n + 7) & ~7


def build_cmd(dylib_path: str) -> bytes:
    raw = dylib_path.encode("utf-8") + b"\x00"
    cmdsize = align8(DYLIB_CMD_BASE + len(raw))
    header = struct.pack(
        "<IIIIII",
        LC_LOAD_DYLIB,
        cmdsize,
        DYLIB_CMD_BASE,  # name.offset
        2,               # timestamp
        0x00010000,      # current_version 1.0.0
        0x00010000,      # compatibility_version 1.0.0
    )
    return header + raw + b"\x00" * (cmdsize - DYLIB_CMD_BASE - len(raw))


def parse_header(f) -> tuple:
    f.seek(0)
    head = f.read(HEADER_SIZE)
    if len(head) < HEADER_SIZE:
        raise ValueError("文件太小，不是 Mach-O")
    magic_le = struct.unpack_from("<I", head, 0)[0]
    if magic_le == MH_MAGIC_64:
        endian = "<"
    else:
        magic_be = struct.unpack_from(">I", head, 0)[0]
        if magic_be == MH_MAGIC_64:
            endian = ">"
        elif magic_be in (FAT_MAGIC, FAT_MAGIC_64):
            raise ValueError("这是 fat/通用二进制，请先按架构拆分（lipo -thin arm64）后再注入")
        else:
            raise ValueError("不是 64 位 Mach-O（magic=0x%08x）" % magic_le)
    fields = struct.unpack_from(endian + "IIIIIIII", head, 0)
    magic, cputype, cpusubtype, filetype, ncmds, sizeofcmds, flags, reserved = fields
    return endian, magic, cputype, cpusubtype, filetype, ncmds, sizeofcmds, flags, reserved


def inspect(f, endian: str, ncmds: int, sizeofcmds: int) -> dict:
    """遍历 load commands，收集已有 dylib、最小 section 文件偏移等信息。"""
    f.seek(0, 2)
    file_size = f.tell()
    dylibs: list[str] = []
    min_section_offset = None
    code_sig = None
    off = HEADER_SIZE
    for _ in range(ncmds):
        f.seek(off)
        raw = f.read(8)
        if len(raw) < 8:
            raise ValueError("load commands 截断 @" + hex(off))
        cmd, cmdsize = struct.unpack(endian + "II", raw)
        if cmdsize < 8 or off + cmdsize > HEADER_SIZE + sizeofcmds + 8:
            raise ValueError("load command 大小异常 @%s cmd=0x%x size=%d" % (hex(off), cmd, cmdsize))
        if cmd in (LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB):
            body = f.read(cmdsize - 8)
            name_off = struct.unpack_from(endian + "I", body, 0)[0]
            # name.offset 相对 command 起始（= body 起始前 8 字节的 cmd+cmdsize）
            if 8 <= name_off < 8 + len(body):
                name = body[name_off - 8:].split(b"\x00", 1)[0].decode("utf-8", "replace")
                dylibs.append(name)
        elif cmd == LC_SEGMENT_64:
            body = f.read(cmdsize - 8)
            nsects = struct.unpack_from(endian + "I", body, 56)[0]
            seg_off = 64
            for j in range(nsects):
                base = seg_off + j * 80
                if base + 52 > len(body):
                    break
                sect_off = struct.unpack_from(endian + "I", body, base + 48)[0]
                sect_size = struct.unpack_from(endian + "Q", body, base + 40)[0]
                if sect_off > 0 and sect_size > 0:
                    if min_section_offset is None or sect_off < min_section_offset:
                        min_section_offset = sect_off
        elif cmd == LC_CODE_SIGNATURE:
            body = f.read(cmdsize - 8)
            code_sig = struct.unpack_from(endian + "II", body, 0)
        off += cmdsize
    if off != HEADER_SIZE + sizeofcmds:
        raise ValueError(
            "load commands 实际结束位置 0x%x 与 header.sizeofcmds 推算的 0x%x 不一致"
            % (off, HEADER_SIZE + sizeofcmds)
        )
    return {
        "file_size": file_size,
        "dylibs": dylibs,
        "min_section_offset": min_section_offset,
        "code_sig": code_sig,
        "cmds_end": off,
    }


def inject(binary_path: str, dylib_path: str) -> str:
    if not dylib_path.startswith("@") and "/" not in dylib_path:
        raise ValueError("dylib 安装路径应为 @executable_path/... 或以 / 开头的绝对路径: " + dylib_path)
    with open(binary_path, "r+b") as f:
        endian, magic, cputype, cpusubtype, filetype, ncmds, sizeofcmds, flags, reserved = parse_header(f)
        if filetype != MH_EXECUTE:
            raise ValueError("目标不是可执行文件（filetype=%d）" % filetype)
        info = inspect(f, endian, ncmds, sizeofcmds)
        for name in info["dylibs"]:
            if name.endswith(dylib_path.rsplit("/", 1)[-1]) and dylib_path in name:
                return "already: %s 已包含 %s" % (binary_path, name)
        cmd = build_cmd(dylib_path)
        cmds_end = info["cmds_end"]
        min_sect = info["min_section_offset"]
        if min_sect is None or min_sect <= cmds_end:
            raise ValueError("无法定位第一个 section 的文件偏移，拒绝注入")
        padding = min_sect - cmds_end
        if padding < len(cmd):
            raise ValueError(
                "头部 padding 不足：需要 %d 字节，仅有 %d 字节（cmds_end=0x%x, first_sect=0x%x）"
                % (len(cmd), padding, cmds_end, min_sect)
            )
        # 校验要写入的 padding 区域确实全为 0（防止覆盖真实数据）
        f.seek(cmds_end)
        pad = f.read(len(cmd))
        if any(pad):
            raise ValueError("cmds_end 之后 %d 字节非零（0x%x），拒绝就地覆盖" % (len(cmd), cmds_end))
        # 1) 写入新 load command
        f.seek(cmds_end)
        f.write(cmd)
        # 2) 更新 ncmds (offset 16) 与 sizeofcmds (offset 20)
        f.seek(16)
        f.write(struct.pack(endian + "II", ncmds + 1, sizeofcmds + len(cmd)))
        f.flush()
        # 3) 回读校验
        f.seek(0)
        check = struct.unpack(endian + "IIIIIIII", f.read(HEADER_SIZE))
        if check[4] != ncmds + 1 or check[5] != sizeofcmds + len(cmd):
            raise ValueError("注入后回读 header 失败")
        return (
            "injected: %s <- %s (cmd %d bytes, cmds_end 0x%x -> 0x%x, first_sect 0x%x, padding %d)"
            % (binary_path, dylib_path, len(cmd), cmds_end, cmds_end + len(cmd), min_sect, padding)
        )


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[1] == "--print":
        with open(argv[2], "rb") as f:
            endian, magic, cputype, cpusubtype, filetype, ncmds, sizeofcmds, flags, reserved = parse_header(f)
            info = inspect(f, endian, ncmds, sizeofcmds)
        print("filetype=%d cputype=0x%x ncmds=%d sizeofcmds=%d cmds_end=0x%x padding=%d code_sig=%s"
              % (filetype, cputype, ncmds, sizeofcmds, info["cmds_end"],
                 (info["min_section_offset"] or 0) - info["cmds_end"], info["code_sig"]))
        for d in info["dylibs"]:
            print("  dylib:", d)
        return 0
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        print(inject(argv[1], argv[2]))
    except Exception as exc:  # noqa: BLE001
        print("inject failed: %s" % exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
