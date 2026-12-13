//! Launch the production WebView in a private test profile. This executable is
//! never bundled with the product and adds no test command to its IPC surface.
use std::{io::Write, time::Duration};
use tauri::{webview::PageLoadEvent, Listener};

fn main() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.coopt.verification".to_owned();
    for window in &mut context.config_mut().app.windows {
        window.visible = false;
        window.focus = false;
    }
    let probe = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.tmp/desktop-verification/probe.js"),
    )
    .expect("run npm run verify:desktop to generate the probe");

    co_opt_pro_lib::desktop_builder()
        .setup(|app| {
            let handle = app.handle().clone();
            app.once("coopt-verified", move |event| {
                println!("COOPT_DESKTOP_RESULT={}", event.payload());
                std::io::stdout().flush().expect("write result");
                handle.exit(0);
            });
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_secs(180));
                eprintln!("Desktop verification timed out");
                std::process::exit(1);
            });
            Ok(())
        })
        .on_page_load(move |webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), PageLoadEvent::Finished) {
                webview.eval(&probe).expect("start WebView verification");
            }
        })
        .run(context)
        .expect("start desktop application");
}
