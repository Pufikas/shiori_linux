use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use serde_json::{json, Map, Value};

use crate::platform::{capture, clip, control, desktop, jpeg, network};
use crate::state::Shared;

const PORT: u16 = 47210;
const PAGE: &str = include_str!("../assets/remote/index.html");
const STYLE: &str = include_str!("../assets/remote/remote.css");
const SCRIPT: &str = include_str!("../assets/remote/remote.js");
const ICON: &[u8] = include_bytes!("../assets/remote/icon.png");
const FRAME_WAIT: Duration = Duration::from_secs(2);
const FAST: Duration = Duration::from_millis(33);
const IDLE: Duration = Duration::from_millis(100);
const MOTION: Duration = Duration::from_millis(300);
const SETTLE: Duration = Duration::from_millis(250);
const MOTION_WIDTH: u32 = 1280;
const MOTION_QUALITY: u32 = 70;
const EAR: u64 = u64::MAX - 47;
const SOUND_KEEP: usize = 64;
const ACTIVE: Duration = Duration::from_secs(5);
const HOLD_FOR: Duration = Duration::from_millis(1300);
const MAX_OPEN: usize = 24;
const MAX_MISSES: u32 = 30;

const STRINGS: [&str; 48] = [
    "Connecting to Shiori…",
    "Start a VN on your PC and it shows up here.",
    "The game is minimized.",
    "Show it",
    "Lost the connection to Shiori. Trying again…",
    "This link doesn't work anymore. Scan the code in Shiori again.",
    "Couldn't reach the game. Is the PC locked?",
    "Windows blocked the input. Is the game running as administrator?",
    "Continue",
    "Go back",
    "Skip",
    "Menu",
    "Keys",
    "More",
    "Space",
    "Enter",
    "Type some text…",
    "Send",
    "Taps",
    "Click where I tap",
    "Always go next",
    "Image quality",
    "Sharp",
    "Normal",
    "Data saver",
    "Full screen",
    "Hide the buttons",
    "Show the buttons",
    "Tap to click. Hold for a right click. Swipe down to go back, up to go forward.",
    "Close",
    "Game sound",
    "On",
    "Off",
    "On iPhone, tap the Share button, then “Add to Home Screen”. Open Shiori from your home screen to read in full screen.",
    "Capture",
    "Screenshot",
    "Saved in Shiori on your PC",
    "Save to the phone",
    "Hold the image to save it.",
    "Record a clip",
    "Stop the clip",
    "Recording a clip",
    "Clip saved",
    "Save the replay",
    "Saving the clip…",
    "Screenshot saved",
    "No screenshot",
    "Couldn't record. Look at Shiori on your PC.",
];

#[derive(Default)]
struct Picture {
    seq: u64,
    jpeg: Arc<Vec<u8>>,
    raw: Vec<u8>,
    width: u32,
    height: u32,
    note: &'static str,
    sharp: bool,
    changed: Option<Instant>,
}

#[derive(Default)]
struct Sound {
    log: Mutex<(u64, VecDeque<(u64, Arc<Vec<u8>>)>)>,
    ready: Condvar,
    ears: AtomicUsize,
    tapped: Mutex<Option<u32>>,
}

impl Sound {
    fn push(&self, pcm: &[u8]) {
        if pcm.is_empty() {
            return;
        }
        let mut log = self.log.lock().unwrap();
        log.0 += 1;
        let seq = log.0;
        log.1.push_back((seq, Arc::new(pcm.to_vec())));
        while log.1.len() > SOUND_KEEP {
            log.1.pop_front();
        }
        drop(log);
        self.ready.notify_all();
    }
}

pub struct Hooks {
    pub window: Box<dyn Fn() -> Option<(isize, String)> + Send + Sync>,
    pub process: Box<dyn Fn() -> Option<u32> + Send + Sync>,
    pub act: Box<dyn Fn(&str) -> Result<Value, String> + Send + Sync>,
    pub language: Box<dyn Fn() -> &'static str + Send + Sync>,
    pub notify: Box<dyn Fn(&Value) + Send + Sync>,
}

impl Hooks {
    fn of(shared: &Arc<Shared>) -> Hooks {
        let (for_window, for_language, for_notify) = (Arc::clone(shared), Arc::clone(shared), Arc::clone(shared));
        let (for_process, for_act) = (Arc::clone(shared), Arc::clone(shared));
        Hooks {
            window: Box::new(move || {
                let snap = for_window.snapshot();
                let name = if snap.shown_name.is_empty() { snap.game_name } else { snap.shown_name };
                (snap.detected && snap.hwnd != 0).then(|| (desktop::content_window(snap.hwnd), name))
            }),
            process: Box::new(move || {
                let snap = for_process.snapshot();
                (snap.detected && snap.pid != 0).then_some(snap.pid)
            }),
            act: Box::new(move |what| match what {
                "shot" => crate::screenshots::take(&for_act).map(|_| json!({})),
                "clip" => clip::flip(&for_act).map(|recording| json!({ "recording": recording })).map_err(|_| "clip".into()),
                "replay" => {
                    let shared = Arc::clone(&for_act);
                    std::thread::spawn(move || clip::save_replay(&shared));
                    Ok(json!({}))
                }
                _ => Err("bad".into()),
            }),
            language: Box::new(move || crate::lang::resolve(&for_language.config.lock().unwrap().str("language"))),
            notify: Box::new(move |status| for_notify.emit("remote", status)),
        }
    }
}

struct Server {
    hooks: Hooks,
    port: u16,
    stop: AtomicBool,
    picture: Mutex<Picture>,
    fresh: Condvar,
    wake: Mutex<bool>,
    woken: Condvar,
    seen: Mutex<HashMap<IpAddr, Instant>>,
    misses: Mutex<HashMap<IpAddr, u32>>,
    holding: Mutex<Option<(String, Instant)>>,
    width: AtomicU32,
    quality: AtomicU32,
    open: AtomicUsize,
    turn: Mutex<()>,
    sound: Arc<Sound>,
}

static SERVER: Mutex<Option<Arc<Server>>> = Mutex::new(None);

static KEY: Mutex<String> = Mutex::new(String::new());

fn key() -> String {
    let mut key = KEY.lock().unwrap();
    if key.is_empty() {
        *key = fresh_key();
    }
    key.clone()
}

fn fresh_key() -> String {
    crate::cloud::nonce()[..20].to_string()
}

fn key_file(shared: &Shared) -> PathBuf {
    shared.data_dir.join("remote-key")
}

fn keep_key(file: &Path) {
    let saved = std::fs::read_to_string(file).unwrap_or_default();
    let saved = saved.trim();
    let mut key = KEY.lock().unwrap();
    if saved.len() == 20 && saved.bytes().all(|b| b.is_ascii_hexdigit()) {
        *key = saved.to_string();
        return;
    }
    if key.is_empty() {
        *key = fresh_key();
    }
    let _ = std::fs::write(file, key.as_bytes());
}

pub fn start(shared: &Arc<Shared>) -> Result<Value, String> {
    keep_key(&key_file(shared));
    start_with(Hooks::of(shared), PORT)
}

pub fn new_link(shared: &Arc<Shared>) -> Value {
    let fresh = fresh_key();
    let _ = std::fs::write(key_file(shared), fresh.as_bytes());
    *KEY.lock().unwrap() = fresh;
    let Some(server) = SERVER.lock().unwrap().clone() else {
        return json!({ "running": false });
    };
    server.misses.lock().unwrap().clear();
    server.seen.lock().unwrap().clear();
    let status = server.status();
    (server.hooks.notify)(&status);
    status
}

fn start_with(hooks: Hooks, first_port: u16) -> Result<Value, String> {
    let mut slot = SERVER.lock().unwrap();
    if let Some(server) = slot.as_ref() {
        return Ok(server.status());
    }
    let listener = bind(first_port)?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let server = Arc::new(Server {
        hooks,
        port,
        stop: AtomicBool::new(false),
        picture: Mutex::new(Picture::default()),
        fresh: Condvar::new(),
        wake: Mutex::new(false),
        woken: Condvar::new(),
        seen: Mutex::new(HashMap::new()),
        misses: Mutex::new(HashMap::new()),
        holding: Mutex::new(None),
        width: AtomicU32::new(1920),
        quality: AtomicU32::new(88),
        open: AtomicUsize::new(0),
        turn: Mutex::new(()),
        sound: Arc::new(Sound::default()),
    });
    let for_accept = Arc::clone(&server);
    std::thread::Builder::new()
        .name("remote".into())
        .spawn(move || for_accept.accept(listener))
        .map_err(|e| e.to_string())?;
    let for_work = Arc::clone(&server);
    std::thread::Builder::new()
        .name("remote-frames".into())
        .spawn(move || for_work.work())
        .map_err(|e| e.to_string())?;
    *slot = Some(Arc::clone(&server));
    drop(slot);
    let status = server.status();
    (server.hooks.notify)(&status);
    Ok(status)
}

pub fn stop() {
    let Some(server) = SERVER.lock().unwrap().take() else {
        return;
    };
    server.stop.store(true, Ordering::SeqCst);
    server.fresh.notify_all();
    server.sound.ready.notify_all();
    server.poke();
    server.let_go();
    server.untap();
    (server.hooks.notify)(&json!({ "running": false }));
}

pub fn status() -> Value {
    match SERVER.lock().unwrap().as_ref() {
        Some(server) => server.status(),
        None => json!({ "running": false }),
    }
}

fn bind(first: u16) -> Result<TcpListener, String> {
    (first..first + 10)
        .chain([0])
        .find_map(|port| TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).ok())
        .ok_or_else(|| "Couldn't open a port for the phone.".to_string())
}

fn rank(ip: &Ipv4Addr) -> u8 {
    match ip.octets() {
        [192, 168, ..] => 0,
        [10, ..] => 1,
        _ => 2,
    }
}

fn lan_addresses() -> Vec<Ipv4Addr> {
    let mut found = Vec::new();
    if let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) {
        if socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).is_ok() {
            if let Ok(SocketAddr::V4(local)) = socket.local_addr() {
                found.push(*local.ip());
            }
        }
    }
    let mut others: Vec<Ipv4Addr> = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .and_then(|host| (host.as_str(), 0).to_socket_addrs().ok())
        .into_iter()
        .flatten()
        .filter_map(|addr| match addr.ip() {
            IpAddr::V4(ip) => Some(ip),
            IpAddr::V6(_) => None,
        })
        .collect();
    others.sort_by_key(rank);
    found.extend(others);
    let mut seen = Vec::new();
    found.retain(|ip| ip.is_private() && !seen.contains(ip) && {
        seen.push(*ip);
        true
    });
    found
}

fn allowed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v4| allowed(IpAddr::V4(v4))),
    }
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn strings(language: &str) -> Value {
    let ui = &crate::lang::data(language)["ui"];
    Value::Object(
        STRINGS
            .iter()
            .map(|text| (text.to_string(), json!(ui[*text].as_str().unwrap_or(text))))
            .collect::<Map<String, Value>>(),
    )
}

fn page(language: &str, locked: bool) -> String {
    let boot = json!({ "strings": strings(language), "lang": language, "locked": locked });
    PAGE.replace("\"__SHIORI__\"", &boot.to_string().replace("</", "<\\/"))
}

fn encode(width: u32, height: u32, bgra: &[u8], quality: u8, max_width: u32) -> Option<Vec<u8>> {
    if let Some(fast) = jpeg::encode(width, height, bgra, quality, max_width) {
        return Some(fast);
    }
    let mut rgb = vec![0u8; bgra.len() / 4 * 3];
    for (out, px) in rgb.chunks_exact_mut(3).zip(bgra.chunks_exact(4)) {
        out[0] = px[2];
        out[1] = px[1];
        out[2] = px[0];
    }
    let mut jpeg = Vec::with_capacity(rgb.len() / 10);
    JpegEncoder::new_with_quality(&mut jpeg, quality)
        .encode(&rgb, width, height, ExtendedColorType::Rgb8)
        .ok()?;
    Some(jpeg)
}

struct Request {
    method: String,
    path: String,
    query: Map<String, Value>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

impl Request {
    fn arg(&self, name: &str) -> &str {
        self.query.get(name).and_then(Value::as_str).unwrap_or("")
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut data = Vec::new();
    let mut buffer = [0u8; 4096];
    let end = loop {
        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        if data.len() > 16 * 1024 {
            return None;
        }
        let n = stream.read(&mut buffer).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..n]);
    };
    let head = String::from_utf8_lossy(&data[..end]).to_string();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split_whitespace();
    let method = first.next()?.to_string();
    let target = first.next()?.to_string();
    let headers: HashMap<String, String> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    let length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
        .min(8 * 1024);
    let mut body = data[end + 4..].to_vec();
    while body.len() < length {
        let n = stream.read(&mut buffer).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&buffer[..n]);
    }
    body.truncate(length);
    let path = target.split('?').next().unwrap_or("/").to_string();
    Some(Request {
        method,
        path,
        query: crate::cloud::query(&target),
        headers,
        body,
    })
}

fn respond(stream: &mut TcpStream, status: &str, kind: &str, body: &[u8], extra: &str) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n{extra}\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn open_stream(stream: &mut TcpStream) -> bool {
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\n\
              X-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
        )
        .is_ok()
}

fn send_chunk(stream: &mut TcpStream, body: &[u8]) -> bool {
    let mut chunk = format!("{:x}\r\n", body.len()).into_bytes();
    chunk.reserve(body.len() + 2);
    chunk.extend_from_slice(body);
    chunk.extend_from_slice(b"\r\n");
    stream.write_all(&chunk).and_then(|_| stream.flush()).is_ok()
}

fn respond_json(stream: &mut TcpStream, status: &str, value: &Value) {
    respond(stream, status, "application/json", value.to_string().as_bytes(), "");
}

const PAGE_POLICY: &str = "Content-Security-Policy: default-src 'none'; img-src 'self' blob: data:; \
     style-src 'self'; script-src 'self'; connect-src 'self'\r\n\
     X-Frame-Options: DENY\r\n";

impl Server {
    fn status(&self) -> Value {
        let urls: Vec<String> = lan_addresses()
            .iter()
            .map(|ip| format!("http://{ip}:{}/?k={}", self.port, key()))
            .collect();
        json!({
            "running": true,
            "port": self.port,
            "url": urls.first(),
            "urls": urls,
            "phones": self.phones(),
            "public": network::is_public(),
        })
    }

    fn phones(&self) -> usize {
        let mut seen = self.seen.lock().unwrap();
        seen.retain(|_, at| at.elapsed() < ACTIVE);
        seen.len()
    }

    fn language(&self) -> &'static str {
        (self.hooks.language)()
    }

    fn poke(&self) {
        *self.wake.lock().unwrap() = true;
        self.woken.notify_all();
    }

    fn nap(&self, time: Duration) {
        let mut woken = self.wake.lock().unwrap();
        if !*woken {
            woken = self.woken.wait_timeout(woken, time).unwrap().0;
        }
        *woken = false;
    }

    fn accept(self: Arc<Self>, listener: TcpListener) {
        while !self.stop.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, peer)) => {
                    if !allowed(peer.ip()) || self.open.load(Ordering::SeqCst) >= MAX_OPEN {
                        continue;
                    }
                    self.open.fetch_add(1, Ordering::SeqCst);
                    let server = Arc::clone(&self);
                    let spawned = std::thread::Builder::new().name("remote-client".into()).spawn(move || {
                        server.serve(stream, peer.ip());
                        server.open.fetch_sub(1, Ordering::SeqCst);
                    });
                    if spawned.is_err() {
                        self.open.fetch_sub(1, Ordering::SeqCst);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(5)),
                Err(_) => std::thread::sleep(Duration::from_millis(250)),
            }
        }
    }

    fn serve(&self, mut stream: TcpStream, ip: IpAddr) {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
        let Some(request) = read_request(&mut stream) else {
            return;
        };
        if request.path == "/favicon.ico" {
            return respond(&mut stream, "204 No Content", "text/plain", b"", "");
        }
        match request.path.as_str() {
            "/icon.png" => return respond(&mut stream, "200 OK", "image/png", ICON, ""),
            "/remote.css" => return respond(&mut stream, "200 OK", "text/css; charset=utf-8", STYLE.as_bytes(), ""),
            "/remote.js" => return respond(&mut stream, "200 OK", "text/javascript; charset=utf-8", SCRIPT.as_bytes(), ""),
            _ => {}
        }
        if self.misses.lock().unwrap().get(&ip).copied().unwrap_or(0) >= MAX_MISSES {
            return respond(&mut stream, "429 Too Many Requests", "text/plain", b"", "");
        }
        if !same(request.arg("k"), &key()) {
            *self.misses.lock().unwrap().entry(ip).or_insert(0) += 1;
            return if request.path == "/" {
                let body = page(self.language(), true);
                respond(&mut stream, "403 Forbidden", "text/html; charset=utf-8", body.as_bytes(), PAGE_POLICY)
            } else {
                respond(&mut stream, "403 Forbidden", "text/plain", b"", "")
            };
        }
        if let Some(origin) = request.headers.get("origin") {
            let host = request.headers.get("host").map(String::as_str).unwrap_or("");
            if origin.split("://").nth(1) != Some(host) {
                return respond(&mut stream, "403 Forbidden", "text/plain", b"", "");
            }
        }
        self.seen.lock().unwrap().insert(ip, Instant::now());
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/") => {
                let body = page(self.language(), false);
                respond(&mut stream, "200 OK", "text/html; charset=utf-8", body.as_bytes(), PAGE_POLICY);
            }
            ("GET", "/frame") => self.send_frame(&mut stream, &request),
            ("GET", "/stream") => self.stream_frames(&mut stream, &request, ip),
            ("GET", "/audio") => self.stream_sound(&mut stream, ip),
            ("GET", "/photo") => self.send_photo(&mut stream),
            ("POST", "/capture") => {
                let what: Value = serde_json::from_slice(&request.body).unwrap_or_default();
                match (self.hooks.act)(what["what"].as_str().unwrap_or("")) {
                    Ok(value) => respond_json(&mut stream, "200 OK", &value),
                    Err(error) => respond_json(&mut stream, "409 Conflict", &json!({ "error": error })),
                }
            }
            ("GET", "/state") => respond_json(&mut stream, "200 OK", &self.state()),
            ("POST", "/input") => match self.input(&request) {
                Ok(()) => respond(&mut stream, "204 No Content", "text/plain", b"", ""),
                Err(error) => respond_json(&mut stream, "409 Conflict", &json!({ "error": error })),
            },
            _ => respond(&mut stream, "404 Not Found", "text/plain", b"", ""),
        }
    }

    fn state(&self) -> Value {
        json!({
            "game": (self.hooks.window)().map(|(_, name)| name).unwrap_or_default(),
            "holding": self.holding.lock().unwrap().as_ref().map(|(key, _)| key.clone()),
            "clip": clip::state(),
        })
    }

    fn send_photo(&self, stream: &mut TcpStream) {
        let photo = (self.hooks.window)()
            .and_then(|(window, _)| capture::grab(window, 8192, 8192).ok())
            .and_then(|grab| encode(grab.width, grab.height, &grab.bgra, 95, 0));
        match photo {
            Some(jpeg) => {
                let name = chrono::Local::now().format("Shiori %Y-%m-%d %H-%M-%S.jpg");
                respond(stream, "200 OK", "image/jpeg", &jpeg, &format!("Content-Disposition: inline; filename=\"{name}\"\r\n"));
            }
            None => respond(stream, "409 Conflict", "text/plain", b"", ""),
        }
    }

    fn tune(&self, request: &Request) {
        if let Ok(width) = request.arg("w").parse::<u32>() {
            self.width.store(width.clamp(480, 2560), Ordering::SeqCst);
        }
        if let Ok(quality) = request.arg("q").parse::<u32>() {
            let quality = quality.clamp(40, 95);
            if self.quality.swap(quality, Ordering::SeqCst) != quality {
                self.picture.lock().unwrap().raw.clear();
            }
        }
    }

    fn stream_frames(&self, stream: &mut TcpStream, request: &Request, ip: IpAddr) {
        self.tune(request);
        if !open_stream(stream) {
            return;
        }
        self.poke();
        let mut after = 0u64;
        while !self.stop.load(Ordering::SeqCst) {
            self.seen.lock().unwrap().insert(ip, Instant::now());
            let (seq, note, jpeg) = {
                let deadline = Instant::now() + Duration::from_secs(1);
                let mut picture = self.picture.lock().unwrap();
                while picture.seq <= after && !self.stop.load(Ordering::SeqCst) {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    picture = self.fresh.wait_timeout(picture, left).unwrap().0;
                }
                let jpeg = if picture.seq > after { Arc::clone(&picture.jpeg) } else { Arc::new(Vec::new()) };
                (picture.seq, picture.note, jpeg)
            };
            let mut message = Vec::with_capacity(jpeg.len() + note.len() + 5);
            message.push(note.len() as u8);
            message.extend_from_slice(note.as_bytes());
            message.extend_from_slice(&(jpeg.len() as u32).to_be_bytes());
            message.extend_from_slice(&jpeg);
            if !send_chunk(stream, &message) {
                break;
            }
            after = seq;
        }
    }

    fn stream_sound(&self, stream: &mut TcpStream, ip: IpAddr) {
        if !open_stream(stream) {
            return;
        }
        self.sound.ears.fetch_add(1, Ordering::SeqCst);
        let mut after = self.sound.log.lock().unwrap().0;
        while !self.stop.load(Ordering::SeqCst) {
            self.seen.lock().unwrap().insert(ip, Instant::now());
            self.retap();
            let mut message = vec![0u8; 4];
            {
                let deadline = Instant::now() + Duration::from_millis(500);
                let mut log = self.sound.log.lock().unwrap();
                while log.0 <= after && !self.stop.load(Ordering::SeqCst) {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    log = self.sound.ready.wait_timeout(log, left).unwrap().0;
                }
                for (seq, chunk) in &log.1 {
                    if *seq > after {
                        message.extend_from_slice(chunk);
                    }
                }
                after = log.0;
            }
            let length = (message.len() - 4) as u32;
            message[..4].copy_from_slice(&length.to_be_bytes());
            if !send_chunk(stream, &message) {
                break;
            }
        }
        if self.sound.ears.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.untap();
        }
    }

    fn retap(&self) {
        let pid = (self.hooks.process)();
        let mut tapped = self.sound.tapped.lock().unwrap();
        if *tapped == pid {
            return;
        }
        if tapped.take().is_some() {
            clip::untap_audio(EAR);
        }
        if let Some(pid) = pid {
            let sound = Arc::clone(&self.sound);
            clip::tap_audio(pid, EAR, Arc::new(move |pcm: &[u8]| sound.push(pcm)));
            *tapped = Some(pid);
        }
    }

    fn untap(&self) {
        if self.sound.tapped.lock().unwrap().take().is_some() {
            clip::untap_audio(EAR);
        }
    }

    fn send_frame(&self, stream: &mut TcpStream, request: &Request) {
        let after: u64 = request.arg("after").parse().unwrap_or(0);
        self.tune(request);
        self.poke();
        let deadline = Instant::now() + FRAME_WAIT;
        let mut picture = self.picture.lock().unwrap();
        while picture.seq <= after && !self.stop.load(Ordering::SeqCst) {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            picture = self.fresh.wait_timeout(picture, left).unwrap().0;
        }
        let extra = format!("X-Seq: {}\r\nX-Note: {}\r\n", picture.seq, picture.note);
        if picture.seq > after && !picture.jpeg.is_empty() {
            let jpeg = Arc::clone(&picture.jpeg);
            drop(picture);
            respond(stream, "200 OK", "image/jpeg", &jpeg, &extra);
        } else {
            drop(picture);
            respond(stream, "204 No Content", "text/plain", b"", &extra);
        }
    }

    fn work(self: Arc<Self>) {
        let mut phones = 0;
        let mut changed_at: Option<Instant> = None;
        while !self.stop.load(Ordering::SeqCst) {
            self.drop_stale_hold();
            let now = self.phones();
            if now != phones {
                phones = now;
                (self.hooks.notify)(&self.status());
            }
            if phones == 0 {
                self.nap(Duration::from_millis(250));
                continue;
            }
            let started = Instant::now();
            if self.capture() {
                changed_at = Some(Instant::now());
            } else {
                self.sharpen();
            }
            let busy = changed_at.is_some_and(|at| at.elapsed() < Duration::from_secs(3));
            self.nap((if busy { FAST } else { IDLE }).saturating_sub(started.elapsed()));
        }
        self.let_go();
        self.untap();
    }

    fn settings(&self, moving: bool) -> (u8, u32) {
        let quality = self.quality.load(Ordering::SeqCst);
        if moving {
            (quality.min(MOTION_QUALITY) as u8, MOTION_WIDTH)
        } else {
            (quality as u8, 0)
        }
    }

    fn sharpen(&self) {
        let mut picture = self.picture.lock().unwrap();
        if picture.sharp
            || picture.raw.is_empty()
            || !picture.note.is_empty()
            || !picture.changed.is_some_and(|at| at.elapsed() >= SETTLE)
        {
            return;
        }
        picture.sharp = true;
        let (quality, _) = self.settings(false);
        let Some(jpeg) = encode(picture.width, picture.height, &picture.raw, quality, 0) else {
            return;
        };
        picture.seq += 1;
        picture.jpeg = Arc::new(jpeg);
        drop(picture);
        self.fresh.notify_all();
    }

    fn capture(&self) -> bool {
        let Some((window, _)) = (self.hooks.window)() else {
            return self.note("nogame");
        };
        let width = self.width.load(Ordering::SeqCst) as i32;
        match capture::grab(window, width, width * 3 / 4) {
            Ok(grab) => self.publish(grab),
            Err(reason) => self.note(match reason.as_str() {
                "minimized" => "minimized",
                "gone" => "nogame",
                _ => "blocked",
            }),
        }
    }

    fn publish(&self, grab: capture::Grab) -> bool {
        let moving = {
            let picture = self.picture.lock().unwrap();
            if picture.note.is_empty()
                && picture.width == grab.width
                && picture.height == grab.height
                && picture.raw == grab.bgra
            {
                return false;
            }
            picture.changed.is_some_and(|at| at.elapsed() < MOTION)
        };
        let (quality, max_width) = self.settings(moving);
        let Some(jpeg) = encode(grab.width, grab.height, &grab.bgra, quality, max_width) else {
            return false;
        };
        let sharp = quality == self.settings(false).0 && (max_width == 0 || grab.width <= max_width);
        let mut picture = self.picture.lock().unwrap();
        picture.seq += 1;
        picture.jpeg = Arc::new(jpeg);
        picture.raw = grab.bgra;
        picture.width = grab.width;
        picture.height = grab.height;
        picture.note = "";
        picture.sharp = sharp;
        picture.changed = Some(Instant::now());
        drop(picture);
        self.fresh.notify_all();
        true
    }

    fn note(&self, note: &'static str) -> bool {
        let mut picture = self.picture.lock().unwrap();
        if picture.note == note {
            return false;
        }
        picture.note = note;
        picture.seq += 1;
        if note == "nogame" {
            picture.jpeg = Arc::new(Vec::new());
            picture.raw.clear();
        }
        drop(picture);
        self.fresh.notify_all();
        true
    }

    fn input(&self, request: &Request) -> Result<(), String> {
        let action: Value = serde_json::from_slice(&request.body).map_err(|_| "bad".to_string())?;
        let (window, _) = (self.hooks.window)().ok_or("nogame")?;
        let number = |name: &str| action[name].as_f64().filter(|n| n.is_finite());
        let text = |name: &str| action[name].as_str().unwrap_or("");
        let turn = self.turn.lock().unwrap();
        let result = match text("do") {
            "tap" => control::click(
                window,
                number("x").ok_or("bad")?,
                number("y").ok_or("bad")?,
                control::Button::Left,
            ),
            "menu" => control::click(
                window,
                number("x").unwrap_or(0.5),
                number("y").unwrap_or(0.5),
                control::Button::Right,
            ),
            "wheel" => control::wheel(window, number("dy").unwrap_or(0.0).clamp(-10.0, 10.0) as i32),
            "key" => control::press(window, text("key")),
            "hold" => self.hold(window, text("key"), action["on"].as_bool().unwrap_or(false)),
            "text" => control::type_text(window, text("text")),
            "show" => control::focus(window),
            _ => Err("bad".into()),
        };
        drop(turn);
        self.poke();
        result
    }

    fn hold(&self, window: isize, key: &str, on: bool) -> Result<(), String> {
        if !matches!(key, "ctrl" | "shift") {
            return Err("bad".into());
        }
        let mut holding = self.holding.lock().unwrap();
        if !on {
            if let Some((held, _)) = holding.take() {
                control::hold(window, &held, false)?;
            }
            return Ok(());
        }
        if holding.as_ref().map(|(held, _)| held.as_str()) != Some(key) {
            if let Some((held, _)) = holding.take() {
                let _ = control::hold(window, &held, false);
            }
            control::hold(window, key, true)?;
        }
        *holding = Some((key.to_string(), Instant::now() + HOLD_FOR));
        Ok(())
    }

    fn drop_stale_hold(&self) {
        let mut holding = self.holding.lock().unwrap();
        if holding.as_ref().is_some_and(|(_, until)| Instant::now() > *until) {
            if let Some((held, _)) = holding.take() {
                let _ = control::hold(0, &held, false);
            }
        }
    }

    fn let_go(&self) {
        if let Some((held, _)) = self.holding.lock().unwrap().take() {
            let _ = control::hold(0, &held, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_home_networks_get_in() {
        assert!(allowed("192.168.1.20".parse().unwrap()));
        assert!(allowed("10.0.0.5".parse().unwrap()));
        assert!(allowed("172.20.3.4".parse().unwrap()));
        assert!(allowed("127.0.0.1".parse().unwrap()));
        assert!(allowed("::ffff:192.168.1.9".parse().unwrap()));
        assert!(!allowed("8.8.8.8".parse().unwrap()));
        assert!(!allowed("2001:4860::8888".parse().unwrap()));
        assert!(!allowed("::ffff:1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn keys_compare_whole() {
        assert!(same("abc123", "abc123"));
        assert!(!same("abc123", "abc124"));
        assert!(!same("abc", "abc123"));
        assert!(!same("", "abc"));
        assert_eq!(key().len(), 20);
        assert_eq!(key(), key());
    }

    #[test]
    fn the_page_gets_its_words() {
        let html = page("en", false);
        assert!(!html.contains("__SHIORI__"));
        assert!(html.contains("\"locked\":false"));
        assert!(html.contains("Connecting to Shiori"));
        assert!(html.contains("href=\"/remote.css\"") && html.contains("src=\"/remote.js\""));
        assert!(!html.contains("<style") && SCRIPT.contains("getElementById(\"boot\")") && STYLE.contains("#bar"));
        let french = strings("fr");
        for text in STRINGS {
            assert!(french[text].is_string(), "{text}");
        }
    }

    #[test]
    fn frames_are_jpeg() {
        let grab = capture::Grab { width: 4, height: 2, bgra: vec![200; 32] };
        let jpeg = encode(grab.width, grab.height, &grab.bgra, 88, 0).unwrap();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    }

    #[test]
    #[ignore]
    fn live() {
        let window: isize = std::env::var("REMOTE_WINDOW").unwrap().parse().unwrap();
        let seconds: u64 = std::env::var("REMOTE_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(60);
        let hooks = Hooks {
            window: Box::new(move || Some((window, "Test VN".to_string()))),
            process: Box::new(|| std::env::var("REMOTE_PID").ok().and_then(|p| p.parse().ok())),
            act: Box::new(|what| Ok(json!({ "did": what }))),
            language: Box::new(|| match std::env::var("REMOTE_LANG").as_deref() {
                Ok("fr") => "fr",
                _ => "en",
            }),
            notify: Box::new(|status| println!("{status}")),
        };
        let status = start_with(hooks, 47290).unwrap();
        println!("KEY={}", key());
        println!("{status}");
        std::thread::sleep(Duration::from_secs(seconds));
        stop();
    }

    #[test]
    fn requests_are_read() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = std::thread::spawn(move || {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream
                .write_all(b"POST /input?k=abc&x=1 HTTP/1.1\r\nHost: pc:47210\r\nContent-Length: 13\r\n\r\n{\"do\":\"show\"}")
                .unwrap();
        });
        let (mut stream, _) = listener.accept().unwrap();
        let request = read_request(&mut stream).unwrap();
        client.join().unwrap();
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/input");
        assert_eq!(request.arg("k"), "abc");
        assert_eq!(request.headers["host"], "pc:47210");
        assert_eq!(request.body, b"{\"do\":\"show\"}");
    }
}
