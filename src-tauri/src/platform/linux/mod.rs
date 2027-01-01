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
pub mod media_server;
pub mod desktop_entry;

use std::process::Command;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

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

fn is_mp4(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
}

pub fn clip_thumbnail(thumbs: &Path, path: &Path, width: u32) -> Option<Result<PathBuf, String>> {
    is_mp4(path).then(|| make_clip_thumbnail(thumbs, path, width))
}

pub fn cached_clip_thumbnail(thumbs: &Path, path: &Path, width: u32) -> Option<Option<PathBuf>> {
    is_mp4(path).then(|| Some(clip_thumbnail_path(thumbs, path, width)).filter(|out| out.is_file()))
}

fn clip_thumbnail_path(thumbs: &Path, path: &Path, width: u32) -> PathBuf {
    let modified = std::fs::metadata(path).and_then(|m| m.modified()).ok();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    modified.hash(&mut hasher);
    width.hash(&mut hasher);
    thumbs.join(format!("clip-{:016x}.jpg", hasher.finish()))
}

fn make_clip_thumbnail(thumbs: &Path, path: &Path, width: u32) -> Result<PathBuf, String> {
    let out = clip_thumbnail_path(thumbs, path, width);
    if out.is_file() {
        return Ok(out);
    }
    std::fs::create_dir_all(thumbs).map_err(|e| e.to_string())?;
    let result = shell::host_command("ffmpeg")
        .args(["-y", "-ss", "0.5", "-i"])
        .arg(path)
        .args(["-frames:v", "1", "-update", "1", "-vf", &format!("scale={width}:-2")])
        .arg(&out)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("couldn't run ffmpeg: {e}"))?;
    if result.status.success() && out.is_file() {
        Ok(out)
    } else {
        Err(format!("ffmpeg couldn't make a thumbnail: {}", String::from_utf8_lossy(&result.stderr)))
    }
}
