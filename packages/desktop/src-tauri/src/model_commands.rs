use crate::CoreBridge;
use serde_json::{Value, json};
use tauri::State;

#[tauri::command]
pub(crate) async fn model_status(core: State<'_, CoreBridge>) -> Result<Value, String> {
    core.call("model.status", json!({}))
}

#[tauri::command]
pub(crate) async fn set_model_placement(
    core: State<'_, CoreBridge>,
    key: String,
    enabled: bool,
) -> Result<Value, String> {
    core.call(
        "model.setPlacement",
        json!({ "key": key, "enabled": enabled }),
    )
}

#[tauri::command]
pub(crate) async fn restart_model(core: State<'_, CoreBridge>) -> Result<Value, String> {
    core.call("model.restart", json!({}))
}

#[tauri::command]
pub(crate) async fn unload_model(core: State<'_, CoreBridge>) -> Result<Value, String> {
    core.call("model.unload", json!({}))
}
