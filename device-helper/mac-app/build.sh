#!/bin/bash
# Builds, signs and notarises "IT Support Helper.app" on your Mac (needs Xcode command line tools).
#   sh device-helper/mac-app/build.sh <TEAM ID>
# Before the first run: a "Developer ID Application" certificate in your keychain, and
#   xcrun notarytool store-credentials vit-notary --apple-id <email> --team-id <TEAM ID>
# Output: device-helper/dist/IT-Support-Helper.zip, which the office serves to the Mac installer.
# The app carries vit-drive (device-helper/drive/mac/vit-drive.swift), the remote control add-on, so macOS
# asks for Accessibility and Input Monitoring for "IT Support Helper".
#   sh device-helper/mac-app/build.sh adhoc   builds a locally signed copy for a test Mac only: no
#   certificate or notarisation, and macOS shows a warning if it was downloaded through a browser.
set -eu
TEAM="${1:?Team ID missing: sh device-helper/mac-app/build.sh <TEAM ID>   (or: adhoc, for a test Mac)}"
PROFILE="${VIT_NOTARY_PROFILE:-vit-notary}"
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="$HERE/../dist"; WORK="$(mktemp -d)"
APP="$WORK/IT Support Helper.app"
if [ "$TEAM" = adhoc ]; then IDENTITY="-"; else
IDENTITY="$(security find-identity -v -p codesigning | sed -n "s/.*\"\(Developer ID Application: .*($TEAM)\)\"/\1/p" | head -1)"
[ -n "$IDENTITY" ] || { echo "No 'Developer ID Application' certificate for team $TEAM in your keychain. Make one in Xcode > Settings > Accounts > Manage Certificates."; exit 1; }
fi

mkdir -p "$APP/Contents/MacOS" "$OUT"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 -o "$APP/Contents/MacOS/it-support-helper" "$HERE/launcher.c"
# the remote control add-on, for both kinds of Mac, signed before the app around it
for A in arm64 x86_64; do swiftc -O -target "$A-apple-macos13.0" -o "$WORK/vit-drive-$A" "$HERE/../drive/mac/vit-drive.swift"; done
lipo -create -output "$APP/Contents/MacOS/vit-drive" "$WORK/vit-drive-arm64" "$WORK/vit-drive-x86_64"
sign() { if [ "$TEAM" = adhoc ]; then codesign --force --sign - "$1"; else codesign --force --options runtime --timestamp --sign "$IDENTITY" "$1"; fi; }
sign "$APP/Contents/MacOS/vit-drive"
sign "$APP"
codesign --verify --strict --verbose=2 "$APP"
if [ "$TEAM" = adhoc ]; then
  rm -f "$OUT/IT-Support-Helper.zip"; ditto -c -k --keepParent "$APP" "$OUT/IT-Support-Helper.zip"
  echo "Built for a test Mac only (locally signed, not notarised): $OUT/IT-Support-Helper.zip"; exit 0
fi

ditto -c -k --keepParent "$APP" "$WORK/submit.zip"
xcrun notarytool submit "$WORK/submit.zip" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$APP"
spctl --assess --type execute --verbose "$APP"
rm -f "$OUT/IT-Support-Helper.zip"
ditto -c -k --keepParent "$APP" "$OUT/IT-Support-Helper.zip"
echo "Built, signed and notarised: $OUT/IT-Support-Helper.zip"
echo "Copy it to the same folder on the office server; the Mac installer picks it up from there."
