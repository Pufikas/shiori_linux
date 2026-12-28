use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::updater::{self, Release};

const AFTER_UPDATE: &str = "--after-update";
const UNSUPPORTED: &str = "automatic updates only work with the AppImage or the .deb package";
const NO_WRITE: &str = "Shiori can't write in the folder of its AppImage. Move the AppImage to a folder you own, like your home folder, then retry.";
const NO_PASSWORD: &str = "The update needs your password to install.";
const NO_INSTALL: &str = "Couldn't install the update. Download the new .deb from GitHub and install it by hand.";

enum Kind {
    AppImage(PathBuf),
    Deb(PathBuf),
}

fn kind() -> Option<Kind> {
    if !cfg!(target_arch = "x86_64") {
        return None;
    }
    if let Some(path) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
        return path.is_file().then_some(Kind::AppImage(path));
    }
    let exe = own_exe()?;
    let packaged = exe.starts_with("/usr")
        && Command::new("dpkg-query")
            .arg("-S")
            .arg(&exe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
    packaged.then_some(Kind::Deb(exe))
}

fn own_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let path = exe.to_string_lossy();
    Some(match path.strip_suffix(" (deleted)") {
        Some(path) => PathBuf::from(path),
        None => exe,
    })
}

fn pick_asset(names: &[&str], ext: &str) -> Option<usize> {
    names
        .iter()
        .position(|name| name.to_lowercase().ends_with(ext))
}

pub fn find_update() -> Result<Option<Release>, String> {
    let ext = match kind() {
        Some(Kind::AppImage(_)) => ".appimage",
        Some(Kind::Deb(_)) => ".deb",
        None => return Ok(None),
    };
    updater::latest(|names| pick_asset(names, ext))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

fn staged(appimage: &Path) -> PathBuf {
    with_suffix(appimage, ".new")
}

fn deb_folder() -> Option<PathBuf> {
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")))?;
    Some(cache.join("shiori-update"))
}

fn write_error(error: std::io::Error) -> String {
    match error.kind() {
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => NO_WRITE.into(),
        _ => error.to_string(),
    }
}

pub fn download(release: &Release) -> Result<PathBuf, String> {
    let (dest, mode) = match kind() {
        Some(Kind::AppImage(path)) => (staged(&path), 0o755),
        Some(Kind::Deb(_)) => {
            let folder = deb_folder().ok_or(NO_INSTALL)?;
            fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            fs::set_permissions(&folder, fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
            (folder.join("shiori.deb"), 0o644)
        }
        None => return Err(UNSUPPORTED.into()),
    };
    let part = with_suffix(&dest, ".part");
    let mut file = fs::File::create(&part).map_err(write_error)?;
    let fetched = updater::fetch_into(release, &mut file);
    drop(file);
    if let Err(e) = fetched {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    fs::set_permissions(&part, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    fs::rename(&part, &dest).map_err(write_error)?;
    Ok(dest)
}

fn install_deb(package: &Path) -> Result<(), String> {
    let mut command = Command::new("pkexec");
    match ["/usr/bin/apt-get", "/usr/bin/apt"]
        .into_iter()
        .find(|apt| Path::new(apt).exists())
    {
        Some(apt) => command.arg(apt).arg("install").arg("-y"),
        None => command.arg("/usr/bin/dpkg").arg("-i"),
    };
    let output = command
        .arg(package)
        .stdin(Stdio::null())
        .output()
        .map_err(|_| NO_INSTALL.to_string())?;
    match output.status.code() {
        Some(0) => Ok(()),
        Some(126 | 127) => Err(NO_PASSWORD.into()),
        _ => {
            eprintln!("update install failed: {}", String::from_utf8_lossy(&output.stderr));
            Err(NO_INSTALL.into())
        }
    }
}

fn outside(value: &str, appdir: &str) -> Option<String> {
    if appdir.len() < 2 || !value.contains(appdir) {
        return Some(value.to_string());
    }
    let inner = format!("{appdir}/");
    let kept: Vec<&str> = value
        .split(':')
        .filter(|part| !part.is_empty() && *part != appdir && !part.starts_with(&inner))
        .collect();
    (!kept.is_empty()).then(|| kept.join(":"))
}

fn relaunch(program: &Path) -> Result<(), String> {
    let mut command = Command::new(program);
    command
        .arg(AFTER_UPDATE)
        .arg(std::process::id().to_string())
        .stdin(Stdio::null());
    if let Some(appdir) = std::env::var_os("APPDIR") {
        let appdir = appdir.to_string_lossy().into_owned();
        for (key, value) in std::env::vars_os() {
            let value = value.to_string_lossy();
            match outside(&value, &appdir) {
                Some(kept) if kept == value => {}
                Some(kept) => {
                    command.env(&key, kept);
                }
                None => {
                    command.env_remove(&key);
                }
            }
        }
    }
    command.spawn().map(drop).map_err(|e| e.to_string())
}

pub fn install(new_file: &Path) -> Result<(), String> {
    match kind() {
        Some(Kind::AppImage(target)) => {
            fs::rename(new_file, &target).map_err(write_error)?;
            relaunch(&target)
        }
        Some(Kind::Deb(exe)) => {
            install_deb(new_file)?;
            let _ = fs::remove_file(new_file);
            relaunch(&exe)
        }
        None => Err(UNSUPPORTED.into()),
    }
}

fn running(pid: u32) -> bool {
    let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) else {
        return false;
    };
    stat.rsplit_once(')')
        .and_then(|(_, rest)| rest.trim_start().chars().next())
        .is_some_and(|state| state != 'Z' && state != 'X')
}

pub fn wait_for_previous() {
    let args: Vec<String> = std::env::args().collect();
    let pid = args
        .iter()
        .position(|arg| arg == AFTER_UPDATE)
        .and_then(|i| args.get(i + 1))
        .and_then(|pid| pid.parse::<u32>().ok());
    let Some(pid) = pid else {
        return;
    };
    for _ in 0..200 {
        if !running(pid) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn clean_leftovers() {
    if let Some(appimage) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
        let staged = staged(&appimage);
        let _ = fs::remove_file(with_suffix(&staged, ".part"));
        let _ = fs::remove_file(staged);
    }
    if let Some(folder) = deb_folder() {
        let _ = fs::remove_dir_all(folder);
    }
}

pub fn sync_installed_version() {}

pub fn heal_name() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_file_that_matches_the_install() {
        let names = [
            "shiori_3.5.0_windows_x64.exe",
            "shiori_3.5.0_linux_x64.deb",
            "shiori_3.5.0_linux_x64.AppImage",
        ];
        assert_eq!(pick_asset(&names, ".appimage"), Some(2));
        assert_eq!(pick_asset(&names, ".deb"), Some(1));
        assert_eq!(pick_asset(&names[..1], ".deb"), None);
    }

    #[test]
    fn forgets_the_old_appimage_folder() {
        let dir = "/tmp/.mount_shioriAb12";
        assert_eq!(outside("/usr/bin:/bin", dir).as_deref(), Some("/usr/bin:/bin"));
        assert_eq!(outside(&format!("{dir}/usr/bin:/usr/bin"), dir).as_deref(), Some("/usr/bin"));
        assert_eq!(outside(dir, dir), None);
        assert_eq!(outside(&format!("{dir}/usr/lib"), dir), None);
        let other = "/tmp/.mount_shioriAb123/lib";
        assert_eq!(outside(other, dir).as_deref(), Some(other));
    }

    #[test]
    fn sees_when_the_old_copy_is_gone() {
        assert!(running(std::process::id()));
        assert!(!running(u32::MAX));
    }

    #[test]
    fn replaces_the_appimage_next_to_it() {
        let dir = std::env::temp_dir().join(format!("shiori-appimage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("shiori_3.4.0_linux_x64.AppImage");
        let new = staged(&target);
        assert_eq!(new.file_name().unwrap(), "shiori_3.4.0_linux_x64.AppImage.new");
        fs::write(&target, "old").unwrap();
        fs::write(&new, "new").unwrap();
        let open = fs::File::open(&target).unwrap();

        fs::rename(&new, &target).unwrap();

        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        drop(open);
        let _ = fs::remove_dir_all(&dir);
    }
}
