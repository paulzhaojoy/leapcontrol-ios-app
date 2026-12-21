#!/bin/bash
# Run on macOS after native:ios. Use the same Bouncy Castle version as native:android.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
jars=("${GRADLE_USER_HOME:-$HOME/.gradle}"/caches/modules-2/files-2.1/org.bouncycastle/bcprov-jdk18on/1.87/*/*.jar)
bc="${BCPROV_JAR:-${jars[0]}}"
test -f "$bc" || { echo "Set BCPROV_JAR to bcprov-jdk18on-1.87.jar" >&2; exit 1; }
javac -d "$work" -cp "$bc" tests/ios-sm/Peer.java
root="$PWD"
cd "$work"
xcrun clang -DDEBUG=0 -DENABLE_SHA2 -I"$root/ios/App/GmSSL/include" -c "$root/native/ios/VehicleSM/VehicleSM.c" "$root"/ios/App/GmSSL/src/*.c
xcrun swiftc -module-cache-path "$work/cache" -I "$root/native/ios/VehicleSM" "$root/native/ios/VehicleKeyProtocol.swift" \
    "$root/tests/ios-sm/main.swift" ./*.o -Xlinker -dead_strip -o check
./check "$work:$bc"
