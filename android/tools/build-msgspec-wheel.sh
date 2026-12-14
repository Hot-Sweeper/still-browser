#!/usr/bin/env bash
# Builds the one SearXNG dependency that has no Android wheel anywhere:
# msgspec, compiled with the NDK against Chaquopy's Python 3.13 for arm64.
# The wheel lands in android/wheels/, where the app build picks it up.
#
#   ANDROID_HOME=... android/tools/build-msgspec-wheel.sh
set -euo pipefail

MSGSPEC=0.22.0
PY=3.13
TARGET=3.13.16-0
API=24
here="$(cd "$(dirname "$0")/.." && pwd)"
out="$here/wheels"
ndk="${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:?set ANDROID_HOME}"/ndk/* | sort -V | tail -1)}"
cc="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android$API-clang"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$work"
curl -sSLo target.zip "https://repo1.maven.org/maven2/com/chaquo/python/target/$TARGET/target-$TARGET-arm64-v8a.zip"
unzip -q target.zip -d target
curl -sSLo msgspec.tar.gz "https://files.pythonhosted.org/packages/source/m/msgspec/msgspec-$MSGSPEC.tar.gz"
tar -xzf msgspec.tar.gz
src="msgspec-$MSGSPEC/src/msgspec"

mkdir -p wheel/msgspec "wheel/msgspec-$MSGSPEC.dist-info"
"$cc" -shared -fPIC -O2 -DNDEBUG -Wno-unused-function \
  -I"target/include/python$PY" -I"$src" "$src/_core.c" \
  -L"target/jniLibs/arm64-v8a" -lpython$PY -lm \
  -Wl,-z,max-page-size=16384 -o wheel/msgspec/_core.so
find "$src" -maxdepth 1 -type f \( -name '*.py' -o -name '*.pyi' -o -name py.typed \) -exec cp {} wheel/msgspec/ \;

info="wheel/msgspec-$MSGSPEC.dist-info"
cp "msgspec-$MSGSPEC/LICENSE" "$info/LICENSE"
printf 'Metadata-Version: 2.1\nName: msgspec\nVersion: %s\n' "$MSGSPEC" > "$info/METADATA"
printf 'Wheel-Version: 1.0\nGenerator: still-build\nRoot-Is-Purelib: false\nTag: cp313-cp313-android_%s_arm64_v8a\n' "$API" > "$info/WHEEL"
echo "msgspec" > "$info/top_level.txt"
(cd wheel && python3 - "$MSGSPEC-dist" <<'EOF'
import base64, hashlib, os
rows = []
for root, _, files in os.walk("."):
    for name in sorted(files):
        path = os.path.join(root, name)[2:]
        data = open(path, "rb").read()
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        rows.append(f"{path},sha256={digest},{len(data)}")
record = [d for d in os.listdir(".") if d.endswith(".dist-info")][0] + "/RECORD"
rows.append(f"{record},,")
open(record, "w").write("\n".join(rows) + "\n")
EOF
)
mkdir -p "$out"
name="msgspec-$MSGSPEC-cp313-cp313-android_${API}_arm64_v8a.whl"
rm -f "$out/$name"
(cd wheel && python3 -c "import shutil; shutil.make_archive('../w', 'zip', '.')")
cp w.zip "$out/$name"
echo "$out/$name"
