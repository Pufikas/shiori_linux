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
pub mod self_update;
pub mod recorder;
pub mod shell;
pub mod sound;

use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{Manager, Runtime, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Globalization::GetUserDefaultLocaleName;
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
use winreg::RegKey;

const NO_WINDOW: u32 = 0x0800_0000;

pub fn no_console(command: &mut Command) -> &mut Command {
    command.creation_flags(NO_WINDOW)
}

pub fn system_locale() -> String {
    let mut buffer = [0u16; 85];
    let len = unsafe { GetUserDefaultLocaleName(&mut buffer) };
    String::from_utf16_lossy(&buffer[..len.max(1) as usize - 1])
}

pub fn steam_root() -> Option<PathBuf> {
    [
        (HKEY_CURRENT_USER, r"Software\Valve\Steam"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam"),
    ]
    .into_iter()
    .find_map(|(hive, sub)| {
        let value: String = RegKey::predef(hive)
            .open_subkey(sub)
            .ok()?
            .get_value("SteamPath")
            .ok()?;
        let path = PathBuf::from(value);
        path.is_dir().then_some(path)
    })
}

pub fn window_handle<R: Runtime>(window: &WebviewWindow<R>) -> Option<isize> {
    window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
}

pub fn with_browser_args<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    args: &str,
) -> WebviewWindowBuilder<'a, R, M> {
    builder.additional_browser_args(args)
}

pub fn on_webview_failure(window: &WebviewWindow, on_fail: impl Fn(i32) + Send + 'static) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND;
    use webview2_com::ProcessFailedEventHandler;

    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                let _ = args.ProcessFailedKind(&mut kind);
            }
            on_fail(kind.0);
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

pub fn clip_thumbnail(_: &Path, _: &Path, _: u32) -> Option<Result<PathBuf, String>> { None }

pub fn cached_clip_thumbnail(_: &Path, _: &Path, _: u32) -> Option<Option<PathBuf>> { None }
