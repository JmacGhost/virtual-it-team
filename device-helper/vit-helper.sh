#!/bin/bash
# Virtual IT Team device helper for macOS. Runs as the signed-in person (LaunchAgent, about every minute).
# Calls out to the office only; no ports are opened. It can run only the fixed fixes below, by id,
# and asks the person before each one. Installed by install-mac.sh (pushed by Jamf or another MDM).
set -u
VERSION="1.0.0"
CONF="/Library/Application Support/VITHelper/config"
[ -r "$CONF" ] || exit 0
VIT_URL="$(sed -n 's/^url=//p' "$CONF")"
TOKEN="$(sed -n 's/^token=//p' "$CONF")"
DOMAIN="$(sed -n 's/^domain=//p' "$CONF")"
STATE="$HOME/Library/Application Support/VITHelper"
BACKUP="$HOME/VITHelper-backups/$(date +%Y-%m-%d-%H%M%S)"
mkdir -p "$STATE" && chmod 700 "$STATE"
api() { curl -fsS --max-time 30 "$@"; }
jget() { plutil -extract "$1" raw -o - - 2>/dev/null; }

USER_ID="$(id -un)"; [ -n "$DOMAIN" ] && USER_ID="$USER_ID@$DOMAIN"
# first run for this person: enrol with the MDM token, keep the device's own key
if [ ! -s "$STATE/device" ]; then
  R="$(api -X POST "$VIT_URL/device/enrol" --data-urlencode "token=$TOKEN" --data-urlencode "name=$(scutil --get ComputerName 2>/dev/null || hostname)" \
    --data-urlencode "user=$USER_ID" --data-urlencode "platform=mac" --data-urlencode "version=$VERSION")" || exit 0
  ( umask 077; printf 'id=%s\nkey=%s\n' "$(echo "$R" | jget id)" "$(echo "$R" | jget key)" > "$STATE/device" )
fi
ID="$(sed -n 's/^id=//p' "$STATE/device")"; KEY="$(sed -n 's/^key=//p' "$STATE/device")"

R="$(api -X POST "$VIT_URL/device/poll" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "version=$VERSION" --data-urlencode "user=$USER_ID")" || exit 0
JOB="$(echo "$R" | jget job.id)"; [ -n "$JOB" ] || exit 0
FIX="$(echo "$R" | jget job.fix)"; NAME="$(echo "$R" | jget job.name)"; WHAT="$(echo "$R" | jget job.what)"
TICKET="$(echo "$R" | jget job.ticket)"; REASON="$(echo "$R" | jget job.reason)"
report() { api -X POST "$VIT_URL/device/result" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "job=$JOB" --data-urlencode "status=$1" --data-urlencode "output=$2" >/dev/null; }

# the person decides: no answer in 10 minutes counts as no
MSG="IT support ($TICKET) would like to run this on your Mac:

$NAME
$WHAT
${REASON:+
Why: $REASON}"
ANSWER="$(osascript - "$MSG" 2>"$STATE/popup.err" <<'AS'
on run argv
  set r to display dialog (item 1 of argv) with title "IT support" buttons {"Not now", "Yes, go ahead"} default button "Yes, go ahead" giving up after 600
  if gave up of r then return "no"
  if button returned of r is "Yes, go ahead" then return "yes"
  return "no"
end run
AS
)"
# a pop-up that couldn't be shown (nobody signed in, screen locked, blocked) is not the person saying no
case "$ANSWER" in
  yes) ;;
  no) report declined ""; exit 0 ;;
  *) report failed "The pop-up could not be shown, so nothing was run: $(head -c 500 "$STATE/popup.err")"; exit 0 ;;
esac

quit_app() { osascript -e "tell application \"$1\" to quit" 2>/dev/null; sleep 3; pkill -x "$1" 2>/dev/null; true; }
backup() { [ -e "$1" ] || { echo "Nothing at $1"; return 0; }; mkdir -p "$BACKUP" && mv "$1" "$BACKUP/" && echo "Moved $1 to $BACKUP"; }
appver() { defaults read "/Applications/$1.app/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo "not installed"; }

# the only things the helper can do
run_fix() {
  case "$1" in
    collect-diagnostics)
      sw_vers; echo "Free disk: $(df -h / | awk 'NR==2{print $4}')"
      for a in "Microsoft Excel" "Microsoft Word" "OneDrive" "Microsoft Teams"; do echo "$a: $(appver "$a")"; done ;;
    excel-clear-cache)
      quit_app "Microsoft Excel"; backup "$HOME/Library/Containers/com.microsoft.Excel/Data/Library/Caches" ;;
    excel-disable-addins)
      quit_app "Microsoft Excel"; backup "$HOME/Library/Group Containers/UBF8T346G9.Office/User Content.localized/Startup.localized/Excel" ;;
    excel-open-repair)
      open -a "Microsoft Excel" && osascript -e 'display dialog "Excel is open. To repair your file: File > Open, pick the file, then choose Repair if Excel offers it. If it does not, open it and use File > Save As to save a new copy." with title "IT support" buttons {"OK"} giving up after 600' >/dev/null; echo "Excel opened and repair steps shown" ;;
    onedrive-reset)
      quit_app "OneDrive"; R="/Applications/OneDrive.app/Contents/Resources/ResetOneDriveApp.command"
      [ -x "$R" ] && "$R" >/dev/null 2>&1; open -a OneDrive; echo "OneDrive reset and started again" ;;
    teams-reset)
      quit_app "Microsoft Teams"; backup "$HOME/Library/Containers/com.microsoft.teams2/Data/Library/Application Support/Microsoft/MSTeams"
      open -a "Microsoft Teams"; echo "Teams started again" ;;
    *) echo "This helper doesn't know the fix $1"; return 2 ;;
  esac
}
OUT="$(run_fix "$FIX" 2>&1)"; RC=$?
if [ $RC -eq 0 ]; then report done "$OUT"; else report failed "$OUT"; fi
