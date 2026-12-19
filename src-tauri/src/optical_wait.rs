//! Waiting policy for the single Windows optical request thread.
//! A missing heartbeat (closed or stalled renderer) must never pin a core.
use std::time::{Duration, Instant};

const SHORT_GAP: Duration = Duration::from_micros(850);
const WATCHDOG: Duration = Duration::from_secs(2);

pub(crate) struct WaitPolicy {
    last_request: Instant,
    last_signal: Instant,
    signal: u32,
    pub(crate) expired: bool,
}

impl WaitPolicy {
    pub(crate) fn new(now: Instant) -> Self {
        Self {
            last_request: now,
            last_signal: now,
            signal: 0,
            expired: false,
        }
    }

    pub(crate) fn completed(&mut self, now: Instant) {
        self.last_request = now;
    }

    // Only the WebView can renew the lease. Repeated unrelated packets
    // from a surviving window must not keep a discarded frame's lease.
    pub(crate) fn spin(&mut self, now: Instant, signal: u32) -> bool {
        if self.signal != signal {
            self.last_signal = now;
            self.signal = signal;
            self.expired = false;
        }
        if signal != 0 {
            self.expired = now.duration_since(self.last_signal) >= WATCHDOG;
            if !self.expired {
                return true;
            }
        }
        now.duration_since(self.last_request) < SHORT_GAP
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_short_wait_and_releases_immediately() {
        let t = Instant::now();
        let mut w = WaitPolicy::new(t);
        assert!(w.spin(t + Duration::from_micros(849), 0));
        assert!(!w.spin(t + Duration::from_micros(850), 0));
        assert!(w.spin(t + Duration::from_millis(3), 1));
        assert!(w.spin(t + Duration::from_millis(500), 1));
        assert!(!w.spin(t + Duration::from_millis(501), 0));
        w.completed(t + Duration::from_millis(700));
        assert!(w.spin(t + Duration::from_millis(700), 0));
        assert!(!w.spin(t + Duration::from_millis(701), 0));
    }

    #[test]
    fn requires_heartbeat_and_recovers_on_the_next_signal() {
        let t = Instant::now();
        let mut w = WaitPolicy::new(t);
        for i in 1..=8 {
            assert!(w.spin(t + Duration::from_secs(i), i as u32));
        }
        w.completed(t + Duration::from_secs(9));
        assert!(!w.spin(t + Duration::from_secs(10), 8));
        assert!(w.expired);
        assert!(!w.spin(t + Duration::from_secs(11), 8));
        assert!(w.spin(t + Duration::from_secs(12), 9));
        assert!(!w.expired);
        assert!(!w.spin(t + Duration::from_secs(12), 0));
    }
}
