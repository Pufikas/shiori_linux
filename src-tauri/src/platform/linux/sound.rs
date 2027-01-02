use std::path::Path;
use std::process::Command;
use crate::shell;

const SHUTTER_MP3: &[u8] = include_bytes!("../../../assets/screenshot.mp3");

pub fn play_shutter(cache_dir: &Path, volume: i64) {
    if volume <= 0 {
        return;
    }
    let file = cache_dir.join("shutter.mp3");
    let volume = volume.min(100);

    std::thread::spawn(move || {
        if std::fs::write(&file, SHUTTER_MP3).is_err() {
            return;
        }
        let pipewire = format!("--volume={}", volume as f64 / 100.0);
        let pulse = format!("--volume={}", volume * 65536 / 100);
        if !play("pw-play", &pipewire, &file) {
            play("paplay", &pulse, &file);
        }
    });
}

fn play(program: &str, volume: &str, file: &Path) -> bool {
    shell::host_command(program)
        .arg(volume)
        .arg(file)
        .status()
        .is_ok_and(|status| status.success())
}