#!/bin/bash
# Builds, signs and notarises "IT Support Helper.app" on your Mac (needs Xcode command line tools).
#   sh device-helper/mac-app/build.sh <TEAM ID>
# Before the first run: a "Developer ID Application" certificate in your keychain, and
#   xcrun notarytool store-credentials vit-notary --apple-id <email> --team-id <TEAM ID>
# Output: device-helper/dist/IT-Support-Helper.zip, which the office serves to the Mac installer.
set -eu
TEAM="${1:?Team ID missing: sh device-helper/mac-app/build.sh <TEAM ID>}"
PROFILE="${VIT_NOTARY_PROFILE:-vit-notary}"
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="$HERE/../dist"; WORK="$(mktemp -d)"
APP="$WORK/IT Support Helper.app"
IDENTITY="$(security find-identity -v -p codesigning | sed -n "s/.*\"\(Developer ID Application: .*($TEAM)\)\"/\1/p" | head -1)"
[ -n "$IDENTITY" ] || { echo "No 'Developer ID Application' certificate for team $TEAM in your keychain. Make one in Xcode > Settings > Accounts > Manage Certificates."; exit 1; }

mkdir -p "$APP/Contents/MacOS" "$OUT"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 -o "$APP/Contents/MacOS/it-support-helper" "$HERE/launcher.c"
codesign --force --options runtime --timestamp --sign "$IDENTITY" "$APP"
codesign --verify --strict --verbose=2 "$APP"

ditto -c -k --keepParent "$APP" "$WORK/submit.zip"
xcrun notarytool submit "$WORK/submit.zip" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$APP"
spctl --assess --type execute --verbose "$APP"
rm -f "$OUT/IT-Support-Helper.zip"
ditto -c -k --keepParent "$APP" "$OUT/IT-Support-Helper.zip"
echo "Built, signed and notarised: $OUT/IT-Support-Helper.zip"
echo "Copy it to the same folder on the office server; the Mac installer picks it up from there."
