#!/usr/bin/env bash
# 仅编译 LeapInject.dylib（供 TrollFools / 巨魔注入器直接注入官方零跑 App 使用）。
# 仅支持 macOS（需要 Xcode Command Line Tools：xcrun / clang / codesign）。
#
# 用法:
#   bash official-inject/build_dylib.sh [输出 dylib 路径]
#   默认输出 official-inject/build/LeapInject.dylib
#
# 环境变量:
#   BUILD_DIR  构建中间目录（默认 official-inject/build）
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "此脚本需要在 macOS 上运行（需要 Xcode Command Line Tools 的 xcrun/clang/codesign）。" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${BUILD_DIR:-$SCRIPT_DIR/build}"
OUT_DYLIB="${1:-$BUILD_DIR/LeapInject.dylib}"

for tool in xcrun clang codesign python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "缺少命令: $tool（请安装 Xcode Command Line Tools: xcode-select --install）" >&2
    exit 1
  fi
done

mkdir -p "$BUILD_DIR" "$(dirname "$OUT_DYLIB")"
OUT_ABS="$(cd "$(dirname "$OUT_DYLIB")" && pwd)/$(basename "$OUT_DYLIB")"

echo "==> 1/3 生成 home_html.h"
python3 "$SCRIPT_DIR/gen_home_html.py" "$SCRIPT_DIR/home.html" "$SCRIPT_DIR/home_html.h"

echo "==> 2/3 编译 LeapInject.dylib (arm64, iOS 15+)"
SDK_PATH="$(xcrun --sdk iphoneos --show-sdk-path)"
xcrun --sdk iphoneos clang \
  -arch arm64 \
  -miphoneos-version-min=15.0 \
  -isysroot "$SDK_PATH" \
  -fobjc-arc \
  -O2 \
  -Wall \
  -dynamiclib \
  -install_name "@executable_path/Frameworks/LeapInject.dylib" \
  -framework Foundation \
  -framework UIKit \
  -framework WebKit \
  -framework CoreGraphics \
  -o "$OUT_ABS" \
  "$SCRIPT_DIR/LeapInject.m"

echo "==> 3/3 ad-hoc 签名并校验"
codesign --force --sign - "$OUT_ABS"
codesign --verify --verbose "$OUT_ABS" 2>&1 || true
file "$OUT_ABS" || true
ls -lh "$OUT_ABS"
echo "完成: $OUT_ABS"
echo "下一步：把该 dylib 传到 iPhone，用 TrollFools 选择官方零跑 App → 注入该 dylib → 重新打开官方 App。"
