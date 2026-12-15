mod imp {
    use std::path::PathBuf;

    fn desktop_file() -> Option<PathBuf> {
        let base = std::env::var("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|_| std::env::var("HOME").map(|h| PathBuf::from(h).join(".config")))
            .ok()?;
        Some(base.join("autostart").join("shiori-rpc.desktop"))
    }

    pub fn is_enabled() -> bool {
        desktop_file().is_some_and(|p| p.is_file())
    }

    pub fn refresh() {
        // re-write the entry if the app was moved, so autostart keeps pointing at the right exe
        if is_enabled() {
            let _ = set_enabled(true);
        }
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let path = desktop_file().ok_or("can't find the config folder")?;
        if !enabled {
            return match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            };
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName=Shiori RPC\nExec=\"{}\" --minimized\nX-GNOME-Autostart-enabled=true\n",
            exe.display()
        );
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        std::fs::write(path, entry).map_err(|e| e.to_string())
    }
}

pub use imp::{is_enabled, refresh, set_enabled};