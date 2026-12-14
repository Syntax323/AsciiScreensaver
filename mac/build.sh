#!/bin/bash
# Builds the Mac app. Run on a Mac (the release workflow does this on GitHub's Mac machines):
#   mac/build.sh arm64     Apple Silicon (M1 and later)
#   mac/build.sh x64       Intel
# Output: dist/ASCII Saver-darwin-<arch>/ASCII Saver.app and ASCII-Saver-mac-<arch>-v<version>.zip
set -euo pipefail
cd "$(dirname "$0")/.."

ARCH="${1:-$(uname -m | sed 's/x86_64/x64/')}"
case "$ARCH" in arm64|x64) ;; *) echo "arch must be arm64 or x64" >&2; exit 1 ;; esac
VERSION="$(node -p "require('./package.json').version")"

# ffmpeg (video conversion) is a separate program per chip: fetch the one for this build
# (its installer skips the download when one is already there, so remove the current one first)
rm -f node_modules/ffmpeg-static/ffmpeg
npm_config_arch="$ARCH" npm_config_platform=darwin npm rebuild ffmpeg-static
want=$([ "$ARCH" = arm64 ] && echo arm64 || echo x86_64)
file node_modules/ffmpeg-static/ffmpeg | grep -q "$want" || { echo "ffmpeg is not $want:"; file node_modules/ffmpeg-static/ffmpeg; exit 1; }

npx @electron/packager . "ASCII Saver" --platform=darwin --arch="$ARCH" \
  --icon=assets/icon.icns --app-bundle-id=com.syntax323.asciisaver --app-version="$VERSION" \
  --extend-info=mac/Info.plist --out=dist --overwrite \
  --ignore='^/dist' --ignore='^/test' --ignore='^/releases' --ignore='^/README.md' --ignore='^/\.github' \
  --ignore='^/installer' --ignore='^/mac' \
  --asar.unpack='**/node_modules/ffmpeg-static/**'

APP="dist/ASCII Saver-darwin-$ARCH/ASCII Saver.app"
# A basic ("ad-hoc") signature: Apple Silicon Macs won't open an app without one. It's not an
# Apple Developer ID, so the first open still needs the steps in mac/README.md.
FFMPEG="$APP/Contents/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg"
codesign --force --sign - "$FFMPEG"                         # the video converter is its own program: sign it too
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

ZIP="ASCII-Saver-mac-$ARCH-v$VERSION.zip"
rm -f "$ZIP"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"     # ditto keeps the app's links and signature intact
echo "built $ZIP"
