#!/bin/bash
# Package the ad-hoc-signed Apple Silicon beta built from the desktop workspace.
set -euo pipefail

app=$1
version=$2
archive=$3
contents="$app/Contents"
info="$contents/Info.plist"
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info")
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")" == "$version" ]]
[[ "$(lipo -archs "$contents/MacOS/$executable")" == arm64 ]]

cp LICENSE "$contents/Resources/LICENSE.txt"
codesign --force --sign - --timestamp=none --preserve-metadata=identifier,entitlements,flags "$app"
codesign --verify --deep --strict "$app"
mkdir -p "$(dirname "$archive")"
ditto --norsrc -c -k --keepParent "$app" "$archive"
(cd "$(dirname "$archive")" && shasum -a 256 "$(basename "$archive")" > "$(basename "$archive").sha256")
