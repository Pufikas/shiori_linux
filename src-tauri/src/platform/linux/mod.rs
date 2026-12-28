pub mod autostart;
pub mod capture;
pub mod clip;
pub mod clipboard;
pub mod control;
pub mod desktop;
pub mod hotkey;
pub mod jpeg;
pub mod native_crash;
pub mod network;
pub mod recorder;
pub mod self_update;
pub mod shell;
pub mod sound;

use std::process::Command;

pub fn no_console(cmd: &mut Command) -> &mut Command {
    if let Some(appdir) = std::env::var_os("APPDIR") {
        shell::remove_appdir_from_env(cmd, std::path::Path::new(&appdir));
    }
    cmd
}

pub fn system_locale() -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .find_map(|key| std::env::var(key).ok().filter(|v| !v.is_empty()))
        .unwrap_or_default()
        .split('.')
        .next()
        .unwrap_or("")
        .replace('_', "-")
        .to_lowercase()
}

pub fn with_browser_args<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    _args: &str,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    builder
}

pub fn window_handle<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) -> Option<isize> {
    None
}