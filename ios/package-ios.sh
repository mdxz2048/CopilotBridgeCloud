#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
kind="${1:-device}"
case "$kind" in
  device) sdk=iphoneos; platform=iPhoneOS; triple=arm64-apple-ios17.0 ;;
  sim) sdk=iphonesimulator; platform=iPhoneSimulator; triple="$(uname -m)-apple-ios17.0-simulator" ;;
  *) echo 'Usage: package-ios.sh [device|sim]' >&2; exit 2 ;;
esac
version=$(awk '/MARKETING_VERSION:/ {print $2}' project.yml)
build=$(awk '/CURRENT_PROJECT_VERSION:/ {print $2}' project.yml)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$build" =~ ^[0-9]+$ ]]
directory="build/$kind"
app="$directory/Payload/Bridge.app"
mkdir -p "$app"
xcrun --sdk "$sdk" swiftc -sdk "$(xcrun --sdk "$sdk" --show-sdk-path)" -target "$triple" \
  -parse-as-library -O -module-name Bridge Bridge/*.swift -o "$app/Bridge"
cp Bridge/bridge-mark.png "$app/"
icon='Bridge/Assets.xcassets/AppIcon.appiconset/Icon.png'
sips -z 120 120 "$icon" --out "$app/AppIcon60x60@2x.png" >/dev/null
sips -z 180 180 "$icon" --out "$app/AppIcon60x60@3x.png" >/dev/null
sips -z 152 152 "$icon" --out "$app/AppIcon76x76@2x.png" >/dev/null
python3 - "$app" "$platform" "$version" "$build" <<'PY'
import pathlib, plistlib, sys
app, platform, version, build = sys.argv[1:]
def icons(name):
    return dict(CFBundlePrimaryIcon=dict(CFBundleIconFiles=[name], UIPrerenderedIcon=True))
info = dict(CFBundleDevelopmentRegion='zh_CN', CFBundleDisplayName='Bridge',
            CFBundleExecutable='Bridge', CFBundleIdentifier='com.copilotbridge.remote',
            CFBundleInfoDictionaryVersion='6.0', CFBundleName='Bridge', CFBundlePackageType='APPL',
            CFBundleShortVersionString=version, CFBundleVersion=build,
            CFBundleSupportedPlatforms=[platform], MinimumOSVersion='17.0', UIDeviceFamily=[1, 2],
            NSCameraUsageDescription='扫描电脑上 Copilot Bridge 的配对二维码或拍照添加附件。',
            UILaunchScreen={}, CFBundleIcons=icons('AppIcon60x60'))
info['CFBundleIcons~ipad'] = icons('AppIcon76x76')
with (pathlib.Path(app) / 'Info.plist').open('wb') as stream:
    plistlib.dump(info, stream)
PY
if [ "$kind" = device ]; then
  codesign --force --sign - "$app"
  (cd "$directory" && rm -f "Bridge-$version.ipa" && zip -q -r "Bridge-$version.ipa" Payload)
  printf '%s\n' "$directory/Bridge-$version.ipa"
else
  codesign --force --sign - "$app"
  printf '%s\n' "$app"
fi
