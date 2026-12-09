#!/bin/bash
# Remote support helper for macOS. Runs as the signed-in person (LaunchAgent, about every minute).
# Calls out to the office only; no ports are opened. When a help desk agent requests a remote session,
# the person is asked first. If they accept, the agent can run commands and see the screen, as this
# person (not admin), for up to 30 minutes; an "End session" window stays on screen to disconnect.
# Installed by install-mac.sh (pushed by Jamf or another MDM).
set -u
VERSION="2.0.2"
CONF="/Library/Application Support/VITHelper/config"
[ -r "$CONF" ] || exit 0
VIT_URL="$(sed -n 's/^url=//p' "$CONF")"
TOKEN="$(sed -n 's/^token=//p' "$CONF")"
DOMAIN="$(sed -n 's/^domain=//p' "$CONF")"
STATE="$HOME/Library/Application Support/VITHelper"
mkdir -p "$STATE" && chmod 700 "$STATE"
api() { curl -fsS --max-time 60 "$@"; }
jget() { plutil -extract "$1" raw -o - - 2>/dev/null; }
USER_ID="$(id -un)"; [ -n "$DOMAIN" ] && USER_ID="$USER_ID@$DOMAIN"

# first run for this person: enrol with the MDM token, keep the computer's own key
if [ ! -s "$STATE/device" ]; then
  R="$(api -X POST "$VIT_URL/device/enrol" --data-urlencode "token=$TOKEN" --data-urlencode "name=$(scutil --get ComputerName 2>/dev/null || hostname)" \
    --data-urlencode "user=$USER_ID" --data-urlencode "platform=mac" --data-urlencode "version=$VERSION")" || exit 0
  ( umask 077; printf 'id=%s\nkey=%s\n' "$(echo "$R" | jget id)" "$(echo "$R" | jget key)" > "$STATE/device" )
fi
ID="$(sed -n 's/^id=//p' "$STATE/device")"; KEY="$(sed -n 's/^key=//p' "$STATE/device")"
poll() { api -X POST "$VIT_URL/device/poll" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "version=$VERSION" --data-urlencode "user=$USER_ID"; }
answer() { api -X POST "$VIT_URL/device/answer" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "session=$1" --data-urlencode "action=$2" --data-urlencode "error=${3:-}" >/dev/null; }
result() { api -X POST "$VIT_URL/device/result" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "session=$SID" "$@" >/dev/null; }

if ! R="$(poll)"; then
  # the office doesn't know this computer (any more), e.g. it was set up with another office before: join again at the next check-in
  CODE="$(curl -s --max-time 60 -o /dev/null -w '%{http_code}' -X POST "$VIT_URL/device/poll" --data-urlencode "id=$ID" --data-urlencode "key=$KEY")"
  [ "$CODE" = 401 ] && mv -f "$STATE/device" "$STATE/device.old"
  exit 0
fi
ASK="$(echo "$R" | jget ask.id)"
if [ -n "$ASK" ]; then
  TICKET="$(echo "$R" | jget ask.ticket)"; REASON="$(echo "$R" | jget ask.reason)"; BY="$(echo "$R" | jget ask.by)"
  MSG="IT support ($BY) wants to connect to your computer to help with ticket $TICKET.
${REASON:+
Why: $REASON
}
While connected (up to 30 minutes), IT support can see your screen and run commands as you. You can end it at any time."
  # the person decides: no answer in 10 minutes counts as decline. A pop-up that can't be shown is not a decline.
  ANSWER="$(osascript - "$MSG" 2>"$STATE/popup.err" <<'AS'
on run argv
  set r to display dialog (item 1 of argv) with title "IT support" buttons {"Decline", "Accept"} default button "Accept" giving up after 600
  if gave up of r then return "no"
  if button returned of r is "Accept" then return "yes"
  return "no"
end run
AS
)"
  case "$ANSWER" in
    yes) answer "$ASK" accept || exit 0 ;;
    no) answer "$ASK" decline; exit 0 ;;
    *) answer "$ASK" failed "$(head -c 300 "$STATE/popup.err")"; exit 0 ;;
  esac
  SID="$ASK"
else
  SID="$(echo "$R" | jget session.id)"   # a session already open (the helper restarted): carry on with it
  [ -n "$SID" ] || exit 0
fi

# the window the person uses to disconnect; closing it ends the session
osascript -e 'display dialog "IT support is connected to your computer. Click End session to disconnect at any time." with title "IT support: connected" buttons {"End session"} default button "End session" giving up after 1800' >/dev/null 2>&1 &
ENDPID=$!
trap 'kill $ENDPID 2>/dev/null' EXIT

while :; do
  if ! kill -0 "$ENDPID" 2>/dev/null; then answer "$SID" end; exit 0; fi
  R="$(poll)" || { sleep 5; continue; }
  [ "$(echo "$R" | jget session.id)" = "$SID" ] || exit 0   # the agent disconnected, or the time is up
  N=0
  while CID="$(echo "$R" | jget "commands.$N.id")" && [ -n "$CID" ]; do
    TYPE="$(echo "$R" | jget "commands.$N.type")"
    if [ "$TYPE" = "screenshot" ]; then
      F="$STATE/screen.png"; rm -f "$F" "$F.b64"
      if screencapture -x -t png "$F" 2>"$STATE/screen.err" && [ -s "$F" ]; then
        sips -Z 1600 -s format jpeg -s formatOptions 75 "$F" --out "$F.jpg" >/dev/null 2>&1 && mv "$F.jpg" "$F"   # small JPEG, quick to send
        base64 -i "$F" -o "$F.b64"
        result --data-urlencode "command=$CID" --data-urlencode "exit=0" --data-urlencode "image@$F.b64"
      else
        result --data-urlencode "command=$CID" --data-urlencode "exit=1" --data-urlencode "output=Screenshot failed: $(head -c 300 "$STATE/screen.err") (macOS needs Screen Recording allowed for IT Support Helper)"
      fi
      rm -f "$F" "$F.b64"
    else
      CMD="$(echo "$R" | jget "commands.$N.command")"
      OUT="$(cd "$HOME" && perl -e 'alarm 120; exec @ARGV' /bin/zsh -lc "$CMD" 2>&1 </dev/null)"; RC=$?
      [ $RC -eq 142 ] && OUT="$OUT
(stopped after 2 minutes)"
      result --data-urlencode "command=$CID" --data-urlencode "exit=$RC" --data-urlencode "output=${OUT:0:20000}"
    fi
    N=$((N + 1))
  done
  sleep 3
done
