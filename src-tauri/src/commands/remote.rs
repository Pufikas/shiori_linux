use serde_json::Value;

use super::SharedState;

#[tauri::command(async)]
pub fn remote_start(shared: SharedState) -> Result<Value, String> {
    crate::remote::start(&shared)
}

#[tauri::command(async)]
pub fn remote_new_link(shared: SharedState) -> Value {
    crate::remote::new_link(&shared)
}

#[tauri::command(async)]
pub fn remote_stop() {
    crate::remote::stop();
}

#[tauri::command(async)]
pub fn remote_status() -> Value {
    crate::remote::status()
}

#[tauri::command(async)]
pub fn remote_network_settings() -> Result<(), String> {
    crate::platform::network::open_settings()
}
