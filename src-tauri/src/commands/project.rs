use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultProjectResponse {
    pub project: Value,
}

#[tauri::command]
pub fn load_default_project() -> Result<DefaultProjectResponse, String> {
    let raw = include_str!("../../../Examples/JPA1981042208_ex1.json");
    let project: Value = serde_json::from_str(raw)
        .map_err(|e| format!("failed to parse embedded default project json: {e}"))?;
    Ok(DefaultProjectResponse { project })
}
