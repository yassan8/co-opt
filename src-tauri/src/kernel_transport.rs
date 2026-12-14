//! App-local transport for the synchronous, typed-array part of the Desktop API.
//! The registered scheme is handled by WebView2 / WKWebView, with no TCP listener.
//! Tauri commands remain the entry point for asynchronous batch calculations.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::HashMap,
    sync::{mpsc, OnceLock},
    time::{Duration, Instant},
};
use surface_origins::desktop::{Session, LIMIT};
use tauri::{
    http::{Request, Response},
    UriSchemeResponder,
};

struct Work {
    key: String,
    name: String,
    origin: String,
    input: Vec<u8>,
    reply: UriSchemeResponder,
}
type Queue = mpsc::SyncSender<Work>;

fn response(origin: &str, status: u16, data: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", origin)
        .header("Access-Control-Allow-Methods", "POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "content-type")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(data)
        .unwrap()
}

pub(super) fn allowed(origin: &str) -> bool {
    matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) || (cfg!(debug_assertions) && origin == "http://127.0.0.1:5176")
}

fn worker(rx: mpsc::Receiver<Work>) {
    // The calling context is sticky to a lane. There is no unbounded thread or
    // job creation on message receipt. Expire abandoned workers/windows.
    let mut sessions: HashMap<String, (Instant, Session)> = HashMap::new();
    loop {
        let msg = rx.recv_timeout(Duration::from_secs(60));
        sessions.retain(|_, (t, _)| t.elapsed() < Duration::from_secs(900));
        let work = match msg {
            Ok(w) => w,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        };
        if work.name == "close" {
            sessions.remove(&work.key);
            work.reply.respond(response(&work.origin, 200, vec![]));
            continue;
        }
        if !sessions.contains_key(&work.key) && sessions.len() >= 64 {
            if let Some(old) = sessions
                .iter()
                .min_by_key(|(_, s)| s.0)
                .map(|(k, _)| k.clone())
            {
                sessions.remove(&old);
            }
        }
        let (last, session) = sessions
            .entry(work.key)
            .or_insert_with(|| (Instant::now(), Session::default()));
        *last = Instant::now();
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            session.run(&work.name, &work.input)
        }));
        let (status, data) = match outcome {
            Ok(Ok(data)) => (200, STANDARD.encode(data).into_bytes()),
            Ok(Err(message)) => (422, message.into_bytes()),
            Err(_) => (500, b"Native calculation failed".to_vec()),
        };
        work.reply.respond(response(&work.origin, status, data));
    }
}

fn queues() -> &'static [Queue] {
    static LANES: OnceLock<Vec<Queue>> = OnceLock::new();
    LANES.get_or_init(|| {
        (0..4)
            .map(|i| {
                let (send, rx) = mpsc::sync_channel(16);
                std::thread::Builder::new()
                    .name(format!("coopt-kernel-{i}"))
                    .spawn(move || worker(rx))
                    .expect("kernel executor");
                send
            })
            .collect()
    })
}

pub fn receive(label: &str, request: Request<Vec<u8>>, reply: UriSchemeResponder) {
    let origin = request
        .headers()
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    if !allowed(&origin) {
        reply.respond(response("tauri://localhost", 403, Vec::new()));
        return;
    }
    if request.method() == "OPTIONS" {
        reply.respond(response(&origin, 204, Vec::new()));
        return;
    }
    let path = request.uri().path().trim_start_matches('/');
    let (id, name) = path.split_once('/').unwrap_or_default();
    if request.method() != "POST"
        || request.body().len() > LIMIT
        || id.len() != 32
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || name.is_empty()
        || name.len() > 100
    {
        reply.respond(response(&origin, 400, Vec::new()));
        return;
    }
    let lane = u8::from_str_radix(&id[..2], 16).unwrap() as usize % queues().len();
    let job = Work {
        key: format!("{label}:{id}"),
        name: name.to_owned(),
        origin,
        input: request.into_body(),
        reply,
    };
    if let Err(err) = queues()[lane].try_send(job) {
        let (mpsc::TrySendError::Full(work) | mpsc::TrySendError::Disconnected(work)) = err;
        work.reply.respond(response(
            &work.origin,
            503,
            b"Native calculation queue busy".to_vec(),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_app_origins_can_send_calculations() {
        assert!(allowed("http://tauri.localhost") && allowed("tauri://localhost"));
        for origin in [
            "",
            "null",
            "https://yassan8.github.io",
            "https://tauri.localhost.example.com",
            "file://",
        ] {
            assert!(!allowed(origin));
        }
    }
}
