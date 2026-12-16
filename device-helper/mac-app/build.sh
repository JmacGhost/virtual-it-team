#!/bin/bash
# Builds, signs and notarises "IT Support Helper.app" on your Mac (needs Xcode command line tools).
#   sh device-helper/mac-app/build.sh <TEAM ID>
# Before the first run: a "Developer ID Application" certificate in your keychain, and
#   xcrun notarytool store-credentials vit-notary --apple-id <email> --team-id <TEAM ID>
# Output: device-helper/dist/IT-Support-Helper.zip, which the office serves to the Mac installer.
# The app carries vit-drive (device-helper/drive/mac/vit-drive.swift), the remote control add-on, so macOS
# asks for Accessibility and Input Monitoring for "IT Support Helper".
#   sh device-helper/mac-app/build.sh test   builds a copy for a test Mac only, signed with a self-signed
#   "VIT Test Signing" certificate made on first use in its own keychain (~/Library/Keychains/vit-test-signing,
#   not your login keychain). Every test build keeps that identity, so macOS keeps its permissions (Accessibility,
#   Input Monitoring, Screen Recording) across rebuilds. Not notarised: for test Macs only.
#   (adhoc: the same, signed ad hoc; macOS forgets its permissions at every rebuild.)
set -eu
TEAM="${1:?Team ID missing: sh device-helper/mac-app/build.sh <TEAM ID>   (or: adhoc, for a test Mac)}"
PROFILE="${VIT_NOTARY_PROFILE:-vit-notary}"
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="$HERE/../dist"; WORK="$(mktemp -d)"
APP="$WORK/IT Support Helper.app"
if [ "$TEAM" = adhoc ]; then IDENTITY="-"
elif [ "$TEAM" = test ]; then
  KC="$HOME/Library/Keychains/vit-test-signing.keychain-db"; PW="$HOME/Library/Keychains/vit-test-signing.pass"
  if [ ! -f "$KC" ]; then
    umask 077; openssl rand -hex 24 > "$PW"; T="$(mktemp -d)"
    security create-keychain -p "$(cat "$PW")" "$KC"
    security set-keychain-settings "$KC"   # no auto-lock
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=VIT Test Signing" -keyout "$T/key.pem" -out "$T/cert.pem" \
      -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" 2>/dev/null
    openssl pkcs12 -export -inkey "$T/key.pem" -in "$T/cert.pem" -name "VIT Test Signing" -passout pass:vit -out "$T/id.p12" 2>/dev/null
    security import "$T/id.p12" -k "$KC" -P vit -T /usr/bin/codesign >/dev/null
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$(cat "$PW")" "$KC" >/dev/null
    rm -rf "$T"
  fi
  security unlock-keychain -p "$(cat "$PW")" "$KC"
  IDENTITY="$(security find-certificate -c "VIT Test Signing" -Z "$KC" | sed -n 's/^SHA-1 hash: //p' | head -1)"
  KEYCHAIN="--keychain $KC"
else
IDENTITY="$(security find-identity -v -p codesigning | sed -n "s/.*\"\(Developer ID Application: .*($TEAM)\)\"/\1/p" | head -1)"
[ -n "$IDENTITY" ] || { echo "No 'Developer ID Application' certificate for team $TEAM in your keychain. Make one in Xcode > Settings > Accounts > Manage Certificates."; exit 1; }
fi

mkdir -p "$APP/Contents/MacOS" "$OUT"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
clang -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=13.0 -o "$APP/Contents/MacOS/it-support-helper" "$HERE/launcher.c"
# the remote control add-on, for both kinds of Mac, signed before the app around it
for A in arm64 x86_64; do swiftc -O -target "$A-apple-macos13.0" -o "$WORK/vit-drive-$A" "$HERE/../drive/mac/vit-drive.swift"; done
lipo -create -output "$APP/Contents/MacOS/vit-drive" "$WORK/vit-drive-arm64" "$WORK/vit-drive-x86_64"
sign() {
  case "$TEAM" in
    adhoc) codesign --force --sign - "$1" ;;
    test) codesign --force $KEYCHAIN --sign "$IDENTITY" "$1" ;;
    *) codesign --force --options runtime --timestamp --sign "$IDENTITY" "$1" ;;
  esac
}
sign "$APP/Contents/MacOS/vit-drive"
sign "$APP"
codesign --verify --strict --verbose=2 "$APP"
if [ "$TEAM" = adhoc ] || [ "$TEAM" = test ]; then
  rm -f "$OUT/IT-Support-Helper.zip"; ditto -c -k --keepParent "$APP" "$OUT/IT-Support-Helper.zip"
  echo "Built for a test Mac only ($TEAM signing, not notarised): $OUT/IT-Support-Helper.zip"; exit 0
fi

ditto -c -k --keepParent "$APP" "$WORK/submit.zip"
xcrun notarytool submit "$WORK/submit.zip" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$APP"
spctl --assess --type execute --verbose "$APP"
rm -f "$OUT/IT-Support-Helper.zip"
ditto -c -k --keepParent "$APP" "$OUT/IT-Support-Helper.zip"
echo "Built, signed and notarised: $OUT/IT-Support-Helper.zip"
echo "Copy it to the same folder on the office server; the Mac installer picks it up from there."
