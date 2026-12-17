# Third-party notices

vit-drive is ported in large part from **Freefall** (https://github.com/walidboulanouar/freefall), an
open-source AI agent for macOS, Windows and Linux:

| vit-drive | From Freefall |
|---|---|
| `src/gate.rs`, the gate in `mac/vit-drive.swift` | `src/freefall/safety/gate.py` and `src/freefall/decide/local.py` (the risky words in eight languages, the buttons that back out, the shortcuts that always ask) |
| `src/arbiter.rs`, `Arbiter` in `mac/vit-drive.swift` | `app/Sources/FreefallCore/Safety.swift` (`InputArbiter`, `PointerTolerance`) |
| `src/windows.rs` | `clients/windows/src/keys.rs`, `hooks.rs`, `win/input.rs`, `win/monitor.rs`, `win/ax.rs` |
| `mac/vit-drive.swift` | `app/Sources/FreefallClient/EventPoster.swift`, `KeyboardLayout.swift`, `InputTap.swift`, `AX.swift`, `app/Sources/FreefallCore/Keys.swift` |

Changes: one-shot commands for a remote support helper instead of a streaming agent, the person's input
pausing the agent between actions (not only during one), IT-specific risky words (install, restart, sign out),
and password fields found by their label and hidden text as well as by their role.

Freefall's licence:

```
MIT License

Copyright (c) 2026 Freefall contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
