#!/usr/bin/env bash
# 仅编译独立的自动签到 / 抽奖 dylib（供 TrollTools / TrollFools 注入官方零跑 App）。
# 仅支持 macOS（需要 Xcode Command Line Tools：xcrun / clang / codesign）。
#
# 用法:
#   bash official-inject/daily-draw/build_dylib.sh [输出 dylib 路径]
#   默认输出 official-inject/daily-draw/build/LeapAutoCheckIn.dylib
#
# 注入前提:
#   官方 App 必须先离线修补 JGBSDK 的 89 处内联 svc SYS_exit(1)
#   （即用 pack_injected_ipa.py 生成的注入版 IPA），否则启动即退。
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "此脚本需要在 macOS 上运行（需要 Xcode Command Line Tools 的 xcrun/clang/codesign）。" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${BUILD_DIR:-$SCRIPT_DIR/build}"
OUT_DYLIB="${1:-$BUILD_DIR/LeapAutoCheckIn.dylib}"

for tool in xcrun clang codesign; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "缺少命令: $tool（请安装 Xcode Command Line Tools: xcode-select --install）" >&2
    exit 1
  fi
done

mkdir -p "$BUILD_DIR" "$(dirname "$OUT_DYLIB")"
OUT_ABS="$(cd "$(dirname "$OUT_DYLIB")" && pwd)/$(basename "$OUT_DYLIB")"

echo "==> 编译 LeapAutoCheckIn.dylib (arm64, iOS 15+)"
SDK_PATH="$(xcrun --sdk iphoneos --show-sdk-path)"
xcrun --sdk iphoneos clang \
  -arch arm64 \
  -miphoneos-version-min=15.0 \
  -isysroot "$SDK_PATH" \
  -fobjc-arc \
  -O2 \
  -Wall \
  -dynamiclib \
  -install_name "@executable_path/Frameworks/LeapAutoCheckIn.dylib" \
  -framework Foundation \
  -framework UIKit \
  -framework WebKit \
  -o "$OUT_ABS" \
  "$SCRIPT_DIR/LeapAutoCheckIn.m"

echo "==> ad-hoc 签名并校验"
codesign --force --sign - "$OUT_ABS"
codesign --verify --verbose "$OUT_ABS" 2>&1 || true
file "$OUT_ABS" || true
ls -lh "$OUT_ABS"
echo "完成: $OUT_ABS"
echo "下一步：把该 dylib 传到 iPhone，用 TrollTools 选择已装好注入版 IPA 的官方零跑 App → 注入该 dylib。"
