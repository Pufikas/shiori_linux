use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use serde_json::{json, Value};
use tauri::Manager;

use crate::recorder;
use crate::screenshots;
use crate::state::Shared;
use crate::ui_windows::{self, Toast};

struct Recording { 
    child: Child, 
    started: Instant, 
    hwnd: isize, 
    path: PathBuf 
}

pub fn key_on(cfg: &crate::config::Config) -> bool {
    cfg.get("clip_enabled").and_then(Value::as_bool).unwrap_or(true)
        && cfg.get("clip_key_enabled").and_then(Value::as_bool).unwrap_or(true)
}

pub fn replay_length(cfg: &crate::config::Config) -> u64 {
    let seconds = cfg.get("clip_replay_seconds").and_then(Value::as_u64).unwrap_or(0).min(600);
    let on = cfg.get("clip_enabled").and_then(Value::as_bool).unwrap_or(true)
        && cfg.get("clip_replay_enabled").and_then(Value::as_bool).unwrap_or(seconds > 0);
    match (on, seconds) {
        (false, _) => 0,
        (true, 0) => 60,
        (true, s) => s,
    }
}

struct ClipSettings {
    enabled: bool,
    fps: u32,
    audio: bool,
    max: u64,
    replay: u64,
}

fn settings_of(shared: &Shared) -> ClipSettings {
    let cfg = shared.config.lock().unwrap();
    let number = |name: &str, fallback: u64| cfg.get(name).and_then(Value::as_u64).unwrap_or(fallback);
    ClipSettings {
        enabled: key_on(&cfg),
        fps: if number("clip_fps", 30) == 60 { 60 } else { 30 },
        audio: cfg.get("clip_audio").and_then(Value::as_bool).unwrap_or(true),
        max: match number("clip_max_seconds", 60) {
            0 => u64::MAX,
            s => s.clamp(10, 3600),
        },
        replay: replay_length(&cfg),
    }
}

fn toast(shared: &Shared, title: &str, detail: String, ok: bool) {
    ui_windows::show_toast(
        &shared.app,
        Toast { title: title.into(), detail, image: None, ok, ..Default::default() },
        None,
    );
}

fn clip_folder(shared: &Shared, key: &str) -> Result<PathBuf, String> {
    let folder = {
        let mut cfg = shared.config.lock().unwrap();
        screenshots::folder_for(&mut cfg, key, true).ok_or("no screenshot folder")?
    };
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let _ = shared.app.asset_protocol_scope().allow_directory(&folder, false);
    Ok(folder)
}

fn clip_name(folder: &Path) -> PathBuf {
    let stem = chrono::Local::now().format("%Y-%m-%d %H-%M-%S").to_string();
    let mut path = folder.join(format!("{stem}.mp4"));
    let mut n = 2;
    while path.exists() {
        path = folder.join(format!("{stem} ({n}).mp4"));
        n += 1;
    }
    path
}

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);

pub fn is_recording() -> bool {
    RECORDING.lock().unwrap().is_some()
}

pub fn state() -> Value {
    let replay = REPLAY.lock().unwrap().is_some();
    match RECORDING.lock().unwrap().as_ref() {
        Some(r) => json!({ "recording": true, "seconds": r.started.elapsed().as_secs(), "replay": replay }),
        None => json!({ "recording": false, "replay": replay }),
    }
}

fn announce(shared: &Shared) { 
    shared.emit("clip-state", state()); 
}

pub fn toggle(shared: &Arc<Shared>) {
    let _ = flip(shared);
}

pub fn flip(shared: &Arc<Shared>) -> Result<bool, String> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    let starting = !is_recording();
    let result = if starting { start(shared) } else { stop(shared) };
    BUSY.store(false, Ordering::SeqCst);
    if let Err(message) = &result {
        toast(shared, "No clip", message.clone(), false);
    }
    announce(shared);
    result.map(|()| starting)
}

fn start(shared: &Arc<Shared>) -> Result<(), String> {
    let clip = settings_of(shared);
    if !clip.enabled {
        return Err("Clips are turned off in the settings.".into());
    }
    let snap = shared.snapshot();
    if !snap.detected {
        return Err("No visual novel is running.".into());
    }
    let source = audio_for(&clip, snap.hwnd);
    let path = clip_name(&clip_folder(shared, &snap.key)?);
    let child = recorder::spawn_file(&path, clip.fps, source.as_deref())?;
    *RECORDING.lock().unwrap() = Some(Recording { child, started: Instant::now(), hwnd: snap.hwnd, path });
    let language = {
        let cfg = shared.config.lock().unwrap();
        crate::lang::resolve(&cfg.str("language"))
    };
    let detail = match crate::hotkey::trigger_for("clip") {
        Some(key) => crate::lang::tr("Press {} again to stop.", language).replace("{}", &key),
        None => String::new(),
    };
    toast(shared, "Recording a clip", detail, true);
    watch(Arc::clone(shared), clip.max);
    Ok(())
}

fn watch(shared: Arc<Shared>, max: u64) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let done = {
            let mut guard = RECORDING.lock().unwrap();
            let Some(rec) = guard.as_mut() else { return };
            let snap = shared.snapshot();
            let gone = matches!(rec.child.try_wait(), Ok(Some(_))) || !snap.detected || snap.hwnd != rec.hwnd;
            rec.started.elapsed().as_secs() >= max || gone
        };
        if done {
            toggle(&shared);
            return;
        }
        announce(&shared);
    });
}

fn stop(shared: &Arc<Shared>) -> Result<(), String> {
    let Some(rec) = RECORDING.lock().unwrap().take() else { 
        return Ok(()) 
    };
    let seconds = rec.started.elapsed().as_secs();
    recorder::stop_child(rec.child);
    shared.emit("screenshots-changed", json!({}));
    let name = rec.path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    toast(shared, "Clip saved", format!("{name} · {seconds}s"), true);
    Ok(())
}

struct Replay { 
    child: Child, 
    dir: PathBuf, 
    keep: u64, 
    hwnd: isize, 
    fps: u32, 
    audio: Option<String> 
}

static REPLAY: Mutex<Option<Replay>> = Mutex::new(None);
static SAVING: AtomicBool = AtomicBool::new(false);

fn replay_tick(shared: &Arc<Shared>) {
    let clip = settings_of(shared);
    let snap = shared.snapshot();
    let source = audio_for(&clip, snap.hwnd);
    if !clip.enabled && is_recording() {
        toggle(shared);
    }
    let wanted = clip.replay > 0 && snap.detected && snap.hwnd != 0;
    let mut replay = REPLAY.lock().unwrap();

    let stale = replay.as_mut().is_some_and(|r| {
        !wanted || r.hwnd != snap.hwnd || r.keep != clip.replay || r.fps != clip.fps
            || r.audio != source || matches!(r.child.try_wait(), Ok(Some(_)))
    });
    if stale {
        if let Some(old) = replay.take() {
            drop(replay);
            recorder::stop_child(old.child);
            announce(shared);
        }
        return;
    }
    if wanted && replay.is_none() {
        let dir = shared.data_dir.join("cache").join("replay-buffer");
        let _ = std::fs::remove_dir_all(&dir);
        if std::fs::create_dir_all(&dir).is_err() { return; }
        match recorder::spawn_replay(&dir, clip.replay, clip.fps, source.as_deref()) {
            Ok(child) => {
                crate::crash::note("replay started");
                *replay = Some(Replay { child, dir, keep: clip.replay, hwnd: snap.hwnd, fps: clip.fps, audio: source });
                drop(replay);
                announce(shared);
            }
            Err(e) => crate::crash::note(format!("replay: {e}")),
        }
    }
}

pub fn start_replay_watch(shared: &Arc<Shared>) {
    let shared = Arc::clone(shared);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        replay_tick(&shared);
    });
}

pub fn save_replay(shared: &Arc<Shared>) {
    if SAVING.swap(true, Ordering::SeqCst) { return; }
    let result = save_replay_now(shared);
    SAVING.store(false, Ordering::SeqCst);
    match result {
        Ok((path, key)) => {
            shared.emit("screenshots-changed", json!({ "key": key }));
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            toast(shared, "Clip saved", name, true);
        }
        Err(message) => toast(shared, "No clip", message, false),
    }
}

fn save_replay_now(shared: &Arc<Shared>) -> Result<(PathBuf, String), String> {
    let key = shared.snapshot().key;
    let before = SystemTime::now() - Duration::from_secs(1);
    let dir = {
        let replay = REPLAY.lock().unwrap();
        let Some(r) = replay.as_ref() else {
            return Err("Turn on “Instant replay” in Settings".into());
        };
        recorder::request_save(&r.child);
        r.dir.clone()
    };
    let mut found = None;
    for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(200));
        if let Some(p) = recorder::newest_file(&dir, before) { found = Some(p); break; }
    }
    let saved = found.ok_or("the recorder didn't write a clip")?;
    std::thread::sleep(Duration::from_millis(500));
    let target = clip_name(&clip_folder(shared, &key)?);
    if std::fs::rename(&saved, &target).is_err() {
        std::fs::copy(&saved, &target).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&saved);
    }
    Ok((target, key))
}

pub fn stop_on_exit() {
    if let Some(r) = RECORDING.lock().unwrap().take() { recorder::stop_child(r.child); }
    if let Some(r) = REPLAY.lock().unwrap().take() { recorder::stop_child(r.child); }
}

fn audio_for(clip: &ClipSettings, hwnd: isize) -> Option<String> {
    if clip.audio {
        let exe = crate::desktop::window_exe(hwnd);
        Some(recorder::audio_source(exe.rsplit('/').next().unwrap_or("")))
    } else {
        Some("default_output".to_string())
    }
}
pub type Sink = std::sync::Arc<dyn Fn(&[u8]) + Send + Sync>;

pub fn tap_audio(_pid: u32, _id: u64, _sink: Sink) {}

pub fn untap_audio(_id: u64) {}
