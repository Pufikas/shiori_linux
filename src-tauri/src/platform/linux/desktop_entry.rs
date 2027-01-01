use std::fs;
use std::path::{Path, PathBuf};

const ICON: &[u8] = include_bytes!("../../../icons/128x128.png");

fn exe_path() -> Option<PathBuf> {
    match std::env::var_os("APPIMAGE") {
        Some(p) => Some(PathBuf::from(p)),
        None => std::env::current_exe().ok(),
    }
}

fn starts_exe(line: &str, exe: &str) -> bool {
    let Some(command) = line.strip_prefix("Exec=") else { return false };
    command.contains(&format!("\"{exe}\"")) || command.split_whitespace().any(|word| word == exe)
}

fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}
 
fn data_dirs() -> Vec<PathBuf> {
    let system = std::env::var("XDG_DATA_DIRS")
        .unwrap_or_else(|_| "/usr/local/share:/usr/share".into());
    data_home()
        .into_iter()
        .chain(system.split(':').filter(|s| !s.is_empty()).map(PathBuf::from))
        .collect()
}

fn desktop_entry_exists(exe: &Path, own: &Path, dirs: &[PathBuf]) -> bool {
    let exe = exe.to_string_lossy();
    for dir in dirs {
        for entry in fs::read_dir(dir.join("applications")).into_iter().flatten().flatten() {
            let path = entry.path();
            if path == own || path.extension().is_none_or(|e| e != "desktop") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else { continue };
            if text.lines().any(|l| starts_exe(l, &exe)) {
                return true;
            }
        }
    }
    false
}

pub fn ensure_entry(app_id: &str) {
    let (Some(exe), Some(data)) = (exe_path(), data_home()) else { return };
    let apps = data.join("applications");
    let own = apps.join(format!("{app_id}.desktop"));
 
    if desktop_entry_exists(&exe, &own, &data_dirs()) {
        let _ = fs::remove_file(&own);
        return;
    }
 
    let icons = data.join("icons");
    let icon_path = icons.join(format!("{app_id}.png"));
    let _ = fs::create_dir_all(&icons);
    if fs::read(&icon_path).ok().as_deref() != Some(ICON) {
        let _ = fs::write(&icon_path, ICON);
    }
 
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Shiori RPC\nExec=\"{}\"\nIcon={}\nCategories=Utility;\n",
        exe.display(),
        icon_path.display()
    );
    if fs::read_to_string(&own).ok().as_deref() == Some(entry.as_str()) {
        return;
    }
    let _ = fs::create_dir_all(&apps);
    let _ = fs::write(own, entry);
}

#[cfg(test)]
mod tests {
    use super::*;
 
    #[test]
    fn finds_app() {
        assert!(starts_exe("Exec=/apps/Shiori.AppImage %U", "/apps/Shiori.AppImage"));
        assert!(starts_exe("Exec=\"/my apps/Shiori.AppImage\"", "/my apps/Shiori.AppImage"));
    }
 
    #[test]
    fn ignores_a_similar_name() {
        assert!(!starts_exe("Exec=/apps/Shiori.AppImage.old", "/apps/Shiori.AppImage"));
    }
 
    #[test]
    fn finds_another_entry_not_created_byitself() {
        let dir = std::env::temp_dir().join("desktop-test");
        let _ = fs::remove_dir_all(&dir);
        let apps = dir.join("applications");
        fs::create_dir_all(&apps).unwrap();
        let exe = Path::new("/apps/Shiori.AppImage");
        let own = apps.join("shiori.desktop");
        let dirs = [dir.clone()];
 
        fs::write(&own, "Exec=/apps/Shiori.AppImage\n").unwrap();
        assert!(!desktop_entry_exists(exe, &own, &dirs));
 
        fs::write(apps.join("gearlever.desktop"), "Exec=/apps/Shiori.AppImage\n").unwrap();
        assert!(desktop_entry_exists(exe, &own, &dirs));
 
        fs::remove_dir_all(&dir).unwrap();
    }
}