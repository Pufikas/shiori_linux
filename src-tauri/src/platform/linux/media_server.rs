use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};

use tiny_http::{Header, Request, Response, Server, StatusCode};

use crate::state::Shared;

static PORT: OnceLock<Option<u16>> = OnceLock::new();
static FILES: LazyLock<Mutex<HashMap<String, PathBuf>>> = LazyLock::new(Default::default);

pub fn url_for(shared: &Arc<Shared>, path: &str) -> Result<String, String> {
    let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    let is_mp4 = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4"));
    if !is_mp4 || !inside_root(shared, &path) {
        return Err("that file can't be played".into());
    }
    let port = (*PORT.get_or_init(start)).ok_or("couldn't start the media server")?;

    let mut files = FILES.lock().unwrap();
    let id = match files.iter().find(|(_, p)| **p == path) {
        Some((id, _)) => id.clone(),
        None => {
            let id = random_id()?;
            files.insert(id.clone(), path);
            id
        }
    };
    Ok(format!("http://127.0.0.1:{port}/{id}"))
}

fn random_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn start() -> Option<u16> {
    let server = Server::http("127.0.0.1:0").ok()?;
    let port = server.server_addr().to_ip()?.port();
    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            std::thread::spawn(move || serve(request));
        }
    });
    Some(port)
}

fn inside_root(shared: &Shared, path: &Path) -> bool {
    let cfg = shared.config.lock().unwrap();
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    std::iter::once(crate::screenshots::root(&cfg))
        .chain(crate::screenshots::other_roots(&cfg))
        .any(|root| path.starts_with(canon(&root)))
}

fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = header.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if a.is_empty() {
        (size.saturating_sub(b.parse().ok()?), size - 1)
    } else {
        let end = if b.is_empty() { size - 1 } else { b.parse::<u64>().ok()?.min(size - 1) };
        (a.parse().ok()?, end)
    };
    (start <= end && end < size).then_some((start, end))
}

fn serve(request: Request) {
    let id = request.url().trim_start_matches('/').to_string();
    let path = FILES.lock().unwrap().get(&id).cloned();
    let opened = path.and_then(|p| {
        let file = File::open(p).ok()?;
        let size = file.metadata().ok()?.len();
        (size > 0).then_some((file, size))
    });
    let Some((mut file, size)) = opened else {
        let _ = request.respond(Response::empty(StatusCode(404)));
        return;
    };

    let range = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .and_then(|h| parse_range(h.value.as_str(), size));
    let (start, end) = range.unwrap_or((0, size - 1));
    let len = end - start + 1;
    if file.seek(SeekFrom::Start(start)).is_err() {
        let _ = request.respond(Response::empty(StatusCode(500)));
        return;
    }

    let header = |k: &str, v: &str| Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap();
    let mut headers = vec![header("Content-Type", "video/mp4"), header("Accept-Ranges", "bytes")];
    if range.is_some() {
        headers.push(header("Content-Range", &format!("bytes {start}-{end}/{size}")));
    }
    let status = StatusCode(if range.is_some() { 206 } else { 200 });
    let _ = request.respond(Response::new(status, headers, file.take(len), Some(len as usize), None));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-5000", 1000), Some((0, 999)));
    }

    #[test]
    fn rejects_bad_ranges() {
        assert_eq!(parse_range("bytes=900-100", 1000), None);
        assert_eq!(parse_range("bytes=2000-", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=abc-", 1000), None);
    }

    #[test]
    fn suffix_range_longer_than_the_file_returns_the_whole_file() {
        assert_eq!(parse_range("bytes=-5000", 1000), Some((0, 999)));
    }
}