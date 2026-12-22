#!/usr/bin/env bash
# Builds the phone app out of the Drive folder. Usage: ./android/build.sh [gradle tasks]
# Output: android/PlaylistScope.apk (install: adb install -r android/PlaylistScope.apk)
#   PS_ONLINE=1 ./android/build.sh   first build after a dependency change (Gradle may use the network)
# The web app build is bundled from PS_SHELL_DIR (default claude-temp/build/playlist-scope/dist);
# if it is missing, the APK builds without the offline app shell (warning in the log).
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
B="${PS_ANDROID_BUILD:-/c/Users/amine/Downloads/New PC/claude-temp/build/playlist-scope-android}"
SHELL_DIR="${PS_SHELL_DIR:-C:/Users/amine/Downloads/New PC/claude-temp/build/playlist-scope/dist}"
SHERPA_VER=2.0.4
AAR="$SRC/app/libs/sherpa-onnx-$SHERPA_VER.aar"
if [ ! -s "$AAR" ]; then
  echo "fetching sherpa-onnx $SHERPA_VER AAR (not in git, ~58 MB)"
  mkdir -p "$SRC/app/libs"
  curl -fL --retry 3 -o "$AAR.tmp" "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$SHERPA_VER/sherpa-onnx-$SHERPA_VER.aar"
  mv "$AAR.tmp" "$AAR"
fi
[ -f "$SHELL_DIR/index.html" ] || echo "WARNING: no web build at $SHELL_DIR - building WITHOUT the offline app shell"
mkdir -p "$B"
rm -rf "$B/app/src" "$B/app/libs"
tar -C "$SRC" --exclude=./build --exclude=./app/build --exclude=./.gradle --exclude=./PlaylistScope.apk -cf - . | tar -C "$B" -xf -
mkdir -p "$B/app/src/main/assets" && cp -r "$SRC/../engine/ytdlp" "$B/app/src/main/assets/"   # the video readers, same file as the PC
find "$B/app/src/main/assets/ytdlp" -name __pycache__ -prune -exec rm -rf {} +
echo "sdk.dir=C:/Users/amine/Downloads/New PC/claude-temp/android-sdk" > "$B/local.properties"
export GRADLE_USER_HOME="C:/Users/amine/Downloads/New PC/claude-temp/gradle-home"
export JAVA_HOME="C:/Program Files/Microsoft/jdk-17.0.21.21-hotspot"
export TMP="C:/Users/amine/Downloads/New PC/claude-temp/tmp" TEMP="C:/Users/amine/Downloads/New PC/claude-temp/tmp"
OFFLINE="--offline"; [ "${PS_ONLINE:-0}" = "1" ] && OFFLINE=""
cd "$B"
./gradlew --no-daemon -q --console=plain $OFFLINE "-PpsShellDir=$SHELL_DIR" ${@:-assembleDebug}
cp app/build/outputs/apk/debug/app-debug.apk "$SRC/PlaylistScope.apk"
echo "built $SRC/PlaylistScope.apk ($(du -m "$SRC/PlaylistScope.apk" | cut -f1) MB)"
