#!/bin/bash
# Remote support helper for macOS. Runs as the signed-in person (LaunchAgent, about every minute).
# Calls out to the office only; no ports are opened. When a helpdesk agent requests a remote session,
# the person is asked first. If they accept, the agent can run commands and see the screen, as this
# person (not admin), for up to 30 minutes; an "End session" window stays on screen to disconnect.
# With a second OK ("Allow" when IT asks to control the mouse and keyboard) the agent can also click and type
# through vit-drive (device-helper/drive/): the person's own mouse or keyboard pauses it, Esc twice stops it,
# and anything risky gets a countdown with Cancel first.
# Installed by install-mac.sh (pushed by Jamf or another MDM).
set -u
VERSION="2.1.0"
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
poll() { api -X POST "$VIT_URL/device/poll" --data-urlencode "id=$ID" --data-urlencode "key=$KEY" --data-urlencode "version=$VERSION" --data-urlencode "user=$USER_ID" --data-urlencode "in_session=${SID:-}"; }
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

# remote control: vit-drive ships in the signed IT Support Helper app (it holds the Accessibility and
# Input Monitoring permissions); without the app, the installer may have put a copy next to this script
DIR="/Library/Application Support/VITHelper"
DRIVE="$DIR/IT Support Helper.app/Contents/MacOS/vit-drive"; [ -x "$DRIVE" ] || DRIVE="$DIR/vit-drive"
DS="$STATE/drive"; rm -rf "$DS"; mkdir -p "$DS"
WATCHPID=""; CTLPID=""; ASKPID=""
nowms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }
agent_now() { nowms > "$DS/agent.tmp" && mv -f "$DS/agent.tmp" "$DS/agent"; }
stop_control() { kill $WATCHPID $CTLPID $ASKPID 2>/dev/null; WATCHPID=""; CTLPID=""; ASKPID=""; rm -f "$DS/stop" "$DS/user" "$DS/resume"; }
dialog() { osascript - "$@" 2>/dev/null <<'AS'
on run argv
  set r to display dialog (item 1 of argv) with title (item 2 of argv) buttons {item 3 of argv, item 4 of argv} default button (item 4 of argv) giving up after (item 5 of argv as integer)
  if gave up of r then return "timeout"
  return button returned of r
end run
AS
}
shot() {  # screenshot as base64 JPEG in $1.b64; returns 1 on failure (message in $STATE/screen.err)
  rm -f "$1" "$1.b64"
  if [ -x "$DRIVE" ]; then
    # vit-drive takes it inside IT Support Helper, so macOS checks IT Support Helper's Screen Recording permission
    "$DRIVE" screenshot "$1" 1600 >"$STATE/screen.err" 2>&1 && [ -s "$1" ] || return 1
  else
    screencapture -x -t png "$1" 2>"$STATE/screen.err" && [ -s "$1" ] || return 1
    sips -Z 1600 -s format jpeg -s formatOptions 75 "$1" --out "$1.jpg" >/dev/null 2>&1 && mv "$1.jpg" "$1"
  fi
  base64 -i "$1" -o "$1.b64"
}

# the window the person uses to disconnect; closing it ends the session
osascript -e 'display dialog "IT support is connected to your computer. Click End session to disconnect at any time." with title "IT support: connected" buttons {"End session"} default button "End session" giving up after 1800' >/dev/null 2>&1 &
ENDPID=$!
trap 'kill $ENDPID 2>/dev/null; stop_control' EXIT

while :; do
  if ! kill -0 "$ENDPID" 2>/dev/null; then answer "$SID" end; exit 0; fi
  R="$(poll)" || { sleep 5; continue; }
  [ "$(echo "$R" | jget session.id)" = "$SID" ] || exit 0   # the agent disconnected, or the time is up
  # remote control: Esc twice, or Stop control in its window, takes it back
  if [ -n "$WATCHPID" ]; then
    if [ -e "$DS/stop" ] || { [ -n "$CTLPID" ] && ! kill -0 "$CTLPID" 2>/dev/null; }; then stop_control; answer "$SID" control_stop; fi
  fi
  # the person's answer to "carry on?" after they paused IT support
  if [ -e "$DS/resume" ]; then
    case "$(cat "$DS/resume")" in carry) agent_now; answer "$SID" control_resume ;; *) stop_control; answer "$SID" control_stop ;; esac
    rm -f "$DS/resume"; ASKPID=""
  fi
  N=0
  while CID="$(echo "$R" | jget "commands.$N.id")" && [ -n "$CID" ]; do
    TYPE="$(echo "$R" | jget "commands.$N.type")"
    if [ "$TYPE" = "control" ]; then
      REASON="$(echo "$R" | jget "commands.$N.payload.reason")"
      if [ ! -x "$DRIVE" ]; then
        answer "$SID" control_failed "remote control isn't installed on this Mac (needs the IT Support Helper app with vit-drive; see REMOTE-SUPPORT.md)"
      else
        A="$(dialog "IT support${BY:+ ($BY)} wants to control your mouse and keyboard.
${REASON:+
Why: $REASON
}
You'll see the pointer move. Moving your own mouse or typing pauses IT support; press Esc twice to stop it. Anything that sends, deletes, pays, installs or restarts asks you first." "IT support" "Deny" "Allow" 110)"
        if [ "$A" = "Allow" ]; then
          # macOS asks the person to switch on Accessibility, Input Monitoring and Screen Recording for IT Support
          # Helper (the first time only): give them two minutes to do it, then go on only if all three are on
          "$DRIVE" permissions >/dev/null 2>&1
          OKP=""
          for i in $(seq 1 40); do
            P="$("$DRIVE" check 2>/dev/null)"
            [ "$(echo "$P" | jget accessibility)" = "true" ] && [ "$(echo "$P" | jget input_monitoring)" = "true" ] && [ "$(echo "$P" | jget screen_recording)" = "true" ] && { OKP=1; break; }
            sleep 3
          done
          if [ -z "$OKP" ]; then
            MISSING=""; [ "$(echo "$P" | jget accessibility)" = "true" ] || MISSING="Accessibility (called Device Control and Data Access on macOS 27)"
            [ "$(echo "$P" | jget input_monitoring)" = "true" ] || MISSING="${MISSING:+$MISSING and }Input Monitoring"
            [ "$(echo "$P" | jget screen_recording)" = "true" ] || MISSING="${MISSING:+$MISSING and }Screen Recording"
            answer "$SID" control_failed "the person allowed it, but macOS hasn't allowed IT Support Helper $MISSING yet (System Settings > Privacy & Security). Ask them to switch it on there, then ask again; or allow it with your MDM."
          else
            stop_control; rm -f "$DS/stop" "$DS/user"; agent_now
            "$DRIVE" watch "$DS" 2>"$STATE/watch.err" & WATCHPID=$!
            sleep 1
            if ! kill -0 "$WATCHPID" 2>/dev/null; then
              # without the watcher the person's own mouse couldn't pause IT support: no control
              WATCHPID=""; answer "$SID" control_failed "couldn't watch the keyboard and mouse, so the person couldn't pause IT support: $(head -c 200 "$STATE/watch.err")"
            else
              osascript -e 'display dialog "IT support is controlling your mouse and keyboard. Move your mouse to pause it, or click Stop control." with title "IT support: remote control" buttons {"Stop control"} default button "Stop control" giving up after 1800' >/dev/null 2>&1 & CTLPID=$!
              answer "$SID" control_allow
            fi
          fi
        elif [ -n "$A" ]; then answer "$SID" control_decline
        else answer "$SID" control_failed "the question couldn't be shown on screen"
        fi
      fi
      result --data-urlencode "command=$CID" --data-urlencode "exit=0" --data-urlencode "output=asked"
    elif [ "$TYPE" = "action" ]; then
      J="$(echo "$R" | plutil -extract "commands.$N.payload" json -o - - 2>/dev/null)"
      if [ -z "$WATCHPID" ]; then OUT='{"stopped":true}'
      else
        OUT="$("$DRIVE" do "$J" --state "$DS" 2>&1)"
        WHY="$(echo "$OUT" | jget why)"
        if [ "$(echo "$OUT" | jget needs_ok)" = "true" ]; then
          # risky: a countdown with Cancel. No answer in 10 seconds lets it go ahead (the person is watching).
          A="$(dialog "IT support is about to $WHY.

It goes ahead in 10 seconds unless you click Cancel." "IT support" "Cancel" "Go ahead" 10)"
          agent_now   # clicking in this window isn't taking over
          if [ "$A" = "Cancel" ]; then OUT="{\"cancelled\":true,\"why\":\"$(printf '%s' "$WHY" | sed 's/["\\]/ /g')\"}"
          else OUT="$("$DRIVE" do "$J" --state "$DS" --confirmed 2>&1)"; fi
        fi
        if [ "$(echo "$OUT" | jget paused)" = "true" ] && [ -z "$ASKPID" ]; then
          answer "$SID" control_pause
          ( A="$(dialog "You used your mouse or keyboard, so IT support paused.

Let IT support carry on controlling your mouse and keyboard?" "IT support: paused" "Stop control" "Carry on" 600)"
            [ "$A" = "Carry on" ] && echo carry > "$DS/resume" || echo stop > "$DS/resume" ) & ASKPID=$!
        fi
        [ "$(echo "$OUT" | jget stopped)" = "true" ] && { stop_control; answer "$SID" control_stop; }
      fi
      IMG=()
      if [ "$(echo "$OUT" | jget ok)" = "true" ] && [ "$(echo "$J" | jget shot)" = "true" ]; then
        sleep 0.6; shot "$STATE/after.png" && IMG=(--data-urlencode "image@$STATE/after.png.b64")
      fi
      result --data-urlencode "command=$CID" --data-urlencode "exit=0" --data-urlencode "output=$OUT" "${IMG[@]}"
      rm -f "$STATE/after.png" "$STATE/after.png.b64"
    elif [ "$TYPE" = "screenshot" ]; then
      F="$STATE/screen.png"
      if shot "$F"; then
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
