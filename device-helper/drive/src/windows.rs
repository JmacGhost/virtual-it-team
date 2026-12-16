//! Windows: SendInput tagged with EVENT_TAG (so the watcher can tell the agent's input from the
//! person's), low-level keyboard and mouse hooks for the watcher, UI Automation for the element under a
//! click and the focused field (password fields are refused), and a GDI screenshot of the primary screen.
//! Ported from Freefall's Windows client (clients/windows/src/keys.rs, hooks.rs, win/input.rs,
//! win/monitor.rs and win/ax.rs, MIT licence, see THIRD-PARTY-NOTICES.md).
//!
//! Like any app run as a standard user, it can't click into windows of apps running as administrator
//! (UIPI) or on the secure desktop (UAC prompts, Ctrl+Alt+Del): those stay with the person.

use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, UIA_WindowControlTypeId};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyboardLayout, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    MOUSE_EVENT_FLAGS, MOUSEINPUT, SendInput, VIRTUAL_KEY, VkKeyScanExW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW, GetSystemMetrics, GetWindowThreadProcessId, HC_ACTION,
    KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SetWindowsHookExW, TranslateMessage, WH_KEYBOARD_LL, WH_MOUSE_LL,
};

use crate::arbiter::{Event as UserEvent, Kind};
use crate::{Button, Desk, EVENT_TAG, Elem};

fn err(what: &'static str) -> impl Fn(windows::core::Error) -> String {
    move |e| format!("{what}: {e}")
}

// ------------------------------------------------------------------ key names (Freefall keys.rs)

const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
const KEYEVENTF_KEYUP: u32 = 0x0002;
const KEYEVENTF_UNICODE: u32 = 0x0004;
const MOUSEEVENTF_MOVE: u32 = 0x0001;
const MOUSEEVENTF_WHEEL: u32 = 0x0800;
const MOUSEEVENTF_HWHEEL: u32 = 0x1000;
const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;
const WHEEL_DELTA: i32 = 120;
const VK_RETURN: u16 = 0x0D;
const VK_TAB: u16 = 0x09;
const VK_ESCAPE: u32 = 0x1B;
/// Left and right Shift, Ctrl, Alt and Windows keys.
const MODIFIER_VKS: [u16; 8] = [0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C];

const NAMED: &[(&str, u16)] = &[
    ("delete", 0x08),
    ("tab", 0x09),
    ("return", 0x0D),
    ("capslock", 0x14),
    ("escape", 0x1B),
    ("space", 0x20),
    ("pageup", 0x21),
    ("pagedown", 0x22),
    ("end", 0x23),
    ("home", 0x24),
    ("left", 0x25),
    ("up", 0x26),
    ("right", 0x27),
    ("down", 0x28),
    ("forwarddelete", 0x2E),
    ("cmd", 0x5B),
    ("shift", 0xA0),
    ("control", 0xA2),
    ("option", 0xA4),
];
const EXTENDED: &[&str] = &["pageup", "pagedown", "end", "home", "left", "up", "right", "down", "forwarddelete", "cmd"];

/// A key name to a virtual key (and whether it is an extended key). Punctuation follows the foreground
/// window's keyboard layout; a character that needs Shift or AltGr there is refused (type it instead).
pub fn virtual_key(key: &str) -> Result<(u16, bool), String> {
    let k = crate::gate::canon(key);
    if let Some((_, vk)) = NAMED.iter().find(|(n, _)| *n == k) {
        return Ok((*vk, EXTENDED.contains(&k.as_str())));
    }
    if let Some(n) = k.strip_prefix('f').and_then(|n| n.parse::<u16>().ok())
        && (1..=12).contains(&n)
    {
        return Ok((0x70 + n - 1, false));
    }
    let mut chars = k.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphanumeric() => Ok((c.to_ascii_uppercase() as u16, false)),
        (Some(c), None) => {
            let mut units = [0u16; 2];
            if c.encode_utf16(&mut units).len() != 1 {
                return Err(format!("unsupported key: {key}"));
            }
            // SAFETY: plain lookups of the foreground thread's keyboard layout.
            let scan = unsafe { VkKeyScanExW(units[0], GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), None))) };
            if scan == -1 || (scan >> 8) & 0xff != 0 {
                return Err(format!("{key} needs other keys held on this keyboard: type it instead"));
            }
            Ok(((scan & 0xff) as u16, false))
        }
        _ => Err(format!("unsupported key: {key}")),
    }
}

/// A pixel to SendInput's 0..65535 absolute space over the virtual desktop, aiming inside the pixel.
pub fn absolute(point: f64, origin: i32, size: i32) -> Result<i32, String> {
    let pixel = point.floor() as i64 - origin as i64;
    if !(0 < size && size <= 65536 && 0 <= pixel && pixel < size as i64) {
        return Err("pointer outside the Windows desktop".into());
    }
    Ok((((pixel as f64 + 0.5) * 65536.0 / size as f64) - 0.5).ceil() as i32)
}

fn mouse_input(dx: i32, dy: i32, data: i32, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: MOUSE_EVENT_FLAGS(flags), time: 0, dwExtraInfo: EVENT_TAG },
        },
    }
}

fn key_input(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: KEYBD_EVENT_FLAGS(flags), time: 0, dwExtraInfo: EVENT_TAG },
        },
    }
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    // SAFETY: a slice of fully initialised INPUT records.
    let n = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) } as usize;
    if n != inputs.len() {
        return Err("Windows blocked the input: the window may belong to an app running as administrator, or a secure screen (UAC) is showing. Ask the person to do this step.".into());
    }
    Ok(())
}

// ------------------------------------------------------------------ the desk

pub struct WinDesk {
    uia: Option<IUIAutomation>,
}

impl WinDesk {
    pub fn new() -> WinDesk {
        // SAFETY: process-wide settings, set once before any window or COM call.
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        WinDesk { uia: None }
    }

    fn uia(&mut self) -> Option<IUIAutomation> {
        if self.uia.is_none() {
            // SAFETY: COM is initialised in new().
            self.uia = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok() };
        }
        self.uia.clone()
    }

    fn virtual_screen() -> [i32; 4] {
        // SAFETY: plain reads.
        unsafe {
            [
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            ]
        }
    }

    fn elem(&mut self, e: &IUIAutomationElement) -> Elem {
        // SAFETY: COM calls on a live element; failures give empty values.
        unsafe {
            let name = e.CurrentName().map(|s| s.to_string()).unwrap_or_default();
            let role = e.CurrentLocalizedControlType().map(|s| s.to_string()).unwrap_or_default();
            // unknown counts as secret, as in Freefall
            let secure = e.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true);
            // the window or dialog it is in
            let mut context = String::new();
            if let Some(uia) = self.uia()
                && let Ok(walker) = uia.ControlViewWalker()
            {
                let mut cur = e.clone();
                for _ in 0..30 {
                    let Ok(p) = walker.GetParentElement(&cur) else { break };
                    if p.CurrentControlType().map(|t| t == UIA_WindowControlTypeId).unwrap_or(false) {
                        context = p.CurrentName().map(|s| s.to_string()).unwrap_or_default();
                        break;
                    }
                    cur = p;
                }
            }
            Elem { role, name, context, secure }
        }
    }
}

impl Desk for WinDesk {
    const OS: &'static str = "windows";

    /// The primary screen in physical pixels (the screenshot covers it).
    fn screen(&mut self) -> Result<[f64; 4], String> {
        // SAFETY: plain reads.
        let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
        Ok([0.0, 0.0, w as f64, h as f64])
    }

    fn user_holds_modifier(&mut self) -> Result<bool, String> {
        // SAFETY: GetAsyncKeyState is a plain read; the high bit means "down".
        Ok(MODIFIER_VKS.iter().any(|vk| unsafe { GetAsyncKeyState(*vk as i32) } < 0))
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String> {
        let v = Self::virtual_screen();
        let (ax, ay) = (absolute(x, v[0], v[2])?, absolute(y, v[1], v[3])?);
        send(&[mouse_input(ax, ay, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)])
    }

    fn button(&mut self, b: Button, press: bool, _: f64, _: f64) -> Result<(), String> {
        let (down, up) = match b {
            Button::Left => (0x0002, 0x0004),
            Button::Right => (0x0008, 0x0010),
            Button::Middle => (0x0020, 0x0040),
        };
        send(&[mouse_input(0, 0, 0, if press { down } else { up })])
    }

    fn key(&mut self, name: &str, press: bool) -> Result<(), String> {
        let (vk, ext) = virtual_key(name)?;
        let mut flags = if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
        if !press {
            flags |= KEYEVENTF_KEYUP;
        }
        send(&[key_input(vk, 0, flags)])
    }

    /// One character per SendInput call with a short gap: one burst dropped and repeated characters
    /// in Windows 11 Notepad (Freefall #939).
    fn type_text(&mut self, text: &str) -> Result<(), String> {
        let mut buf = [0u16; 2];
        for ch in text.replace("\r\n", "\n").chars() {
            match ch {
                '\n' | '\r' => send(&[key_input(VK_RETURN, 0, 0), key_input(VK_RETURN, 0, KEYEVENTF_KEYUP)])?,
                '\t' => send(&[key_input(VK_TAB, 0, 0), key_input(VK_TAB, 0, KEYEVENTF_KEYUP)])?,
                _ => {
                    let mut v = Vec::new();
                    for u in ch.encode_utf16(&mut buf).iter() {
                        v.push(key_input(0, *u, KEYEVENTF_UNICODE));
                        v.push(key_input(0, *u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                    }
                    send(&v)?;
                }
            }
            std::thread::sleep(Duration::from_millis(8));
        }
        Ok(())
    }

    fn scroll(&mut self, _: f64, _: f64, dx: i64, dy: i64) -> Result<(), String> {
        // a positive wheel value scrolls up; "dy" counts lines down
        if dy != 0 {
            send(&[mouse_input(0, 0, -(dy as i32) * WHEEL_DELTA, MOUSEEVENTF_WHEEL)])?;
        }
        if dx != 0 {
            send(&[mouse_input(0, 0, (dx as i32) * WHEEL_DELTA, MOUSEEVENTF_HWHEEL)])?;
        }
        Ok(())
    }

    fn element_at(&mut self, x: f64, y: f64) -> Option<Elem> {
        let uia = self.uia()?;
        // SAFETY: a COM call with a plain point.
        let e = unsafe { uia.ElementFromPoint(POINT { x: x as i32, y: y as i32 }).ok()? };
        Some(self.elem(&e))
    }

    fn focused(&mut self) -> Option<Elem> {
        let uia = self.uia()?;
        // SAFETY: a COM call.
        let e = unsafe { uia.GetFocusedElement().ok()? };
        let mut out = self.elem(&e);
        out.secure |= crate::gate::password_hint(&out.name);
        Some(out)
    }

    fn capture(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
        let [_, _, w, h] = self.screen()?;
        let (w, h) = (w as i32, h as i32);
        // SAFETY: GDI objects made here and released before returning; the buffer is sized for the bitmap.
        unsafe {
            let screen = GetDC(None);
            let mem = CreateCompatibleDC(Some(screen));
            let bmp = CreateCompatibleBitmap(screen, w, h);
            let old = SelectObject(mem, bmp.into());
            let blit = BitBlt(mem, 0, 0, w, h, Some(screen), 0, 0, SRCCOPY | CAPTUREBLT);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bgra = vec![0u8; (w * h * 4) as usize];
            let lines = GetDIBits(mem, bmp, 0, h as u32, Some(bgra.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp.into());
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            blit.map_err(err("screenshot"))?;
            if lines != h {
                return Err("screenshot: could not read the screen (is the screen locked?)".into());
            }
            let rgb = bgra.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
            Ok((rgb, w as u32, h as u32))
        }
    }

    fn watch(&mut self, f: &mut dyn FnMut(UserEvent) -> bool) -> Result<(), String> {
        let (tx, rx) = channel();
        *SINK.get_or_init(|| Mutex::new(None)).lock().map_err(|_| "watch: poisoned")? = Some(tx);
        CLOCK.get_or_init(Instant::now);
        let (ready_tx, ready_rx) = channel::<Result<(), String>>();
        std::thread::spawn(move || {
            // SAFETY: hooks installed and pumped on this thread, as Windows requires.
            unsafe {
                let module = GetModuleHandleW(None).ok().map(|m| m.into());
                let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), module, 0);
                let ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0);
                if kb.is_err() || ms.is_err() {
                    let _ = ready_tx.send(Err("watch: cannot install the keyboard and mouse hooks".into()));
                    return;
                }
                let _ = ready_tx.send(Ok(()));
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
        ready_rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "watch: the hook thread did not start")??;
        while let Ok(e) = rx.recv() {
            if !f(e) {
                break;
            }
        }
        Ok(())
    }
}

// ------------------------------------------------------------------ hooks (Freefall hooks.rs, win/monitor.rs)

static SINK: OnceLock<Mutex<Option<Sender<UserEvent>>>> = OnceLock::new();
static CLOCK: OnceLock<Instant> = OnceLock::new();

fn forward(e: UserEvent) {
    if let Some(sink) = SINK.get()
        && let Ok(g) = sink.lock()
        && let Some(tx) = g.as_ref()
    {
        let _ = tx.send(e);
    }
}

fn t() -> f64 {
    CLOCK.get_or_init(Instant::now).elapsed().as_secs_f64()
}

/// A keyboard hook message to an event; `extra` is dwExtraInfo (EVENT_TAG on the agent's own input).
pub fn key_event(msg: u32, vk: u32, extra: usize, t: f64) -> Option<UserEvent> {
    let kind = match msg {
        0x100 | 0x104 => Kind::KeyDown { escape: vk == VK_ESCAPE },
        0x101 | 0x105 => Kind::KeyUp,
        _ => return None,
    };
    Some(UserEvent { kind, ours: extra == EVENT_TAG, t, x: None, y: None })
}

/// A mouse hook message to an event.
pub fn mouse_event(msg: u32, extra: usize, x: i32, y: i32, t: f64) -> Option<UserEvent> {
    let kind = match msg {
        0x200 => Kind::Move,
        0x201 | 0x204 | 0x207 | 0x20B => Kind::MouseDown,
        0x202 | 0x205 | 0x208 | 0x20C => Kind::MouseUp,
        0x20A | 0x20E => Kind::Scroll,
        _ => return None,
    };
    Some(UserEvent { kind, ours: extra == EVENT_TAG, t, x: Some(x as f64), y: Some(y as f64) })
}

unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: Windows passes a KBDLLHOOKSTRUCT for HC_ACTION.
        let k = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        if let Some(e) = key_event(wparam.0 as u32, k.vkCode, k.dwExtraInfo, t()) {
            forward(e);
        }
    }
    // SAFETY: passing the event on, unchanged: the watcher never blocks input.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: Windows passes an MSLLHOOKSTRUCT for HC_ACTION.
        let m = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        if let Some(e) = mouse_event(wparam.0 as u32, m.dwExtraInfo, m.pt.x, m.pt.y, t()) {
            forward(e);
        }
    }
    // SAFETY: as above.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_hooks_and_the_absolute_mapping() {
        assert_eq!(virtual_key("return"), Ok((0x0D, false)));
        assert_eq!(virtual_key("enter"), Ok((0x0D, false)));
        assert_eq!(virtual_key("ctrl"), Ok((0xA2, false)));
        assert_eq!(virtual_key("left"), Ok((0x25, true)));
        assert_eq!(virtual_key("f5"), Ok((0x74, false)));
        assert_eq!(virtual_key("a"), Ok((0x41, false)));
        assert!(key_event(0x100, 0x41, EVENT_TAG, 0.0).unwrap().ours, "the agent's own key");
        assert!(!key_event(0x100, 0x41, 0, 0.0).unwrap().ours, "the person's key");
        assert_eq!(key_event(0x100, 0x1B, 0, 0.0).unwrap().kind, Kind::KeyDown { escape: true });
        assert_eq!(mouse_event(0x20A, 0, 0, 0, 0.0).unwrap().kind, Kind::Scroll);
        assert_eq!(absolute(0.0, 0, 1920), Ok(17));
        assert!(absolute(1920.0, 0, 1920).is_err());
    }
}
