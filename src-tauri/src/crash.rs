use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

struct Target {
    dir: PathBuf,
    version: String,
}

static TARGET: OnceLock<Target> = OnceLock::new();
static TRAIL: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
const TRAIL_LEN: usize = 60;

pub fn note(text: impl AsRef<str>) {
    let thread = std::thread::current();
    let line = format!(
        "{} [{}] {}",
        chrono::Local::now().format("%H:%M:%S%.3f"),
        thread.name().unwrap_or("?"),
        text.as_ref(),
    );
    if let Ok(mut trail) = TRAIL.lock() {
        if trail.len() == TRAIL_LEN {
            trail.pop_front();
        }
        trail.push_back(line);
    }
}

pub fn event(text: impl AsRef<str>) {
    note(text.as_ref());
    append_event(text.as_ref());
}

fn append_event(text: &str) {
    let Some(target) = TARGET.get() else {
        return;
    };
    let file = target.dir.join("events.log");
    if std::fs::metadata(&file).is_ok_and(|meta| meta.len() > 256 * 1024) {
        let _ = std::fs::rename(&file, target.dir.join("events.old.log"));
    }
    let line = format!(
        "{} v{} {text}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        target.version,
    );
    if let Ok(mut log) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = log.write_all(line.as_bytes());
    }
}

pub fn started() {
    let Some(target) = TARGET.get() else {
        return;
    };
    let previous = std::fs::read_to_string(target.dir.join("events.log")).unwrap_or_default();
    if let Some(last) = previous.lines().last() {
        if !last.ends_with(" exit") && !last.contains("(see crash.log)") {
            event("the previous run ended without closing normally");
        }
    }
    event("start");
}

fn trail_text() -> String {
    match TRAIL.try_lock() {
        Ok(trail) if !trail.is_empty() => {
            let lines: Vec<String> = trail.iter().map(|line| format!("    {line}")).collect();
            format!("\n  last actions:\n{}", lines.join("\n"))
        }
        _ => String::new(),
    }
}

pub fn install(dir: PathBuf, version: String) {
    if TARGET.set(Target { dir, version }).is_err() {
        return;
    }
    std::panic::set_hook(Box::new(|info| {
        let thread = std::thread::current();
        write_line(&format!("[{}] {info}{}", thread.name().unwrap_or("?"), trail_text()));
        append_event("panic (see crash.log)");
    }));
    crate::platform::native_crash::install();
}

fn write_line(text: &str) {
    let Some(target) = TARGET.get() else {
        return;
    };
    let line = format!(
        "{} v{} {text}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        target.version,
    );
    if let Ok(mut log) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(target.dir.join("crash.log"))
    {
        let _ = log.write_all(line.as_bytes());
    }
}

pub(crate) fn report_native(code: u32, at: &str, stack: &[String]) -> Option<PathBuf> {
    let target = TARGET.get()?;
    let thread = std::thread::current();
    append_event(&format!("native crash 0x{code:08X} (see crash.log)"));
    write_line(&format!(
        "[{}] native crash 0x{code:08X} at {at}\n{}{}",
        thread.name().unwrap_or("?"),
        stack.join("\n"),
        trail_text(),
    ));
    Some(target.dir.join("crash.dmp"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panics_are_logged() {
        let dir = std::env::temp_dir().join("vnrpc_crash_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        install(dir.clone(), "9.9.9".into());
        note("opened the mascot menu");

        let crashed = std::thread::Builder::new()
            .name("mascot-test".into())
            .spawn(|| panic!("test crash"))
            .unwrap()
            .join();
        let _ = std::panic::take_hook();
        assert!(crashed.is_err());

        let log = std::fs::read_to_string(dir.join("crash.log")).unwrap();
        assert!(log.contains("v9.9.9 [mascot-test]"), "{log}");
        assert!(log.contains("test crash"), "{log}");
        assert!(log.contains("last actions:") && log.contains("opened the mascot menu"), "{log}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
