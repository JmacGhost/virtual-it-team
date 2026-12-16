//! Linux (X11): XTest input, XInput2 raw events for the watcher, a root window screenshot, and AT-SPI
//! for the element under a click and the focused field. Ported from Freefall's Linux client
//! (clients/linux/src/x11.rs, keysyms.rs, monitor.rs, atspi.rs and atspi_dbus.rs, MIT licence, see
//! THIRD-PARTY-NOTICES.md). Wayland sessions are refused with a clear message: a Wayland client can't
//! post input to other apps without the RemoteDesktop portal, which isn't supported yet.

use std::time::{Duration, Instant};

use x11rb::connection::{Connection, RequestConnection};
use x11rb::wrapper::ConnectionExt as _;
use x11rb::protocol::Event;
use x11rb::protocol::xinput::{self, ConnectionExt as _};
use x11rb::protocol::xproto::{self, ConnectionExt as _, ImageFormat};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;
use zbus::blocking::Connection as Bus;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

use crate::arbiter::{Event as UserEvent, Kind};
use crate::{Button, Desk, Elem};

fn e<E: std::fmt::Display>(err: E) -> String {
    format!("x11: {err}")
}

// ------------------------------------------------------------------ key names (Freefall keysyms.rs)

const NAMED: &[(&str, u32)] = &[
    ("delete", 0xff08),
    ("backspace", 0xff08),
    ("tab", 0xff09),
    ("return", 0xff0d),
    ("enter", 0xff0d),
    ("escape", 0xff1b),
    ("esc", 0xff1b),
    ("forwarddelete", 0xffff),
    ("home", 0xff50),
    ("left", 0xff51),
    ("up", 0xff52),
    ("right", 0xff53),
    ("down", 0xff54),
    ("pageup", 0xff55),
    ("pagedown", 0xff56),
    ("end", 0xff57),
    ("insert", 0xff63),
    ("space", 0x0020),
    ("capslock", 0xffe5),
    ("shift", 0xffe1),
    ("control", 0xffe3),
    ("ctrl", 0xffe3),
    ("option", 0xffe9),
    ("alt", 0xffe9),
    ("cmd", 0xffeb),
    ("win", 0xffeb),
    ("super", 0xffeb),
];
const ESCAPE: u32 = 0xff1b;
const SHIFT: u32 = 0xffe1;
/// Modifier keysyms: input must not start while the person holds one.
const MODIFIERS: [u32; 8] = [0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe9, 0xffea, 0xffeb, 0xffec];

/// A keysym for one character: Latin-1 maps to itself, the rest of Unicode to 0x0100_0000 + code point.
pub fn char_keysym(c: char) -> Option<u32> {
    let cp = c as u32;
    match c {
        '\n' => Some(0xff0d),
        '\t' => Some(0xff09),
        _ if c.is_control() => None,
        _ if (0x20..=0x7e).contains(&cp) || (0xa0..=0xff).contains(&cp) => Some(cp),
        _ => Some(0x0100_0000 + cp),
    }
}

pub fn keysym(key: &str) -> Result<u32, String> {
    let k = crate::gate::canon(key);
    let k = if k == "delete" && key.eq_ignore_ascii_case("backspace") { "delete".to_string() } else { k };
    if let Some((_, sym)) = NAMED.iter().find(|(n, _)| *n == k) {
        return Ok(*sym);
    }
    if let Some(n) = k.strip_prefix('f').and_then(|n| n.parse::<u32>().ok())
        && (1..=12).contains(&n)
    {
        return Ok(0xffbe + n - 1);
    }
    let mut chars = k.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) => char_keysym(c).ok_or(format!("unsupported key: {key}")),
        _ => Err(format!("unsupported key: {key}")),
    }
}

// ------------------------------------------------------------------ X11

pub struct X11Desk {
    conn: RustConnection,
    root: u32,
    width: u16,
    height: u16,
    atspi: Option<Atspi>,
}

impl X11Desk {
    pub fn connect() -> Result<X11Desk, String> {
        if std::env::var("DISPLAY").map(|d| d.is_empty()).unwrap_or(true) {
            return Err(if std::env::var("WAYLAND_DISPLAY").is_ok() {
                "This computer runs a Wayland session: remote control works on X11 sessions only for now (pick \"Ubuntu on Xorg\" or similar at sign-in)".into()
            } else {
                "No display: nobody is signed in to a desktop".into()
            });
        }
        let (conn, screen) = x11rb::connect(None).map_err(e)?;
        let s = &conn.setup().roots[screen];
        let (root, width, height) = (s.root, s.width_in_pixels, s.height_in_pixels);
        Ok(X11Desk { conn, root, width, height, atspi: None })
    }

    fn keyboard_map(&self) -> Result<(u8, u8, Vec<u32>), String> {
        let s = self.conn.setup();
        let (min, max) = (s.min_keycode, s.max_keycode);
        let r = self.conn.get_keyboard_mapping(min, max - min + 1).map_err(e)?.reply().map_err(e)?;
        Ok((min, r.keysyms_per_keycode, r.keysyms))
    }

    /// Keycodes whose first two columns hold `keysym`, with whether Shift is needed.
    fn keycodes_for(&self, keysym: u32) -> Result<Vec<(u8, bool)>, String> {
        let (min, per, syms) = self.keyboard_map()?;
        let per = per.max(1) as usize;
        let mut out = Vec::new();
        for (i, chunk) in syms.chunks(per).enumerate() {
            if chunk.first() == Some(&keysym) {
                out.push((min + i as u8, false));
            } else if chunk.get(1) == Some(&keysym) {
                out.push((min + i as u8, true));
            }
        }
        Ok(out)
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<(), String> {
        self.conn.xtest_fake_input(kind, detail, 0, self.root, x, y, 0).map_err(e)?;
        self.conn.flush().map_err(e)
    }

    fn keysym_press(&self, keysym: u32, press: bool) -> Result<(), String> {
        let kind = if press { xproto::KEY_PRESS_EVENT } else { xproto::KEY_RELEASE_EVENT };
        if let Some((code, shift)) = self.keycodes_for(keysym)?.into_iter().min_by_key(|(_, s)| *s) {
            let shift_code = if shift { self.keycodes_for(SHIFT)?.first().map(|(c, _)| *c) } else { None };
            if let (Some(s), true) = (shift_code, press) {
                self.fake(xproto::KEY_PRESS_EVENT, s, 0, 0)?;
            }
            self.fake(kind, code, 0, 0)?;
            if let (Some(s), false) = (shift_code, press) {
                self.fake(xproto::KEY_RELEASE_EVENT, s, 0, 0)?;
            }
            return Ok(());
        }
        // Not on the keyboard: borrow an unused keycode for this keysym, as xdotool does, and give it back.
        let (min, per, syms) = self.keyboard_map()?;
        let per_n = per.max(1) as usize;
        let spare = syms
            .chunks(per_n)
            .enumerate()
            .rev()
            .find(|(_, c)| c.iter().all(|s| *s == 0))
            .map(|(i, _)| min + i as u8)
            .ok_or("no free keycode for this character")?;
        let set = |sym: u32| -> Result<(), String> {
            self.conn.change_keyboard_mapping(1, spare, per, &vec![sym; per_n]).map_err(e)?.check().map_err(e)
        };
        if press {
            set(keysym)?;
            self.conn.sync().map_err(e)?;
            self.fake(kind, spare, 0, 0)?;
        } else {
            self.fake(kind, spare, 0, 0)?;
            self.conn.sync().map_err(e)?;
            std::thread::sleep(Duration::from_millis(10));
            set(0)?;
        }
        Ok(())
    }

    fn text_prop(&self, w: u32, name: &[u8]) -> Option<String> {
        let atom = self.conn.intern_atom(true, name).ok()?.reply().ok()?.atom;
        if atom == x11rb::NONE {
            return None;
        }
        let r = self.conn.get_property(false, w, atom, xproto::AtomEnum::ANY, 0, 1024).ok()?.reply().ok()?;
        (!r.value.is_empty()).then(|| String::from_utf8_lossy(&r.value).into_owned())
    }

    /// The application window under a screen point: its title and its top left corner on screen.
    fn window_at(&self, x: i16, y: i16) -> Option<(String, i32, i32)> {
        let top = self.conn.translate_coordinates(self.root, self.root, x, y).ok()?.reply().ok()?.child;
        if top == x11rb::NONE {
            return None;
        }
        // the window manager's frame holds the app's own window: look two levels down for a title
        let mut todo = vec![(top, 0)];
        while let Some((w, depth)) = todo.pop() {
            if let Some(title) = self.text_prop(w, b"_NET_WM_NAME").or_else(|| self.text_prop(w, b"WM_NAME")) {
                let o = self.conn.translate_coordinates(w, self.root, 0, 0).ok()?.reply().ok()?;
                return Some((title, o.dst_x as i32, o.dst_y as i32));
            }
            if depth < 2 {
                for c in self.conn.query_tree(w).ok()?.reply().ok()?.children {
                    todo.push((c, depth + 1));
                }
            }
        }
        None
    }

    fn atspi(&mut self) -> Option<&mut Atspi> {
        if self.atspi.is_none() {
            self.atspi = Atspi::connect().ok();
        }
        self.atspi.as_mut()
    }
}

fn button_no(b: Button) -> u8 {
    match b {
        Button::Left => 1,
        Button::Middle => 2,
        Button::Right => 3,
    }
}

impl Desk for X11Desk {
    const OS: &'static str = "linux";

    fn screen(&mut self) -> Result<[f64; 4], String> {
        Ok([0.0, 0.0, self.width as f64, self.height as f64])
    }

    fn user_holds_modifier(&mut self) -> Result<bool, String> {
        let keys = self.conn.query_keymap().map_err(e)?.reply().map_err(e)?.keys;
        for sym in MODIFIERS {
            for (code, _) in self.keycodes_for(sym)? {
                if keys[(code / 8) as usize] & (1 << (code % 8)) != 0 {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.fake(xproto::MOTION_NOTIFY_EVENT, 0, x.floor() as i16, y.floor() as i16)
    }

    fn button(&mut self, b: Button, press: bool, _: f64, _: f64) -> Result<(), String> {
        let kind = if press { xproto::BUTTON_PRESS_EVENT } else { xproto::BUTTON_RELEASE_EVENT };
        self.fake(kind, button_no(b), 0, 0)
    }

    fn key(&mut self, name: &str, press: bool) -> Result<(), String> {
        self.keysym_press(keysym(name)?, press)
    }

    fn type_text(&mut self, text: &str) -> Result<(), String> {
        for c in text.replace("\r\n", "\n").chars() {
            let Some(sym) = char_keysym(c) else { continue };
            self.keysym_press(sym, true)?;
            self.keysym_press(sym, false)?;
            std::thread::sleep(Duration::from_millis(8));
        }
        Ok(())
    }

    fn scroll(&mut self, _: f64, _: f64, dx: i64, dy: i64) -> Result<(), String> {
        for (b, n) in [(if dy < 0 { 4 } else { 5 }, dy.unsigned_abs()), (if dx < 0 { 6 } else { 7 }, dx.unsigned_abs())] {
            for _ in 0..n {
                self.fake(xproto::BUTTON_PRESS_EVENT, b, 0, 0)?;
                self.fake(xproto::BUTTON_RELEASE_EVENT, b, 0, 0)?;
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        Ok(())
    }

    fn element_at(&mut self, x: f64, y: f64) -> Option<Elem> {
        let win = self.window_at(x as i16, y as i16);
        self.atspi()?.at_point(x as i32, y as i32, win)
    }

    fn focused(&mut self) -> Option<Elem> {
        self.atspi()?.focused()
    }

    fn capture(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
        let (w, h) = (self.width, self.height);
        let r = self.conn.get_image(ImageFormat::Z_PIXMAP, self.root, 0, 0, w, h, !0).map_err(e)?.reply().map_err(e)?;
        let setup = self.conn.setup();
        let fmt = setup
            .pixmap_formats
            .iter()
            .find(|f| f.depth == r.depth)
            .ok_or("unknown pixel format")?;
        let bpp = fmt.bits_per_pixel as usize;
        if bpp != 32 && bpp != 24 {
            return Err(format!("unsupported pixel size: {bpp} bits"));
        }
        let bytes = bpp / 8;
        let pad = fmt.scanline_pad as usize;
        let stride = (w as usize * bpp).div_ceil(pad) * pad / 8;
        let visual = setup
            .roots
            .iter()
            .flat_map(|s| s.allowed_depths.iter())
            .flat_map(|d| d.visuals.iter())
            .find(|v| v.visual_id == r.visual)
            .ok_or("unknown visual")?;
        let lsb = setup.image_byte_order == xproto::ImageOrder::LSB_FIRST;
        let chan = |v: u32, mask: u32| -> u8 {
            if mask == 0 {
                return 0;
            }
            let shift = mask.trailing_zeros();
            let bits = (mask >> shift).count_ones();
            let c = (v & mask) >> shift;
            if bits >= 8 { (c >> (bits - 8)) as u8 } else { ((c * 255) / ((1 << bits) - 1)) as u8 }
        };
        let mut out = Vec::with_capacity(w as usize * h as usize * 3);
        for row in 0..h as usize {
            let line = r.data.get(row * stride..row * stride + w as usize * bytes).ok_or("short image")?;
            for px in line.chunks_exact(bytes) {
                let mut v = 0u32;
                for (i, b) in px.iter().enumerate() {
                    v |= (*b as u32) << if lsb { 8 * i } else { 8 * (bytes - 1 - i) };
                }
                out.extend_from_slice(&[chan(v, visual.red_mask), chan(v, visual.green_mask), chan(v, visual.blue_mask)]);
            }
        }
        Ok((out, w as u32, h as u32))
    }

    fn watch(&mut self, f: &mut dyn FnMut(UserEvent) -> bool) -> Result<(), String> {
        self.conn.extension_information(xinput::X11_EXTENSION_NAME).map_err(e)?.ok_or("the X server lacks XInput")?;
        let v = self.conn.xinput_xi_query_version(2, 2).map_err(e)?.reply().map_err(e)?;
        if v.major_version < 2 {
            return Err("the X server lacks XInput 2".into());
        }
        let escape: Vec<u32> = self.keycodes_for(ESCAPE)?.into_iter().map(|(c, _)| c as u32).collect();
        let devices = self.conn.xinput_xi_query_device(0u16).map_err(e)?.reply().map_err(e)?.infos;
        // the agent's input comes from the XTest devices ("Virtual core XTEST pointer/keyboard")
        let xtest: Vec<u16> = devices
            .iter()
            .filter(|d| String::from_utf8_lossy(&d.name).contains("XTEST"))
            .map(|d| d.deviceid)
            .collect();
        let mask = xinput::XIEventMask::RAW_KEY_PRESS
            | xinput::XIEventMask::RAW_KEY_RELEASE
            | xinput::XIEventMask::RAW_BUTTON_PRESS
            | xinput::XIEventMask::RAW_BUTTON_RELEASE
            | xinput::XIEventMask::RAW_MOTION;
        self.conn
            .xinput_xi_select_events(self.root, &[xinput::EventMask { deviceid: 1, mask: vec![mask] }])
            .map_err(e)?
            .check()
            .map_err(e)?;
        let start = Instant::now();
        loop {
            let event = self.conn.wait_for_event().map_err(e)?;
            let t = start.elapsed().as_secs_f64();
            let (kind, detail, source) = match event {
                Event::XinputRawKeyPress(r) | Event::XinputRawKeyRelease(r) => (r.event_type, r.detail, r.sourceid),
                Event::XinputRawButtonPress(r) | Event::XinputRawButtonRelease(r) | Event::XinputRawMotion(r) => (r.event_type, r.detail, r.sourceid),
                _ => continue,
            };
            let kind = match kind {
                13 => Kind::KeyDown { escape: escape.contains(&detail) },
                14 => Kind::KeyUp,
                15 if (4..=7).contains(&detail) => Kind::Scroll,
                15 => Kind::MouseDown,
                16 if (4..=7).contains(&detail) => continue,
                16 => Kind::MouseUp,
                17 => Kind::Move,
                _ => continue,
            };
            let ev = UserEvent { kind, ours: xtest.contains(&source), t, x: None, y: None };
            if !f(ev) {
                return Ok(());
            }
        }
    }
}

// ------------------------------------------------------------------ AT-SPI (Freefall atspi_dbus.rs)

const REGISTRY: &str = "org.a11y.atspi.Registry";
const ROOT: &str = "/org/a11y/atspi/accessible/root";
const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const COMPONENT: &str = "org.a11y.atspi.Component";
const NULL_PATH: &str = "/org/a11y/atspi/null";
/// ATSPI_COORD_TYPE_SCREEN
const COORD_SCREEN: u32 = 0;
/// ATSPI_COORD_TYPE_WINDOW
const COORD_WINDOW: u32 = 1;
/// ATSPI_ROLE_PASSWORD_TEXT: checked by number as well as name, so a translated role name can't hide one.
const ROLE_PASSWORD_TEXT: u32 = 40;
const STATE_ACTIVE: u32 = 1;
const STATE_FOCUSED: u32 = 12;
const STATE_SHOWING: u32 = 25;

fn has_state(states: &[u32], bit: u32) -> bool {
    states.get((bit / 32) as usize).is_some_and(|w| w & (1 << (bit % 32)) != 0)
}

#[derive(Clone)]
struct Obj {
    bus: String,
    path: String,
}

struct Atspi {
    conn: Bus,
}

impl Atspi {
    fn connect() -> Result<Atspi, String> {
        let session = Bus::session().map_err(|e| e.to_string())?;
        // org.a11y.Status.IsEnabled = true: GTK4 and Qt only expose their trees once an assistive technology is announced
        let _ = session.call_method(
            Some("org.a11y.Bus"),
            "/org/a11y/bus",
            Some("org.freedesktop.DBus.Properties"),
            "Set",
            &("org.a11y.Status", "IsEnabled", Value::from(true)),
        );
        let address: String = session
            .call_method(Some("org.a11y.Bus"), "/org/a11y/bus", Some("org.a11y.Bus"), "GetAddress", &())
            .map_err(|e| e.to_string())?
            .body()
            .deserialize()
            .map_err(|e| e.to_string())?;
        let conn = zbus::blocking::connection::Builder::address(address.as_str())
            .map_err(|e| e.to_string())?
            .method_timeout(Duration::from_millis(1500))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Atspi { conn })
    }

    fn call<B, R>(&self, o: &Obj, iface: &str, method: &str, body: &B) -> Option<R>
    where
        B: serde::Serialize + zbus::zvariant::DynamicType,
        R: serde::de::DeserializeOwned + zbus::zvariant::Type,
    {
        self.conn.call_method(Some(o.bus.as_str()), o.path.as_str(), Some(iface), method, body).ok()?.body().deserialize::<R>().ok()
    }

    fn name(&self, o: &Obj) -> String {
        self.call::<_, OwnedValue>(o, "org.freedesktop.DBus.Properties", "Get", &(ACCESSIBLE, "Name"))
            .and_then(|v| String::try_from(v).ok())
            .unwrap_or_default()
    }

    fn states(&self, o: &Obj) -> Vec<u32> {
        self.call(o, ACCESSIBLE, "GetState", &()).unwrap_or_default()
    }

    fn children(&self, o: &Obj) -> Vec<Obj> {
        self.call::<_, Vec<(String, OwnedObjectPath)>>(o, ACCESSIBLE, "GetChildren", &())
            .unwrap_or_default()
            .into_iter()
            .map(|(bus, path)| Obj { bus, path: path.as_str().to_string() })
            .collect()
    }

    fn role(&self, o: &Obj) -> (u32, String) {
        (self.call(o, ACCESSIBLE, "GetRole", &()).unwrap_or(0), self.call(o, ACCESSIBLE, "GetRoleName", &()).unwrap_or_default())
    }

    fn parent(&self, o: &Obj) -> Option<Obj> {
        let v: OwnedValue = self.call(o, "org.freedesktop.DBus.Properties", "Get", &(ACCESSIBLE, "Parent"))?;
        let (bus, path): (String, OwnedObjectPath) = v.try_into().ok()?;
        (path.as_str() != NULL_PATH).then(|| Obj { bus, path: path.as_str().to_string() })
    }

    fn elem(&self, o: &Obj, context: &str) -> Elem {
        let (role, role_name) = self.role(o);
        let is_pw = |r: u32, n: &str| r == ROLE_PASSWORD_TEXT || n == "password text";
        // GTK 4's password entry puts a plain text box inside the password field: check a few parents too
        let mut secure = is_pw(role, &role_name);
        let mut cur = o.clone();
        for _ in 0..3 {
            if secure {
                break;
            }
            let Some(p) = self.parent(&cur) else { break };
            let (r, n) = self.role(&p);
            secure = is_pw(r, &n);
            cur = p;
        }
        Elem { secure, role: role_name, name: self.name(o), context: context.to_string() }
    }

    /// A field the toolkit doesn't flag as a password field, but whose label says so (the label just
    /// before it, as in "Password: [____]") or whose text shows only dots.
    fn looks_like_password(&self, o: &Obj, name: &str) -> bool {
        if crate::gate::password_hint(name) {
            return true;
        }
        let shown: String = self.call(o, "org.a11y.atspi.Text", "GetText", &(0i32, 64i32)).unwrap_or_default();
        if crate::gate::password_hint(&shown) && !shown.chars().any(char::is_alphanumeric) {
            return true;
        }
        let Some(p) = self.parent(o) else { return false };
        let kids = self.children(&p);
        let Some(i) = kids.iter().position(|k| k.bus == o.bus && k.path == o.path) else { return false };
        kids[i.saturating_sub(2)..i].iter().any(|k| crate::gate::password_hint(&self.name(k)))
    }

    /// The showing top-level windows of every app, the active one first.
    fn windows(&self) -> Vec<(Obj, bool)> {
        let root = Obj { bus: REGISTRY.into(), path: ROOT.into() };
        let mut out = Vec::new();
        for app in self.children(&root) {
            for w in self.children(&app) {
                let s = self.states(&w);
                if has_state(&s, STATE_SHOWING) {
                    out.push((w, has_state(&s, STATE_ACTIVE)));
                }
            }
        }
        out.sort_by_key(|(_, active)| !active);
        out
    }

    fn extents_in(&self, o: &Obj, coord: u32) -> Option<(i32, i32, i32, i32)> {
        self.call(o, COMPONENT, "GetExtents", &(coord,))
    }

    /// The element under a screen point. `win` is the X11 window there (title, screen origin): elements
    /// are matched by their position inside it, which GTK 4 reports correctly (its screen positions are
    /// all 0, 0 on X11). Without it, screen positions are used.
    fn at_point(&self, x: i32, y: i32, win: Option<(String, i32, i32)>) -> Option<Elem> {
        let windows = self.windows();
        let pick = match &win {
            Some((title, _, _)) => windows.iter().find(|(w, _)| &self.name(w) == title).map(|(w, _)| w.clone()),
            None => None,
        }
        .or_else(|| {
            windows
                .iter()
                .find(|(w, _)| self.extents_in(w, COORD_SCREEN).is_some_and(|(wx, wy, ww, wh)| x >= wx && y >= wy && x < wx + ww && y < wy + wh))
                .map(|(w, _)| w.clone())
        })?;
        let title = self.name(&pick);
        let (coord, px, py) = match &win {
            Some((t, ox, oy)) if *t == title => (COORD_WINDOW, x - ox, y - oy),
            _ => (COORD_SCREEN, x, y),
        };
        // the smallest named element whose box holds the point (a bounded walk)
        let deadline = Instant::now() + Duration::from_millis(1500);
        let mut best: Option<(i64, Obj)> = None;
        let mut stack = vec![(pick.clone(), true)];
        let mut seen = 0;
        while let Some((o, top)) = stack.pop() {
            seen += 1;
            if seen > 3000 || Instant::now() > deadline {
                break;
            }
            if !top {
                let Some((ex, ey, ew, eh)) = self.extents_in(&o, coord) else { continue };
                if !(px >= ex && py >= ey && px < ex + ew && py < ey + eh) {
                    continue;
                }
                let area = ew as i64 * eh as i64;
                let e = self.elem(&o, "");
                if (!e.name.is_empty() || e.secure) && best.as_ref().is_none_or(|(a, _)| area <= *a) {
                    best = Some((area, o.clone()));
                }
            }
            stack.extend(self.children(&o).into_iter().map(|c| (c, false)));
        }
        Some(best.map(|(_, o)| self.elem(&o, &title)).unwrap_or_else(|| Elem { context: title.clone(), ..Default::default() }))
    }

    /// The focused element: in the active window, else in any showing window (no window manager,
    /// or one that doesn't report "active"). A bounded walk.
    fn focused(&self) -> Option<Elem> {
        let deadline = Instant::now() + Duration::from_millis(2000);
        for (w, _) in self.windows() {
            let title = self.name(&w);
            let mut stack = vec![w];
            let mut seen = 0;
            while let Some(o) = stack.pop() {
                seen += 1;
                if seen > 3000 || Instant::now() > deadline {
                    break;
                }
                let s = self.states(&o);
                if has_state(&s, STATE_FOCUSED) {
                    let mut e = self.elem(&o, &title);
                    if !e.secure {
                        e.secure = self.looks_like_password(&o, &e.name);
                    }
                    return Some(e);
                }
                if has_state(&s, STATE_SHOWING) || seen == 1 {
                    stack.extend(self.children(&o));
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_names_and_characters() {
        assert_eq!(keysym("Return"), Ok(0xff0d));
        assert_eq!(keysym("enter"), Ok(0xff0d));
        assert_eq!(keysym("ctrl"), Ok(0xffe3));
        assert_eq!(keysym("f12"), Ok(0xffc9));
        assert_eq!(keysym("a"), Ok(0x61));
        assert!(keysym("hyper").is_err());
        assert_eq!(char_keysym('é'), Some(0xe9));
        assert_eq!(char_keysym('€'), Some(0x0100_20ac));
        assert!(has_state(&[1 << 12, 0], STATE_FOCUSED));
        assert!(has_state(&[0, 0], STATE_SHOWING) == false);
    }
}
