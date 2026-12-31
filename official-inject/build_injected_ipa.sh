#!/usr/bin/env bash
# 编译 LeapInject.dylib、注入官方零跑 App 的 IPA，并重新签名 / 重打包。
# 仅支持 macOS（需要 Xcode Command Line Tools：xcrun / clang / codesign / zip）。
#
# 用法:
#   bash official-inject/build_injected_ipa.sh <官方原始IPA> [输出IPA]
#
# 环境变量:
#   BUILD_DIR  构建中间目录（默认 official-inject/build）
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "此脚本需要在 macOS 上运行（需要 Xcode Command Line Tools 的 xcrun/clang/codesign）。" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INPUT_IPA="${1:-}"
BUILD_DIR="${BUILD_DIR:-$SCRIPT_DIR/build}"
OUT_IPA="${2:-$BUILD_DIR/leapmotorCarOwner-injected.ipa}"

if [ -z "$INPUT_IPA" ] || [ ! -f "$INPUT_IPA" ]; then
  echo "用法: $0 <官方原始 IPA 文件> [输出 IPA 路径]" >&2
  exit 1
fi

for tool in xcrun clang codesign zip unzip python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "缺少命令: $tool（请安装 Xcode Command Line Tools: xcode-select --install）" >&2
    exit 1
  fi
done

WORK="$BUILD_DIR/work"
rm -rf "$WORK"
mkdir -p "$WORK"
mkdir -p "$(dirname "$OUT_IPA")"
OUT_ABS="$(cd "$(dirname "$OUT_IPA")" && pwd)/$(basename "$OUT_IPA")"

echo "==> 1/6 生成 home_html.h"
python3 "$SCRIPT_DIR/gen_home_html.py" "$SCRIPT_DIR/home.html" "$SCRIPT_DIR/home_html.h"

echo "==> 2/6 编译 LeapInject.dylib (arm64, iOS 15+)"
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
  -o "$BUILD_DIR/LeapInject.dylib" \
  "$SCRIPT_DIR/LeapInject.m"
ls -lh "$BUILD_DIR/LeapInject.dylib"

echo "==> 3/6 解包官方 IPA"
unzip -q "$INPUT_IPA" -d "$WORK"
APP_DIR=""
for d in "$WORK"/Payload/*.app; do
  if [ -d "$d" ]; then APP_DIR="$d"; break; fi
done
if [ -z "$APP_DIR" ]; then
  echo "IPA 中没有找到 Payload/*.app" >&2
  exit 1
fi
EXE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP_DIR/Info.plist")"
BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP_DIR/Info.plist")"
APP_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_DIR/Info.plist")"
echo "    App: $BUNDLE_ID $APP_VER ($EXE_NAME)"

echo "==> 4/6 放入 dylib 并注入 LC_LOAD_DYLIB"
DYLIB_REL="Frameworks/LeapInject.dylib"
DYLIB_INSTALL_PATH="@executable_path/$DYLIB_REL"
mkdir -p "$APP_DIR/Frameworks"
cp -f "$BUILD_DIR/LeapInject.dylib" "$APP_DIR/$DYLIB_REL"
python3 "$SCRIPT_DIR/inject_macho.py" "$APP_DIR/$EXE_NAME" "$DYLIB_INSTALL_PATH"

echo "==> 4.5/6 清零加密标记（TrollStore 安装报错 180 的直接原因）"
python3 "$SCRIPT_DIR/ipa_encryption.py" fix "$APP_DIR"

echo "==> 5/6 重新签名（ad-hoc）"
codesign --force --sign - "$APP_DIR/$DYLIB_REL"
ENT_PLIST="$BUILD_DIR/entitlements.plist"
rm -f "$ENT_PLIST"
HAVE_ENT=0
if codesign -d --entitlements :- "$APP_DIR/$EXE_NAME" >"$ENT_PLIST" 2>/dev/null; then
  if grep -q "<plist" "$ENT_PLIST" 2>/dev/null; then
    HAVE_ENT=1
  fi
fi
if [ "$HAVE_ENT" = "1" ]; then
  echo "    沿用原 entitlements"
  codesign --force --sign - --entitlements "$ENT_PLIST" "$APP_DIR/$EXE_NAME"
else
  codesign --force --sign - "$APP_DIR/$EXE_NAME"
fi
if codesign --verify --strict "$APP_DIR/$EXE_NAME" 2>/dev/null; then
  echo "    主程序签名校验通过"
else
  echo "    warning: 主程序签名校验未通过（用重签工具安装时会重新签名，通常可继续）"
fi

echo "==> 6/6 重打包"
rm -f "$OUT_ABS"
( cd "$WORK" && zip -qry "$OUT_ABS" Payload )
ls -lh "$OUT_ABS"
if command -v otool >/dev/null 2>&1; then
  echo "注入检查:"
  otool -L "$APP_DIR/$EXE_NAME" | grep -i "LeapInject" || echo "  warning: otool 未列出 LeapInject（请检查注入日志）"
fi
echo "完成: $OUT_ABS"
