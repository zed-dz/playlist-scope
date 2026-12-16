#!/usr/bin/env bash
# Builds the phone app out of the Drive folder. Usage: ./android/build.sh
# Output: android/PlaylistScope.apk (install: adb install -r android/PlaylistScope.apk)
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
B="${PS_ANDROID_BUILD:-/c/Users/amine/Downloads/New PC/claude-temp/build/playlist-scope-android}"
mkdir -p "$B"
rm -rf "$B/app/src"
tar -C "$SRC" --exclude=./build --exclude=./app/build --exclude=./.gradle --exclude=./PlaylistScope.apk -cf - . | tar -C "$B" -xf -
echo "sdk.dir=C:/Users/amine/Downloads/New PC/claude-temp/android-sdk" > "$B/local.properties"
export GRADLE_USER_HOME="C:/Users/amine/Downloads/New PC/claude-temp/gradle-home"
export JAVA_HOME="C:/Program Files/Microsoft/jdk-17.0.21.21-hotspot"
export TMP="C:/Users/amine/Downloads/New PC/claude-temp/tmp" TEMP="C:/Users/amine/Downloads/New PC/claude-temp/tmp"
cd "$B"
./gradlew --no-daemon -q --offline ${@:-assembleDebug}
cp app/build/outputs/apk/debug/app-debug.apk "$SRC/PlaylistScope.apk"
echo "built $SRC/PlaylistScope.apk"
