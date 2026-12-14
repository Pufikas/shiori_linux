use std::path::{Path, PathBuf};
use std::process::Child;
use std::time::{Duration, SystemTime};

use crate::state::Shared;
use crate::shell::host_command;

const TOOL: &str = "gpu-screen-recorder";

pub struct Size {
    pub width: u32,
    pub height: u32,
}

pub enum Target {
    File(PathBuf),
    Segments { folder: PathBuf, keep: u64 },
}

pub struct Options<'a> {
    pub exe: &'a Path,
    pub view: isize,
    pub size: Size,
    pub fps: u32,
    pub level: u8,
    pub audio: bool,
    pub target: Target,
}

pub struct Feed;
impl Feed {
    pub fn hear(&self, _fresh: &[u8]) {}
}



fn base(fps: u32, audio: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = ["-w", "portal", "-f"].iter().map(|s| s.to_string()).collect();
    args.push(fps.to_string());
    if let Some(source) = audio {
        args.extend(["-a".into(), source.to_string()]);
    }
    args.extend(["-ac".into(), "aac".into()]);
    args.extend(["-restore-portal-session".into(), "yes".into()]);
    args
}

/// get game .exe, fallback record every sound
pub fn audio_source(exe: &str) -> String {
    if exe.is_empty() { "default_output".into() } else { 
        format!("app:{exe}") 
    }
}

// record straight into one file until stopped
pub fn spawn_file(file: &Path, fps: u32, audio: Option<&str>) -> Result<Child, String> {
    host_command(TOOL)
        .args(base(fps, audio))
        .arg("-o")
        .arg(file)
        .spawn()
        .map_err(|e| format!("couldn't start {TOOL}: {e}"))
}

// rolling buffer of X seconds, a file is written into `dir` on request_save
pub fn spawn_replay(dir: &Path, seconds: u64, fps: u32, audio: Option<&str>) -> Result<Child, String> {
    host_command(TOOL)
        .args(base(fps, audio))
        .args(["-c", "mp4", "-r", &seconds.to_string(), "-o"])
        .arg(dir)
        .spawn()
        .map_err(|e| format!("couldn't start {TOOL}: {e}"))
}

fn signal(child: &Child, sig: &str) {
    let _ = host_command("kill").args([sig, &child.id().to_string()]).status();
}

pub fn request_save(child: &Child) {
    signal(child, "-USR1");
}

pub fn stop_child(mut child: Child) {
    signal(&child, "-INT");
    for _ in 0..100 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn newest_file(dir: &Path, after: SystemTime) -> Option<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let modified = e.metadata().ok()?.modified().ok()?;
            (modified >= after && e.path().extension().is_some_and(|x| x == "mp4"))
                .then(|| (modified, e.path()))
        })
        .max_by_key(|(m, _)| *m)
        .map(|(_, p)| p)
}

pub fn replay_root(_shared: &Shared) -> PathBuf { std::env::temp_dir().join("replay") }
pub fn exe(_shared: &Shared) -> Option<PathBuf> { None }
pub fn status(_shared: &Shared) -> serde_json::Value { serde_json::json!({}) }
pub fn cancel() {}
pub fn remove(_shared: &Shared) -> Result<(), String> { Ok(()) }
pub fn clean_unfinished(_shared: &Shared) {}
pub fn download(_shared: &Shared) -> Result<bool, String> { Ok(false) }
pub fn save_replay(_exe: &Path, _folder: &Path, _keep: u64, _work: &Path, _output: &Path) -> Result<u64, String> {
    Err("not supported on Linux yet".into())
}