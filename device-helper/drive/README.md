# vit-drive: remote control for remote support

The helper's hands on the person's computer. In a remote session, once the person has clicked **Allow** for
"IT support wants to control your mouse and keyboard", the helper runs vit-drive for each click, key, typed text,
scroll or drag the agent asks for (tools `remote_click`, `remote_type`, `remote_key`, `remote_scroll`,
`remote_drag`). See [REMOTE-SUPPORT.md](../../REMOTE-SUPPORT.md) for the whole flow.

| | |
|---|---|
| `mac/vit-drive.swift` | Mac. Built into the signed IT Support Helper app by `../mac-app/build.sh`, so macOS asks for Accessibility and Input Monitoring for "IT Support Helper" |
| `src/` (Rust) | Windows. Built by the Release workflow (x64 and Arm) into each release; the office serves it to the Windows installer |

Before every action it checks, in order:
1. **Stopped:** the person pressed Esc twice (or clicked Stop control).
2. **Paused:** the person used their own mouse or keyboard since the agent's last action. The watcher
   (`vit-drive watch`) tells the person's input from the agent's by a tag on every event the agent sends.
   A bumped mouse doesn't count (3 movements within a quarter of a second do); any click, key or scroll does.
3. A modifier key held by the person.
4. **Password fields:** typing into one is refused: by role (Mac secure text field, Windows IsPassword), or a
   label that says password in eight languages, or text that shows only dots.
5. **Risky:** a click on something that sends, deletes, pays, signs in, installs, restarts or signs out (by its
   name, or any button in a dialog about those, unless it's Cancel and the like), a shortcut that deletes, sends,
   closes or quits, Return on a risky button, or typed text with a line break. vit-drive answers `needs_ok`;
   the helper shows a countdown with **Cancel** (10 seconds, then it goes ahead) and runs it again with `--confirmed`.

```sh
vit-drive do '<json>' [--state <dir>] [--confirmed]   # or do @file.json
vit-drive watch <state dir> [--assistive]             # --assistive: head pointers and joysticks drift; ignore it
vit-drive screenshot <out.jpg> [max px]               # Windows; the Mac helper uses screencapture
vit-drive permissions                                 # Mac: asks for Accessibility and Input Monitoring
```

Positions in `do` are pixels in the agent's latest screenshot (`img_w`, `img_h`, filled in by the office).

**Tests:** `cargo test` (the gate, the takeover rules and the action checks, on any OS); CI builds and smoke-tests
the Windows version on a Windows desktop and compiles the Mac version. After changing a word list in
`src/gate.rs`, run `python3 sync-mac-lists.py` (tests/remote.test.mjs checks they match).

Ported from Freefall (MIT): see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
