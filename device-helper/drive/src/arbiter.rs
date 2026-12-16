//! What the person's own input means while IT support has control. Ported from Freefall's
//! InputArbiter (app/Sources/FreefallCore/Safety.swift, MIT licence, see THIRD-PARTY-NOTICES.md):
//! - the agent's own events (tagged) are ignored;
//! - Esc twice within a second stops control altogether;
//! - any other key, click, scroll or drag by the person pauses the agent;
//! - plain pointer motion pauses only past 3 motion events within 0.25 s, so a bumped mouse or
//!   trackpad doesn't. The assistive setting (head pointers, joysticks) also needs 48 points of travel.

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    KeyDown { escape: bool },
    KeyUp,
    MouseDown,
    MouseUp,
    Scroll,
    Drag,
    Move,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Event {
    pub kind: Kind,
    /// true for the agent's own input (a tag on the event, or the XTest device on X11)
    pub ours: bool,
    /// seconds, any steady clock
    pub t: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Ignore,
    Pause,
    Stop,
}

pub struct Arbiter {
    move_threshold: usize,
    move_window: f64,
    min_travel: f64,
    moves: Vec<(f64, Option<f64>, Option<f64>)>,
    last_escape: Option<f64>,
}

impl Arbiter {
    pub fn new(assistive: bool) -> Arbiter {
        Arbiter {
            move_threshold: 3,
            move_window: if assistive { 0.5 } else { 0.25 },
            min_travel: if assistive { 48.0 } else { 0.0 },
            moves: Vec::new(),
            last_escape: None,
        }
    }

    pub fn observe(&mut self, e: Event) -> Decision {
        if e.ours {
            return Decision::Ignore;
        }
        match e.kind {
            Kind::KeyDown { escape: true } => {
                if self.last_escape.is_some_and(|t| e.t - t <= 1.0) {
                    self.last_escape = None;
                    return Decision::Stop;
                }
                self.last_escape = Some(e.t);
                Decision::Pause
            }
            Kind::KeyDown { .. } | Kind::MouseDown | Kind::Scroll | Kind::Drag => Decision::Pause,
            Kind::KeyUp | Kind::MouseUp => Decision::Ignore,
            Kind::Move => {
                let window = self.move_window;
                self.moves.retain(|m| e.t - m.0 <= window);
                self.moves.push((e.t, e.x, e.y));
                if self.moves.len() < self.move_threshold {
                    return Decision::Ignore;
                }
                if self.min_travel > 0.0
                    && let (Some(ax), Some(ay), Some(bx), Some(by)) = (self.moves[0].1, self.moves[0].2, e.x, e.y)
                {
                    return if (bx - ax).hypot(by - ay) >= self.min_travel { Decision::Pause } else { Decision::Ignore };
                }
                Decision::Pause
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ev(kind: Kind, t: f64) -> Event {
        Event { kind, ours: false, t, x: Some(t * 1000.0), y: Some(0.0) }
    }

    #[test]
    fn the_persons_input_pauses_and_esc_twice_stops() {
        let mut a = Arbiter::new(false);
        assert_eq!(a.observe(Event { ours: true, ..ev(Kind::MouseDown, 0.0) }), Decision::Ignore, "the agent's own click");
        assert_eq!(a.observe(ev(Kind::MouseDown, 0.1)), Decision::Pause);
        assert_eq!(a.observe(ev(Kind::KeyDown { escape: false }, 0.2)), Decision::Pause);
        assert_eq!(a.observe(ev(Kind::KeyDown { escape: true }, 1.0)), Decision::Pause);
        assert_eq!(a.observe(ev(Kind::KeyDown { escape: true }, 1.5)), Decision::Stop);
        assert_eq!(a.observe(ev(Kind::KeyDown { escape: true }, 5.0)), Decision::Pause, "two Escs far apart only pause");
    }

    #[test]
    fn a_bumped_mouse_does_not_pause_a_real_move_does() {
        let mut a = Arbiter::new(false);
        assert_eq!(a.observe(ev(Kind::Move, 0.0)), Decision::Ignore);
        assert_eq!(a.observe(ev(Kind::Move, 0.5)), Decision::Ignore);
        assert_eq!(a.observe(ev(Kind::Move, 1.0)), Decision::Ignore);
        assert_eq!(a.observe(ev(Kind::Move, 2.0)), Decision::Ignore);
        assert_eq!(a.observe(ev(Kind::Move, 2.05)), Decision::Ignore);
        assert_eq!(a.observe(ev(Kind::Move, 2.1)), Decision::Pause);
        let mut slow = Arbiter::new(true);
        for i in 0..6 {
            let e = Event { kind: Kind::Move, ours: false, t: i as f64 * 0.05, x: Some(i as f64), y: Some(0.0) };
            assert_eq!(slow.observe(e), Decision::Ignore, "assistive: drift in place is ignored");
        }
    }
}
