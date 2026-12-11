#!/usr/bin/env bash
# Run only in the disposable checkout of a requested intercom-qa stage.
set -euo pipefail
target="${1:?expected android or ios-simulator}"
number="${2:?expected reserved Develop build number}"
case "$target" in android|ios-simulator) ;; *) exit 2 ;; esac
[[ "$number" =~ ^[1-9][0-9]*$ ]]
cd "$(dirname "$0")/.."
out=build/intercom-qa
# Never package existing local app configs, Firebase files, or fixture material.
for file in config.json keys.json android/app/google-services.json ios/edge/GoogleService-Info.plist "$out"; do
  [[ ! -e "$file" ]] || { echo "Expected a fresh QA checkout: $file already exists" >&2; exit 1; }
done
test -s edgeKey.json
git apply deployPatches/intercom-qa/packaging.patch
cp deployPatches/intercom-qa/config.json config.json
npm ci
npm run prepare
mkdir -p "$out"
export SENTRY_DISABLE_AUTO_UPLOAD=true SENTRY_DISABLE_NATIVE_DEBUG_UPLOAD=true
if [[ "$target" == android ]]; then
  # Debug signing only; run-as is needed for the per-install QA fixture.
  node -r sucrase/register -e "require('./Masonfile.ts').setAndroidVersion('.', require('./package.json').version, process.argv[1]).catch(e => { console.error(e); process.exitCode=1 })" "$number"
  (cd android && ./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a)
  cp android/app/build/outputs/apk/debug/app-debug.apk "$out/Edge-Chat-QA.apk"
else
  /usr/bin/plutil -replace CFBundleVersion -string "$number" ios/edge/Info.plist
  /usr/bin/plutil -replace CFBundleShortVersionString -string "$(node -p "require('./package.json').version")" ios/edge/Info.plist
  npm run prepare.ios
  app=build/derivedData/Build/Products/Release-iphonesimulator/Edge.app
  xcodebuild build -workspace ios/edge.xcworkspace -scheme edge \
    -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath build/derivedData ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
    CURRENT_PROJECT_VERSION="$number" CODE_SIGNING_ALLOWED=NO
  /usr/bin/ditto -c -k --keepParent "$app" "$out/Edge-Chat-QA-Simulator.zip"
fi
node scripts/verify-intercom-qa.mjs "$target" "$out" "$number"
