//! vit-drive: the Virtual IT Team remote support helper's hands on Windows (the Mac version is
//! mac/vit-drive.swift, with the same commands). The helper script calls it during a remote session,
//! only after the person has allowed IT support to control their mouse and keyboard:
//!
//!   vit-drive do '<json>' [--state <dir>] [--confirmed]
//!                                   one click, key, typed text, scroll or drag; prints a JSON result
//!   vit-drive watch <state dir>     runs until stopped: notes when the person uses their own mouse or
//!                                   keyboard (the agent's own input is ignored), and Esc twice
//!   vit-drive screenshot <out.jpg> [max px]   the screen as a JPEG; prints {"w":..,"h":..} (the Mac helper uses screencapture)
//!   vit-drive version
//!
//! Before each action `do` checks, in order: the person pressed Esc twice (stopped), the person used
//! their own mouse or keyboard since the agent's last action (paused), the person holds a modifier key,
//! typing into a password field (refused), and a risky target (asks first: the helper shows a countdown
//! and runs the action again with "confirmed": true). Ported in large part from Freefall
//! (github.com/walidboulanouar/freefall, MIT licence): see THIRD-PARTY-NOTICES.md.

#![cfg_attr(not(windows), allow(dead_code))]

mod arbiter;
mod gate;
#[cfg(windows)]
mod windows;

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Tag on every event the agent posts (Windows dwExtraInfo), so the watcher ignores them. Freefall's value.
pub const EVENT_TAG: usize = 0x4652_4545; // "FREE"

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Button {
    Left,
    Right,
    Middle,
}

/// An element as the accessibility API reports it.
#[derive(Debug, Clone, Default)]
pub struct Elem {
    pub role: String,
    pub name: String,
    /// the window or dialog title it is in
    pub context: String,
    pub secure: bool,
}

/// One OS: input in the same coordinate space as `screen()`.
pub trait Desk {
    const OS: &'static str;
    /// The area the screenshot covers, in the units input uses: [x, y, width, height].
    fn screen(&mut self) -> Result<[f64; 4], String>;
    fn user_holds_modifier(&mut self) -> Result<bool, String>;
    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String>;
    fn button(&mut self, b: Button, press: bool, x: f64, y: f64) -> Result<(), String>;
    fn key(&mut self, name: &str, press: bool) -> Result<(), String>;
    fn type_text(&mut self, text: &str) -> Result<(), String>;
    fn scroll(&mut self, x: f64, y: f64, dx: i64, dy: i64) -> Result<(), String>;
    fn element_at(&mut self, x: f64, y: f64) -> Option<Elem>;
    fn focused(&mut self) -> Option<Elem>;
    /// The screen as RGB.
    fn capture(&mut self) -> Result<(Vec<u8>, u32, u32), String>;
    /// Calls `f` for each event of the person's (and the agent's, marked) until `f` returns false.
    fn watch(&mut self, f: &mut dyn FnMut(arbiter::Event) -> bool) -> Result<(), String>;
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn read_ms(p: &Path) -> u128 {
    std::fs::read_to_string(p).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
}

fn write_ms(p: &Path, ms: u128) {
    let tmp = p.with_extension("tmp");
    if std::fs::write(&tmp, ms.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, p);
    }
}

fn num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

/// A point in the agent's screenshot (pixels of an image `img_w` x `img_h`) to the screen.
pub fn map_point(x: f64, y: f64, img: (f64, f64), screen: [f64; 4]) -> Result<(f64, f64), String> {
    let (iw, ih) = img;
    if !(iw > 0.0 && ih > 0.0) {
        return Err("no screenshot size: take a screenshot first".into());
    }
    if !(0.0..=iw).contains(&x) || !(0.0..=ih).contains(&y) {
        return Err(format!("({x}, {y}) is outside the screenshot ({iw} x {ih})"));
    }
    Ok((screen[0] + (x + 0.5) * screen[2] / iw, screen[1] + (y + 0.5) * screen[3] / ih))
}

fn keys_of(v: &Value) -> Vec<String> {
    match v.get("keys") {
        Some(Value::Array(a)) => a.iter().filter_map(|k| k.as_str().map(str::to_string)).collect(),
        Some(Value::String(s)) => s.split('+').map(|k| k.trim().to_string()).filter(|k| !k.is_empty()).collect(),
        _ => Vec::new(),
    }
}

fn elem_json(e: &Option<Elem>) -> Value {
    match e {
        Some(e) => json!({ "role": e.role, "name": e.name, "window": e.context }),
        None => Value::Null,
    }
}

/// One action, with every check first. Returns the JSON the helper sends back.
pub fn act<D: Desk>(d: &mut D, a: &Value) -> Value {
    let state = a.get("state").and_then(Value::as_str).map(PathBuf::from);
    if let Some(dir) = &state {
        if dir.join("stop").exists() {
            return json!({ "stopped": true, "note": "The person pressed Esc twice and took back control." });
        }
        let user = read_ms(&dir.join("user"));
        if user > read_ms(&dir.join("agent")) {
            return json!({ "paused": true, "user_at": user as u64, "note": "The person used their own mouse or keyboard, so IT support paused." });
        }
    }
    let confirmed = a.get("confirmed").and_then(Value::as_bool).unwrap_or(false);
    let action = a.get("action").and_then(Value::as_str).unwrap_or("");
    let out = (|| -> Result<Value, String> {
        if d.user_holds_modifier()? {
            return Ok(json!({ "paused": true, "note": "The person is holding Shift, Ctrl, Alt or the Windows/Cmd key." }));
        }
        let screen = d.screen()?;
        let img = (num(a, "img_w").unwrap_or(0.0), num(a, "img_h").unwrap_or(0.0));
        let at = |kx: &str, ky: &str| -> Result<(f64, f64), String> {
            map_point(num(a, kx).ok_or(format!("{kx} missing"))?, num(a, ky).ok_or(format!("{ky} missing"))?, img, screen)
        };
        match action {
            "click" | "double_click" | "right_click" | "middle_click" => {
                let (x, y) = at("x", "y")?;
                let target = d.element_at(x, y);
                if !confirmed && let Some(why) = target.as_ref().and_then(|t| gate::click_reason(&t.name, &t.context)) {
                    return Ok(json!({ "needs_ok": true, "why": why, "target": elem_json(&target) }));
                }
                let b = match action {
                    "right_click" => Button::Right,
                    "middle_click" => Button::Middle,
                    _ => match a.get("button").and_then(Value::as_str) {
                        Some("right") => Button::Right,
                        Some("middle") => Button::Middle,
                        _ => Button::Left,
                    },
                };
                let n = if action == "double_click" { 2 } else { a.get("count").and_then(Value::as_u64).unwrap_or(1).clamp(1, 3) };
                d.move_to(x, y)?;
                std::thread::sleep(Duration::from_millis(40));
                for _ in 0..n {
                    d.button(b, true, x, y)?;
                    std::thread::sleep(Duration::from_millis(25));
                    d.button(b, false, x, y)?;
                    std::thread::sleep(Duration::from_millis(60));
                }
                Ok(json!({ "ok": true, "did": format!("{action} at ({:.0}, {:.0})", num(a, "x").unwrap_or(0.0), num(a, "y").unwrap_or(0.0)), "target": elem_json(&target) }))
            }
            "move" => {
                let (x, y) = at("x", "y")?;
                d.move_to(x, y)?;
                Ok(json!({ "ok": true, "did": "moved the pointer" }))
            }
            "drag" => {
                let (x, y) = at("x", "y")?;
                let (tx, ty) = at("to_x", "to_y")?;
                let target = d.element_at(tx, ty);
                if !confirmed && let Some(why) = target.as_ref().and_then(|t| gate::risky(&t.name).then(|| format!("drop onto \"{}\"", t.name))) {
                    return Ok(json!({ "needs_ok": true, "why": why, "target": elem_json(&target) }));
                }
                d.move_to(x, y)?;
                d.button(Button::Left, true, x, y)?;
                for i in 1..=12 {
                    let f = i as f64 / 12.0;
                    std::thread::sleep(Duration::from_millis(20));
                    d.move_to(x + (tx - x) * f, y + (ty - y) * f)?;
                }
                d.button(Button::Left, false, tx, ty)?;
                Ok(json!({ "ok": true, "did": "dragged", "target": elem_json(&target) }))
            }
            "scroll" => {
                let (x, y) = at("x", "y")?;
                let dy = num(a, "dy").unwrap_or(0.0) as i64;
                let dx = num(a, "dx").unwrap_or(0.0) as i64;
                d.move_to(x, y)?;
                d.scroll(x, y, dx.clamp(-50, 50), dy.clamp(-50, 50))?;
                Ok(json!({ "ok": true, "did": format!("scrolled {dy} lines") }))
            }
            "type" => {
                let text = a.get("text").and_then(Value::as_str).ok_or("text missing")?;
                if text.chars().count() > 2000 {
                    return Err("at most 2000 characters at a time".into());
                }
                let target = d.focused();
                if target.as_ref().is_some_and(|t| t.secure) {
                    return Ok(json!({ "refused": true, "note": "That's a password field. Only the person types passwords: ask them to." }));
                }
                if !confirmed && let Some(why) = gate::type_reason(text) {
                    return Ok(json!({ "needs_ok": true, "why": why, "target": elem_json(&target) }));
                }
                d.type_text(text)?;
                Ok(json!({ "ok": true, "did": format!("typed {} characters", text.chars().count()), "target": elem_json(&target) }))
            }
            "key" => {
                let keys = keys_of(a);
                if keys.is_empty() || keys.len() > 4 {
                    return Err("give 1 to 4 keys, e.g. \"cmd+space\" or \"return\"".into());
                }
                let focused = d.focused();
                if !confirmed {
                    let why = gate::combo_reason(&keys, D::OS).or_else(|| {
                        focused.as_ref().and_then(|f| gate::key_reason(&keys, &f.name, &f.context))
                    });
                    if let Some(why) = why {
                        return Ok(json!({ "needs_ok": true, "why": why, "target": elem_json(&focused) }));
                    }
                }
                for k in &keys {
                    d.key(k, true)?;
                    std::thread::sleep(Duration::from_millis(15));
                }
                for k in keys.iter().rev() {
                    d.key(k, false)?;
                    std::thread::sleep(Duration::from_millis(15));
                }
                Ok(json!({ "ok": true, "did": format!("pressed {}", keys.join("+")), "target": elem_json(&focused) }))
            }
            "" => Err("action missing".into()),
            other => Err(format!("unknown action {other}")),
        }
    })();
    let out = out.unwrap_or_else(|e| json!({ "error": e }));
    if out.get("ok").is_some()
        && let Some(dir) = &state
    {
        // the agent's input of this action reaches the watcher a moment later: count it as the agent's
        std::thread::sleep(Duration::from_millis(120));
        write_ms(&dir.join("agent"), now_ms());
    }
    out
}

/// The watcher: writes `user` (ms) when the person's input pauses the agent, and `stop` on Esc twice.
pub fn watch<D: Desk>(d: &mut D, dir: &Path, assistive: bool) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut arb = arbiter::Arbiter::new(assistive);
    d.watch(&mut |e| {
        match arb.observe(e) {
            arbiter::Decision::Pause => write_ms(&dir.join("user"), now_ms()),
            arbiter::Decision::Stop => {
                write_ms(&dir.join("user"), now_ms());
                let _ = std::fs::write(dir.join("stop"), now_ms().to_string());
            }
            arbiter::Decision::Ignore => {}
        }
        true
    })
}

/// RGB to a JPEG no wider or taller than `max`, with its size.
pub fn jpeg(rgb: &[u8], w: u32, h: u32, max: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let scale = (max as f64 / w.max(h) as f64).min(1.0);
    let (nw, nh) = (((w as f64) * scale).round().max(1.0) as u32, ((h as f64) * scale).round().max(1.0) as u32);
    let mut out = vec![0u8; (nw * nh * 3) as usize];
    // box filter: each output pixel averages the source pixels it covers
    for oy in 0..nh {
        let (y0, y1) = ((oy as u64 * h as u64 / nh as u64) as u32, (((oy + 1) as u64 * h as u64 / nh as u64) as u32).max((oy as u64 * h as u64 / nh as u64) as u32 + 1));
        for ox in 0..nw {
            let (x0, x1) = ((ox as u64 * w as u64 / nw as u64) as u32, (((ox + 1) as u64 * w as u64 / nw as u64) as u32).max((ox as u64 * w as u64 / nw as u64) as u32 + 1));
            let mut acc = [0u32; 3];
            let mut n = 0u32;
            for sy in y0..y1.min(h) {
                let row = (sy * w) as usize * 3;
                for sx in x0..x1.min(w) {
                    let i = row + sx as usize * 3;
                    acc[0] += rgb[i] as u32;
                    acc[1] += rgb[i + 1] as u32;
                    acc[2] += rgb[i + 2] as u32;
                    n += 1;
                }
            }
            let o = ((oy * nw + ox) * 3) as usize;
            for c in 0..3 {
                out[o + c] = (acc[c] / n.max(1)) as u8;
            }
        }
    }
    let mut buf = Vec::new();
    jpeg_encoder::Encoder::new(&mut buf, 75)
        .encode(&out, nw as u16, nh as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| e.to_string())?;
    Ok((buf, nw, nh))
}

fn run<D: Desk>(mut d: D, args: &[String]) -> i32 {
    match args.get(1).map(String::as_str) {
        Some("do") => {
            // the JSON itself, or @file (PowerShell 5.1 mangles quotes in arguments to programs)
            let raw = args.get(2).cloned().unwrap_or_default();
            let raw = match raw.strip_prefix('@') {
                Some(f) => std::fs::read_to_string(f).unwrap_or_default(),
                None => raw,
            };
            let mut a: Value = match serde_json::from_str(raw.trim_start_matches('\u{feff}')) {
                Ok(v) => v,
                Err(e) => {
                    println!("{}", json!({ "error": format!("bad JSON: {e}") }));
                    return 2;
                }
            };
            // flags the helper scripts add: where the watcher keeps its state, and the person's OK
            if let Some(i) = args.iter().position(|x| x == "--state")
                && let Some(dir) = args.get(i + 1)
            {
                a["state"] = json!(dir);
            }
            if args.iter().any(|x| x == "--confirmed") {
                a["confirmed"] = json!(true);
            }
            let mut out = act(&mut d, &a);
            if args.iter().any(|x| x == "--confirmed") && out.get("ok").is_some() {
                out["confirmed_by_person"] = json!(true);
            }
            println!("{out}");
            if out.get("error").is_some() { 1 } else { 0 }
        }
        Some("watch") => {
            let dir = PathBuf::from(args.get(2).cloned().unwrap_or_default());
            let assistive = args.iter().any(|a| a == "--assistive");
            match watch(&mut d, &dir, assistive) {
                Ok(()) => 0,
                Err(e) => {
                    eprintln!("vit-drive watch: {e}");
                    1
                }
            }
        }
        Some("screenshot") => {
            let out = PathBuf::from(args.get(2).cloned().unwrap_or_else(|| "screen.jpg".into()));
            let max = args.get(3).and_then(|m| m.parse().ok()).unwrap_or(1600);
            match d.capture().and_then(|(rgb, w, h)| jpeg(&rgb, w, h, max)) {
                Ok((bytes, w, h)) => match std::fs::write(&out, bytes) {
                    Ok(()) => {
                        println!("{}", json!({ "w": w, "h": h }));
                        0
                    }
                    Err(e) => {
                        println!("{}", json!({ "error": e.to_string() }));
                        1
                    }
                },
                Err(e) => {
                    println!("{}", json!({ "error": e }));
                    1
                }
            }
        }
        Some("version") => {
            println!("vit-drive {} ({})", env!("CARGO_PKG_VERSION"), D::OS);
            0
        }
        _ => {
            eprintln!("usage: vit-drive do '<json>' | watch <state dir> [--assistive] | screenshot <out.jpg> [max] | version");
            2
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(windows)]
    let code = run(windows::WinDesk::new(), &args);
    #[cfg(not(windows))]
    let code = {
        let _ = args;
        eprintln!("vit-drive: this build is for Windows; on a Mac use mac/vit-drive.swift (the shared checks are tested with cargo test on any OS)");
        2
    };
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshot_pixels_map_to_the_screen() {
        // a 1600 x 900 screenshot of a 2560 x 1440 screen at (0, 0)
        let (x, y) = map_point(800.0, 450.0, (1600.0, 900.0), [0.0, 0.0, 2560.0, 1440.0]).unwrap();
        assert!((x - 1280.8).abs() < 0.01 && (y - 720.8).abs() < 0.01);
        assert!(map_point(1700.0, 10.0, (1600.0, 900.0), [0.0, 0.0, 2560.0, 1440.0]).is_err());
        assert!(map_point(10.0, 10.0, (0.0, 0.0), [0.0, 0.0, 2560.0, 1440.0]).is_err(), "no screenshot yet");
    }

    #[test]
    fn jpeg_is_scaled_to_fit() {
        let rgb = vec![128u8; 400 * 200 * 3];
        let (bytes, w, h) = jpeg(&rgb, 400, 200, 100).unwrap();
        assert_eq!((w, h), (100, 50));
        assert_eq!(&bytes[..2], &[0xff, 0xd8]);
    }

    struct Fake {
        log: Vec<String>,
        at: Option<Elem>,
        focus: Option<Elem>,
    }
    impl Desk for Fake {
        const OS: &'static str = "windows";
        fn screen(&mut self) -> Result<[f64; 4], String> {
            Ok([0.0, 0.0, 1000.0, 500.0])
        }
        fn user_holds_modifier(&mut self) -> Result<bool, String> {
            Ok(false)
        }
        fn move_to(&mut self, x: f64, y: f64) -> Result<(), String> {
            self.log.push(format!("move {x:.0},{y:.0}"));
            Ok(())
        }
        fn button(&mut self, b: Button, press: bool, _: f64, _: f64) -> Result<(), String> {
            self.log.push(format!("{b:?} {}", if press { "down" } else { "up" }));
            Ok(())
        }
        fn key(&mut self, name: &str, press: bool) -> Result<(), String> {
            self.log.push(format!("key {name} {press}"));
            Ok(())
        }
        fn type_text(&mut self, t: &str) -> Result<(), String> {
            self.log.push(format!("type {t}"));
            Ok(())
        }
        fn scroll(&mut self, _: f64, _: f64, _: i64, dy: i64) -> Result<(), String> {
            self.log.push(format!("scroll {dy}"));
            Ok(())
        }
        fn element_at(&mut self, _: f64, _: f64) -> Option<Elem> {
            self.at.clone()
        }
        fn focused(&mut self) -> Option<Elem> {
            self.focus.clone()
        }
        fn capture(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
            Err("no".into())
        }
        fn watch(&mut self, _: &mut dyn FnMut(arbiter::Event) -> bool) -> Result<(), String> {
            Ok(())
        }
    }

    fn fake(at: &str, focus: Option<Elem>) -> Fake {
        Fake { log: vec![], at: Some(Elem { role: "button".into(), name: at.into(), ..Default::default() }), focus }
    }

    #[test]
    fn risky_clicks_ask_first_and_run_once_confirmed() {
        let mut d = fake("Delete", None);
        let a = json!({ "action": "click", "x": 50, "y": 50, "img_w": 100, "img_h": 50 });
        let r = act(&mut d, &a);
        assert_eq!(r["needs_ok"], true);
        assert!(d.log.is_empty(), "nothing clicked before the person's OK");
        let mut ok = a.clone();
        ok["confirmed"] = json!(true);
        assert_eq!(act(&mut d, &ok)["ok"], true);
        assert_eq!(d.log, ["move 505,505", "Left down", "Left up"]);
    }

    #[test]
    fn password_fields_are_refused_and_takeover_pauses() {
        let pw = Elem { role: "password text".into(), name: "Password".into(), secure: true, ..Default::default() };
        let mut d = fake("OK", Some(pw));
        let r = act(&mut d, &json!({ "action": "type", "text": "hunter2" }));
        assert_eq!(r["refused"], true);
        assert!(d.log.is_empty());

        let dir = std::env::temp_dir().join(format!("vit-drive-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        write_ms(&dir.join("agent"), 1000);
        write_ms(&dir.join("user"), 2000);
        let mut d = fake("OK", None);
        let a = json!({ "action": "click", "x": 1, "y": 1, "img_w": 100, "img_h": 50, "state": dir.to_str().unwrap() });
        assert_eq!(act(&mut d, &a)["paused"], true);
        assert!(d.log.is_empty());
        write_ms(&dir.join("agent"), 3000); // the person let IT continue
        assert_eq!(act(&mut d, &a)["ok"], true);
        assert!(read_ms(&dir.join("agent")) > 3000, "the action moves the agent's time on");
        std::fs::write(dir.join("stop"), "1").unwrap();
        assert_eq!(act(&mut d, &a)["stopped"], true);
        std::fs::remove_dir_all(&dir).ok();
    }
}
