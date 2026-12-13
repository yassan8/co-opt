//! Launch the production WebView in a private test profile. This executable is
//! never bundled with the product and adds no test command to its IPC surface.
use std::{io::Write, time::Duration};
use tauri::Listener;

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.coopt.verification".to_owned();
    for window in &mut context.config_mut().app.windows {
        window.visible = false;
        window.focus = false;
        // WKWebView can suspend invisible pages before ES modules are evaluated.
        window.background_throttling =
            Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    let probe = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.tmp/desktop-verification/probe.js"),
    )
    .expect("run npm run verify:desktop to generate the probe");

    co_opt_pro_lib::desktop_builder()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("verification")
                .js_init_script(probe)
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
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
                std::thread::sleep(Duration::from_secs(180));
                eprintln!("Desktop verification timed out");
                std::process::exit(1);
            });
            Ok(())
        })
        .run(context)
        .expect("start desktop application");
}
