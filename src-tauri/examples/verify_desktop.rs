//! Launch the production WebView in a private test profile. This executable is
//! never bundled with the product and adds no test command to its IPC surface.
use std::{io::Write, time::Duration};
use tauri::Listener;

// Optional edit/test loop for the verification executable. The production app
// always uses its embedded assets. Restrict reads to the built local site.
struct BuiltSite(std::path::PathBuf);
impl tauri::Assets<tauri::Wry> for BuiltSite {
    fn get(&self, key: &tauri::utils::assets::AssetKey) -> Option<std::borrow::Cow<'_, [u8]>> {
        let rel = key.as_ref().trim_start_matches('/');
        let file = self.0.join(rel).canonicalize().ok()?;
        if !file.starts_with(&self.0) || !file.is_file() {
            return None;
        }
        std::fs::read(file).ok().map(std::borrow::Cow::Owned)
    }
    fn iter(&self) -> Box<tauri::utils::assets::AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(
        &self,
        _key: &tauri::utils::assets::AssetKey,
    ) -> Box<dyn Iterator<Item = tauri::utils::assets::CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

fn main() {
    let mut context = tauri::generate_context!();
    if std::env::var("COOPT_VERIFY_LOCAL_SITE").as_deref() == Ok("1") {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../dist-desktop")
            .canonicalize()
            .expect("build Desktop site");
        context.set_assets(Box::new(BuiltSite(base)));
    }
    context.config_mut().identifier = "com.coopt.verification".to_owned();
    for window in &mut context.config_mut().app.windows {
        window.visible = false;
        window.focus = false;
        // WKWebView can suspend invisible pages before ES modules are evaluated.
        window.background_throttling =
            Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    let script = if std::env::var("COOPT_VERIFY_GPU").as_deref() == Ok("1") {
        "../.tmp/desktop-verification/windows-gpu.js"
    } else {
        "../.tmp/desktop-verification/probe.js"
    };
    let probe = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(script),
    )
    .expect("run npm run verify:desktop to generate the probe");

    co_opt_pro_lib::desktop_builder()
        // Only public fixture frames from a separate offline WASM session.
        // Neither this scheme nor the probe exists in a product build.
        .register_uri_scheme_protocol("cooptref", |_, request| {
            let frame = request
                .uri()
                .path()
                .trim_start_matches('/')
                .parse::<u32>()
                .ok()
                .filter(|i| *i < 81)
                .and_then(|i| {
                    std::fs::read(
                        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                            .join(format!("../.tmp/desktop-verification/psf-{i}.json")),
                    )
                    .ok()
                });
            tauri::http::Response::builder()
                .status(if frame.is_some() { 200 } else { 404 })
                .header("Access-Control-Allow-Origin", "*")
                .header("Content-Type", "application/json")
                .header("Cache-Control", "no-store")
                .body(frame.unwrap_or_default())
                .unwrap()
        })
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("verification")
                .js_init_script(probe)
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            app.listen("coopt-verification-step", |event| {
                eprintln!("Desktop check {}", event.payload());
            });
            app.once("coopt-verified", move |event| {
                println!("COOPT_DESKTOP_RESULT={}", event.payload());
                std::io::stdout().flush().expect("write result");
                // WebView2 must receive its normal window-close event before
                // the UI thread exits. Exiting from the IPC callback can leave
                // Chromium windows alive when it unregisters its window class.
                #[cfg(windows)]
                {
                    use tauri::Manager;
                    handle
                        .get_webview_window("main")
                        .expect("test window")
                        .close()
                        .expect("close desktop verification window");
                }
                #[cfg(not(windows))]
                handle.exit(0);
            });
            std::thread::spawn(|| {
                let full = std::env::var("COOPT_DESKTOP_OPT_FULL").as_deref() == Ok("1");
                let budget = if full { 620 } else { 420 };
                // WKWebView has no WebView2 shared memory slot. Leave headroom for
                // per-kernel round trips on public Apple Silicon runners.
                let extra = if cfg!(target_os = "macos") { 300 } else { 0 };
                std::thread::sleep(Duration::from_secs(budget + extra));
                eprintln!("Desktop verification timed out");
                std::process::exit(1);
            });
            Ok(())
        })
        .run(context)
        .expect("start desktop application");
}
