use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use serde::Serialize;
use serde_json::{Map, Value};
use zip::ZipArchive;

use crate::config::Config;
use crate::download::{self, Download};
use crate::shell;
use crate::steam;

pub const NORMAL: &str = "";
pub const LOCALE_EMULATOR: &str = "le";
pub const NTLEA: &str = "ntlea";

const LOCALE_EMULATOR_ZIP: Download = Download {
    url: "https://github.com/xupefei/Locale-Emulator/releases/download/v2.5.0.1/Locale.Emulator.2.5.0.1.zip",
    sha256: "808ff584426d52cc775ad6406da00622f454be95bd4c8fbca42eef4b7235ad5c",
    size: 154_135,
};
const COULD_NOT_DOWNLOAD: &str = "Couldn't download Locale Emulator. Check your connection, or locate LEProc.exe yourself.";

pub fn tool_setting(launcher: &str) -> &'static str {
    match launcher {
        LOCALE_EMULATOR => "locale_emulator_path",
        NTLEA => "ntlea_path",
        _ => "",
    }
}

pub fn tool_path(cfg: &Config, launcher: &str) -> Option<PathBuf> {
    let path = cfg.str(tool_setting(launcher));
    let path = PathBuf::from(path.trim());
    path.is_file().then_some(path)
}

pub fn install_locale_emulator(data_dir: &Path) -> Result<PathBuf, String> {
    let dir = data_dir.join("tools").join("Locale Emulator");
    let exe = dir.join("LEProc.exe");
    if exe.is_file() {
        return Ok(exe);
    }
    fetch_locale_emulator(&dir).map_err(|error| {
        eprintln!("the Locale Emulator download failed: {error}");
        COULD_NOT_DOWNLOAD.to_string()
    })?;
    Ok(exe)
}

fn fetch_locale_emulator(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let archive = dir.join("Locale Emulator.zip.part");
    let client = download::client()?;
    download::fetch(&client, &LOCALE_EMULATOR_ZIP, &archive, &AtomicBool::new(false), |_| {})?;
    let unpacked = unpack(&archive, dir);
    let _ = fs::remove_file(&archive);
    unpacked
}

fn unpack(archive: &Path, dir: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|e| e.to_string())?;
    let mut zip = ZipArchive::new(file).map_err(|e| e.to_string())?;
    zip.extract(dir).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "detail")]
pub enum LaunchError {
    GameMissing,
    ToolMissing(String),
    Failed(String),
}

pub fn launch_exe(entry: &Map<String, Value>) -> String {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let picked = text("launch_path");
    if !picked.is_empty() && Path::new(&picked).is_file() {
        picked
    } else {
        text("path")
    }
}

pub fn launch(cfg: &Config, entry: &Map<String, Value>) -> Result<(), LaunchError> {
    let exe = launch_exe(entry);
    let exe = Path::new(&exe);
    if exe.as_os_str().is_empty() || !exe.is_file() {
        return Err(LaunchError::GameMissing);
    }
    let folder = exe.parent().unwrap_or(Path::new("."));

    let launcher = entry
        .get("launcher")
        .and_then(Value::as_str)
        .unwrap_or(NORMAL);
    if launcher != LOCALE_EMULATOR && launcher != NTLEA {
        if let Some(id) = steam::launch_id_for_exe(&exe.to_string_lossy()) {
            return shell::open(&format!("steam://rungameid/{id}")).map_err(LaunchError::Failed);
        }
        return shell::start_program(exe, "", folder).map_err(LaunchError::Failed);
    }

    let Some(tool) = tool_path(cfg, launcher) else {
        return Err(LaunchError::ToolMissing(launcher.to_string()));
    };

    let params = if launcher == LOCALE_EMULATOR {
        format!("\"{}\"", exe.display())
    } else {
        format!("\"{}\" C932 L1041", exe.display())
    };
    shell::start_program(&tool, &params, folder).map_err(LaunchError::Failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picked_launcher_wins_over_the_detected_exe() {
        let launcher = std::env::current_exe().unwrap().to_string_lossy().to_string();
        let entry = |picked: &str| {
            Map::from_iter([
                ("path".into(), Value::from(r"C:\Games\Iroseka\engine\engine.exe")),
                ("launch_path".into(), Value::from(picked)),
            ])
        };
        assert_eq!(launch_exe(&entry(&launcher)), launcher);
        assert_eq!(launch_exe(&entry("")), r"C:\Games\Iroseka\engine\engine.exe");
        assert_eq!(launch_exe(&entry(r"C:\gone\launcher.exe")), r"C:\Games\Iroseka\engine\engine.exe");
    }

    #[test]
    #[ignore = "downloads Locale Emulator from GitHub"]
    fn locale_emulator_downloads_and_unpacks() {
        let dir = std::env::temp_dir().join(format!("shiori-le-{}", std::process::id()));
        let exe = install_locale_emulator(&dir).unwrap();
        assert!(exe.is_file());
        assert!(exe.with_file_name("LoaderDll.dll").is_file());
        assert!(exe.with_file_name("LocaleEmulator.dll").is_file());
        assert!(!exe.with_file_name("Locale Emulator.zip.part").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
