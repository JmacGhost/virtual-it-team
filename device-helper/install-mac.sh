#!/bin/bash
# Installs the Virtual IT Team remote support helper on a Mac. Push from Jamf (or any MDM) as root:
#   curl -fsSL __VIT_URL__/device/install.sh | bash -s -- <enrolment token> [email domain]
set -eu
TOKEN="${1:?enrolment token missing}"; DOMAIN="${2:-}"
DIR="/Library/Application Support/VITHelper"; PLIST="/Library/LaunchAgents/com.virtualitteam.helper.plist"
mkdir -p "$DIR"
cat > "$DIR/vit-helper.sh" <<'VITHELPEREOF'
__HELPER__
VITHELPEREOF
printf 'url=%s\ntoken=%s\ndomain=%s\n' "__VIT_URL__" "$TOKEN" "$DOMAIN" > "$DIR/config"
# the signed "IT Support Helper" app, when the office has one (device-helper/mac-app/build.sh), so macOS shows its name, not "bash"
RUN="<string>/bin/bash</string><string>$DIR/vit-helper.sh</string>"; ASSOC=""
TMP="$(mktemp -d)"
if curl -fsSL "__VIT_URL__/device/IT-Support-Helper.zip" -o "$TMP/app.zip" 2>/dev/null && ditto -x -k "$TMP/app.zip" "$TMP" \
   && codesign --verify --strict "$TMP/IT Support Helper.app" 2>/dev/null; then
  rm -rf "$DIR/IT Support Helper.app"; ditto "$TMP/IT Support Helper.app" "$DIR/IT Support Helper.app"
  RUN="<string>$DIR/IT Support Helper.app/Contents/MacOS/it-support-helper</string>"
  ASSOC="<key>AssociatedBundleIdentifiers</key><array><string>com.virtualitteam.helper</string></array>"
fi
rm -rf "$TMP"
chown -R root:wheel "$DIR"; chmod 755 "$DIR" "$DIR/vit-helper.sh"; chmod 644 "$DIR/config"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.virtualitteam.helper</string>
  <key>ProgramArguments</key><array>$RUN</array>
  $ASSOC
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
PL
chown root:wheel "$PLIST"; chmod 644 "$PLIST"
# start it now for whoever is signed in; everyone else gets it at their next login
U="$(stat -f %u /dev/console 2>/dev/null || echo 0)"
[ "$U" -gt 0 ] && { launchctl bootout "gui/$U" "$PLIST" 2>/dev/null || true; launchctl bootstrap "gui/$U" "$PLIST" || true; }
echo "Virtual IT Team remote support helper installed"
