//! A local-only preference. Never stored in a project, the settings export or
//! its undo history. This module does not open a network connection.
use serde::Serialize;
use std::{fs, io, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};
use uuid::Uuid;

// Only the packaged desktop app opts into the command. Development, CLI and
// the separate offline verification executable never share a user's choice.
#[derive(Default)]
pub struct UsageHost(Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preference {
    choice: &'static str,
    client_id: Option<String>,
    os: &'static str,
    version: String,
}

fn parse(raw: &str) -> (&'static str, Option<String>) {
    if raw == "declined" {
        return ("declined", None);
    }
    if let Some(id) = raw.strip_prefix("granted-v1:") {
        if let Ok(uuid) = Uuid::parse_str(id) {
            if uuid.get_version_num() == 4 && uuid.simple().to_string() == id {
                return ("granted", Some(id.to_owned()));
            }
        }
    }
    ("ask", None)
}

fn update(path: &Path, allow: Option<bool>) -> io::Result<(&'static str, Option<String>)> {
    if let Some(allow) = allow {
        // Truncation before writing makes an interrupted write fail closed.
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let setting = if allow {
            format!("granted-v1:{}", Uuid::new_v4().simple())
        } else {
            String::from("declined")
        };
        fs::write(path, setting)?;
    }
    match fs::read_to_string(path) {
        Ok(raw) => Ok(parse(&raw)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(("ask", None)),
        Err(e) if e.kind() == io::ErrorKind::InvalidData => Ok(("ask", None)),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub fn desktop_usage_preference(
    app: AppHandle,
    window: WebviewWindow,
    allow: Option<bool>,
) -> Result<Option<Preference>, &'static str> {
    if window.label() != "main" {
        return Ok(None);
    }
    let Some(host) = app.try_state::<UsageHost>() else {
        return Ok(None);
    };
    let _lock = host.0.lock().map_err(|_| "Preference unavailable")?;
    let path = app
        .path()
        .app_data_dir()
        .map_err(|_| "No preference folder")?
        .join("usage-consent-v1.txt");
    let (choice, client_id) = update(&path, allow).map_err(|_| "Cannot save usage preference")?;
    Ok(Some(Preference {
        choice,
        client_id,
        os: std::env::consts::OS,
        version: app.package_info().version.to_string(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_usage_default_revoke_restart_and_identity_rotation() {
        let path = std::env::temp_dir().join(format!("coopt-usage-{}", Uuid::new_v4()));
        assert_eq!(update(&path, None).unwrap(), ("ask", None));
        assert!(!path.exists());
        for corrupt in [
            "true",
            "granted-v1:some-file.json",
            "granted-v1:00000000000000000000000000000000",
        ] {
            assert_eq!(parse(corrupt), ("ask", None));
        }
        let first = update(&path, Some(true)).unwrap();
        assert_eq!(first.0, "granted");
        assert_eq!(update(&path, None).unwrap(), first);
        assert_eq!(update(&path, Some(false)).unwrap(), ("declined", None));
        assert_eq!(update(&path, None).unwrap(), ("declined", None));
        assert_eq!(fs::read_to_string(&path).unwrap(), "declined");
        assert_ne!(update(&path, Some(true)).unwrap(), first);
        fs::remove_file(path).unwrap();
    }
}
