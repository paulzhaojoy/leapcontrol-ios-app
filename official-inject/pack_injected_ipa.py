#!/usr/bin/env python3
"""不依赖 macOS：把 LeapInject.dylib 注入官方 IPA，产出 TrollStore 可直接安装的注入版 IPA。

做的事情（纯 Python 标准库，Windows / macOS / Linux 均可）：
  1. 解压官方 IPA，定位 Payload/*.app 与主程序（Info.plist 的 CFBundleExecutable）；
  2. 用 inject_macho.py 给主程序写入 LC_LOAD_DYLIB @executable_path/Frameworks/LeapInject.dylib；
  3. 把 dylib 放到 <App>.app/Frameworks/LeapInject.dylib；
  4. 离线修补 App 内所有 arm64 Mach-O 的内联 `mov x0,#1; mov w16,#1; svc #0x80`（SYS_exit(1)）：
     JGBSDK.framework 里有 70 处，检测到越狱/注入后直接进内核退出，绕过 libc 的 exit/_exit。
     运行时改代码页在 App Store 签名下会 SIGBUS（23:52 实测），所以必须在打包时离线改。
  5. 用 ipa_encryption.py 清零所有 Mach-O 的 FairPlay 加密标记（避免 TrollStore 安装报 180），
     并打印残页警告（残页 > 0 说明砸壳包不完整，装上后运行到残页仍会闪退）；
  6. 删除 <App>.app/_CodeSignature（旧资源签名对重签已无意义）；
  7. 重新打包为 IPA（签名交给 TrollStore 安装时按平台签名完成）。

用法：
  python3 pack_injected_ipa.py <官方IPA> <LeapInject.dylib> [输出IPA]
默认输出为 <输入名>-injected.ipa（与输入同目录）。
"""

from __future__ import annotations

import os
import plistlib
import shutil
import stat
import struct
import sys
import tempfile
import zipfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import inject_macho  # noqa: E402
import ipa_encryption  # noqa: E402

DYLIB_INSTALL_PATH = "@executable_path/Frameworks/LeapInject.dylib"
DYLIB_REL = "Frameworks/LeapInject.dylib"


def check_dylib(path: str) -> None:
    with open(path, "rb") as f:
        head = f.read(32)
    if head[:4] != b"\xcf\xfa\xed\xfe":
        raise ValueError("dylib 不是 64 位 Mach-O（magic=%s）: %s" % (head[:4].hex(), path))
    filetype = struct.unpack_from("<I", head, 12)[0]
    cputype = struct.unpack_from("<I", head, 4)[0]
    if filetype != 6:
        raise ValueError("目标文件不是 MH_DYLIB（filetype=%d）: %s" % (filetype, path))
    if cputype & 0xFFFFFFFF != 0x0100000C:
        raise ValueError("dylib 架构不是 arm64（cputype=0x%x）: %s" % (cputype, path))


SVC_EXIT = 0xD4001001          # svc #0x80
MOV_W16_1 = 0x52800030         # mov w16, #1
MOV_X16_1 = 0xD2800030         # mov x16, #1
INS_RET = 0xD65F03C0           # ret
MH_MAGIC_64 = b"\xcf\xfa\xed\xfe"
LC_SEGMENT_64 = 0x19


def _is_ret(w: int) -> bool:
    return (w & 0xFFFFFC1F) == 0xD65F0000


def _is_b(w: int) -> bool:
    return (w & 0xFC000000) == 0x14000000


def _is_bcond(w: int) -> bool:
    return (w & 0xFF000010) == 0x54000000


def _is_bl(w: int) -> bool:
    return (w & 0xFC000000) == 0x94000000


def patch_svc_exits_slice(buf: bytearray, slice_off: int) -> tuple[int, int, int, int]:
    """修补一个 thin arm64 Mach-O slice 内的内联 svc SYS_exit，返回 (hits, branch, ret, unresolved)。"""
    if buf[slice_off:slice_off + 4] != MH_MAGIC_64:
        return 0, 0, 0, 0
    cputype = struct.unpack_from("<I", buf, slice_off + 4)[0]
    if cputype != 0x0100000C:
        return 0, 0, 0, 0
    ncmds = struct.unpack_from("<I", buf, slice_off + 16)[0]
    lc_off = slice_off + 32
    text_off = text_size = text_va = 0
    stubs: list[tuple[int, int]] = []
    for _ in range(ncmds):
        if lc_off + 8 > len(buf):
            break
        cmd, cmdsize = struct.unpack_from("<II", buf, lc_off)
        if cmdsize < 8:
            break
        if cmd == LC_SEGMENT_64 and cmdsize >= 72:
            segname = bytes(buf[lc_off + 8:lc_off + 24]).split(b"\0", 1)[0]
            if segname == b"__TEXT":
                seg_va, _vmsize, seg_fileoff = struct.unpack_from("<QQQ", buf, lc_off + 24)
                nsects = struct.unpack_from("<I", buf, lc_off + 64)[0]
                so = lc_off + 72
                for _s in range(nsects):
                    if so + 80 > lc_off + cmdsize:
                        break
                    sectname = bytes(buf[so:so + 16]).split(b"\0", 1)[0]
                    addr, size, offset = struct.unpack_from("<QQI", buf, so + 32)
                    if offset == 0:
                        offset = addr - seg_va + seg_fileoff
                    if sectname == b"__text":
                        text_off = slice_off + offset
                        text_va = addr
                        text_size = size
                    elif sectname in (b"__stubs", b"__stub_helper"):
                        stubs.append((addr, addr + size))
                    so += 80
            # 其他段不关心
        lc_off += cmdsize

    if not text_off or not text_size:
        return 0, 0, 0, 0
    stub_lo = min((a for a, _b in stubs), default=0)
    stub_hi = max((b for _a, b in stubs), default=0)
    hits = branch_n = ret_n = unresolved = 0
    end = min(text_off + text_size, len(buf))
    p = text_off
    while p + 4 <= end:
        w = struct.unpack_from("<I", buf, p)[0]
        if w != SVC_EXIT or p < text_off + 8:
            p += 4
            continue
        p1 = struct.unpack_from("<I", buf, p - 4)[0]
        p2 = struct.unpack_from("<I", buf, p - 8)[0]
        if p1 not in (MOV_W16_1, MOV_X16_1) and p2 not in (MOV_W16_1, MOV_X16_1):
            p += 4
            continue
        hits += 1
        q = p - 8
        done = False
        for _step in range(12):
            if q < text_off + 4:
                break
            ins = struct.unpack_from("<I", buf, q)[0]
            if _is_bcond(ins):
                imm = (ins >> 5) & 0x7FFFF
                if imm & 0x40000:
                    imm -= 0x80000
                q_va = text_va + (q - text_off)
                target = q_va + imm * 4
                p_va = text_va + (p - text_off)
                delta = target - p_va
                if delta % 4 == 0 and -(1 << 27) <= delta < (1 << 27):
                    struct.pack_into("<I", buf, p, 0x14000000 | ((delta >> 2) & 0x03FFFFFF))
                    branch_n += 1
                done = True
                break
            if _is_b(ins):
                imm = ins & 0x3FFFFFF
                if imm & 0x2000000:
                    imm -= 0x4000000
                q_va = text_va + (q - text_off)
                target = q_va + imm * 4
                if stub_lo and stub_lo <= target < stub_hi:
                    struct.pack_into("<I", buf, p, INS_RET)
                    ret_n += 1
                else:
                    p_va = text_va + (p - text_off)
                    delta = target - p_va
                    if delta % 4 == 0 and -(1 << 27) <= delta < (1 << 27):
                        struct.pack_into("<I", buf, p, 0x14000000 | ((delta >> 2) & 0x03FFFFFF))
                        branch_n += 1
                done = True
                break
            if _is_ret(ins):
                struct.pack_into("<I", buf, p, INS_RET)
                ret_n += 1
                done = True
                break
            if _is_bl(ins):
                q -= 4
                continue
            q -= 4
        if not done:
            unresolved += 1
        p += 4
    return hits, branch_n, ret_n, unresolved


def patch_svc_exits_file(path: str) -> tuple[int, int, int, int]:
    """修补单个 Mach-O 文件（thin 或 fat），原地写回。返回汇总计数。"""
    with open(path, "rb") as f:
        data = bytearray(f.read())
    slices: list[int] = []
    if data[:4] == MH_MAGIC_64:
        slices = [0]
    elif data[:4] in (b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca"):
        nfat = struct.unpack_from(">I" if data[:4] == b"\xca\xfe\xba\xbe" else "<I", data, 4)[0]
        if 0 < nfat <= 64:
            off = 8
            for _ in range(nfat):
                if off + 20 > len(data):
                    break
                _ct, _cs, sf_off, sf_size, _al = struct.unpack_from(">IIIII", data, off)
                off += 20
                if sf_off + sf_size <= len(data) and sf_size:
                    slices.append(sf_off)
    else:
        return 0, 0, 0, 0
    totals = [0, 0, 0, 0]
    before = bytes(data)
    for so in slices:
        r = patch_svc_exits_slice(data, so)
        for i in range(4):
            totals[i] += r[i]
    if totals[0] and bytes(data) != before:
        with open(path, "wb") as f:
            f.write(data)
    return tuple(totals)  # type: ignore[return-value]


def patch_svc_exits_app_dir(app_dir: str) -> tuple[int, int, int, int, int]:
    """遍历 app 目录修补所有 Mach-O 的内联 svc SYS_exit。返回 (filesPatched, hits, branch, ret, unresolved)。"""
    files_patched = 0
    th = tb = tr = tu = 0
    for dirpath, _dirnames, filenames in os.walk(app_dir):
        for fn in sorted(filenames):
            full = os.path.join(dirpath, fn)
            if os.path.islink(full):
                continue
            try:
                with open(full, "rb") as f:
                    head = f.read(4)
            except OSError:
                continue
            if head != MH_MAGIC_64 and head not in (b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca"):
                continue
            h, b, r, u = patch_svc_exits_file(full)
            if h:
                files_patched += 1
                th += h
                tb += b
                tr += r
                tu += u
                rel = os.path.relpath(full, app_dir)
                print("    %s: hits=%d patched=%d (branch=%d ret=%d) unresolved=%d"
                      % (rel, h, b + r, b, r, u))
    return files_patched, th, tb, tr, tu


def find_app(root: str) -> tuple[str, str]:
    payload = os.path.join(root, "Payload")
    if not os.path.isdir(payload):
        raise ValueError("IPA 中没有 Payload 目录")
    apps = []
    for name in sorted(os.listdir(payload)):
        p = os.path.join(payload, name)
        if name.endswith(".app") and os.path.isdir(p):
            apps.append(p)
    if not apps:
        raise ValueError("IPA 中没有 Payload/*.app")
    if len(apps) > 1:
        print("  warning: 发现多个 .app，取第一个: %s" % ", ".join(os.path.basename(a) for a in apps), file=sys.stderr)
    return apps[0], payload


def pack_ipa(root: str, out: str) -> int:
    if os.path.exists(out):
        os.remove(out)
    count = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames.sort()
            filenames.sort()
            for fn in filenames:
                full = os.path.join(dirpath, fn)
                if os.path.islink(full):
                    continue
                rel = os.path.relpath(full, root).replace(os.sep, "/")
                st = os.stat(full)
                zi = zipfile.ZipInfo.from_file(full, rel)
                # 保留可执行位
                mode = 0o100755 if (st.st_mode & stat.S_IXUSR) else 0o100644
                zi.external_attr = (stat.S_IFREG | mode) << 16
                zi.compress_type = zipfile.ZIP_DEFLATED
                with open(full, "rb") as f:
                    z.writestr(zi, f.read())
                count += 1
    return count


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    inp, dylib = argv[1], argv[2]
    out = argv[3] if len(argv) > 3 else os.path.splitext(inp)[0] + "-injected.ipa"

    if not os.path.isfile(inp) or not zipfile.is_zipfile(inp):
        print("不是 IPA/ZIP: %s" % inp, file=sys.stderr)
        return 2
    if not os.path.isfile(dylib):
        print("dylib 不存在: %s" % dylib, file=sys.stderr)
        return 2
    if os.path.abspath(inp) == os.path.abspath(out):
        print("输出路径不能与输入相同", file=sys.stderr)
        return 2
    try:
        check_dylib(dylib)
    except Exception as exc:  # noqa: BLE001
        print("dylib 检查失败: %s" % exc, file=sys.stderr)
        return 2

    tmp = tempfile.mkdtemp(prefix="lpinject-")
    try:
        print("==> 1/7 解压 IPA: %s" % inp)
        with zipfile.ZipFile(inp) as z:
            z.extractall(tmp)
        app_dir, _payload = find_app(tmp)
        info_path = os.path.join(app_dir, "Info.plist")
        if not os.path.isfile(info_path):
            raise ValueError("App 缺少 Info.plist: %s" % app_dir)
        with open(info_path, "rb") as f:
            plist = plistlib.load(f)
        exe_name = plist.get("CFBundleExecutable") or ""
        bundle_id = plist.get("CFBundleIdentifier") or ""
        version = plist.get("CFBundleShortVersionString") or ""
        if not exe_name:
            raise ValueError("Info.plist 没有 CFBundleExecutable")
        exe_path = os.path.join(app_dir, exe_name)
        if not os.path.isfile(exe_path):
            raise ValueError("主程序不存在: %s" % exe_path)
        print("    App: %s %s (%s)" % (bundle_id, version, exe_name))

        print("==> 2/7 注入 LC_LOAD_DYLIB")
        print("    " + inject_macho.inject(exe_path, DYLIB_INSTALL_PATH))

        print("==> 3/7 放入 %s" % DYLIB_REL)
        fw_dir = os.path.join(app_dir, "Frameworks")
        os.makedirs(fw_dir, exist_ok=True)
        dst_dylib = os.path.join(app_dir, DYLIB_REL)
        shutil.copyfile(dylib, dst_dylib)
        os.chmod(dst_dylib, 0o755)
        print("    %s (%d bytes)" % (dst_dylib, os.path.getsize(dst_dylib)))

        print("==> 4/7 离线修补内联 svc SYS_exit(1)（JGBSDK 等）")
        nf, th, tb, tr, tu = patch_svc_exits_app_dir(app_dir)
        print("    共 %d 个文件，hits=%d patched=%d (branch=%d ret=%d) unresolved=%d"
              % (nf, th, tb + tr, tb, tr, tu))
        if tu:
            raise ValueError("仍有 %d 处 svc-exit 无法确定跳转目标，拒绝打包" % tu)

        print("==> 5/7 清零 FairPlay 加密标记（TrollStore 180 检查）")
        rc = ipa_encryption.fix_app_dir(app_dir)
        if rc != 0:
            raise ValueError("清零加密标记失败")

        print("==> 6/7 删除 _CodeSignature（交给 TrollStore 重签）")
        cs_dir = os.path.join(app_dir, "_CodeSignature")
        if os.path.isdir(cs_dir):
            shutil.rmtree(cs_dir)
            print("    已删除 _CodeSignature")
        else:
            print("    无 _CodeSignature，跳过")

        print("==> 7/7 重新打包: %s" % out)
        n = pack_ipa(tmp, out)
        print("    写入 %d 个文件，%.1f MB" % (n, os.path.getsize(out) / 1048576.0))
        print("完成: %s" % os.path.abspath(out))
        print("NOTE: 该 IPA 未做 codesign（TrollStore 安装时会自行重签）；若给非 TrollStore 重签工具用，")
        print("      请在上面的电脑先用 ldid / codesign ad-hoc 重签。")
        return 0
    except Exception as exc:  # noqa: BLE001
        print("失败: %s" % exc, file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
