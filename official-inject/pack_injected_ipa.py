#!/usr/bin/env python3
"""不依赖 macOS：把 LeapInject.dylib 注入官方 IPA，产出 TrollStore 可直接安装的注入版 IPA。

做的事情（纯 Python 标准库，Windows / macOS / Linux 均可）：
  1. 解压官方 IPA，定位 Payload/*.app 与主程序（Info.plist 的 CFBundleExecutable）；
  2. 用 inject_macho.py 给主程序写入 LC_LOAD_DYLIB @executable_path/Frameworks/LeapInject.dylib；
  3. 把 dylib 放到 <App>.app/Frameworks/LeapInject.dylib；
  4. 用 ipa_encryption.py 清零所有 Mach-O 的 FairPlay 加密标记（避免 TrollStore 安装报 180），
     并打印残页警告（残页 > 0 说明砸壳包不完整，装上后运行到残页仍会闪退）；
  5. 删除 <App>.app/_CodeSignature（旧资源签名对重签已无意义）；
  6. 重新打包为 IPA（签名交给 TrollStore 安装时按平台签名完成）。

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
        print("==> 1/6 解压 IPA: %s" % inp)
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

        print("==> 2/6 注入 LC_LOAD_DYLIB")
        print("    " + inject_macho.inject(exe_path, DYLIB_INSTALL_PATH))

        print("==> 3/6 放入 %s" % DYLIB_REL)
        fw_dir = os.path.join(app_dir, "Frameworks")
        os.makedirs(fw_dir, exist_ok=True)
        dst_dylib = os.path.join(app_dir, DYLIB_REL)
        shutil.copyfile(dylib, dst_dylib)
        os.chmod(dst_dylib, 0o755)
        print("    %s (%d bytes)" % (dst_dylib, os.path.getsize(dst_dylib)))

        print("==> 4/6 清零 FairPlay 加密标记（TrollStore 180 检查）")
        rc = ipa_encryption.fix_app_dir(app_dir)
        if rc != 0:
            raise ValueError("清零加密标记失败")

        print("==> 5/6 删除 _CodeSignature（交给 TrollStore 重签）")
        cs_dir = os.path.join(app_dir, "_CodeSignature")
        if os.path.isdir(cs_dir):
            shutil.rmtree(cs_dir)
            print("    已删除 _CodeSignature")
        else:
            print("    无 _CodeSignature，跳过")

        print("==> 6/6 重新打包: %s" % out)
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
