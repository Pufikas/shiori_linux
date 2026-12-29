use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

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
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || serve(stream));
        }
    });
    Some(port)
}

fn reply(stream: &mut TcpStream, status: &str, headers: &str) {
    let _ = write!(stream, "HTTP/1.1 {status}\r\n{headers}Connection: close\r\n\r\n");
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

fn serve(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(clone) = stream.try_clone() else { return };
    let mut reader = BufReader::new(clone.take(16 * 1024));

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let (Some(method), Some(target)) = (parts.next(), parts.next()) else { return };

    let mut range_header = None;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("range") {
                range_header = Some(value.trim().to_string());
            }
        }
    }
    if method != "GET" {
        return reply(&mut stream, "405 Method Not Allowed", "Content-Length: 0\r\n");
    }

    let id = target.split('?').next().unwrap_or("").trim_start_matches('/');
    let path = FILES.lock().unwrap().get(id).cloned();
    let opened = path.and_then(|p| {
        let file = File::open(p).ok()?;
        let size = file.metadata().ok()?.len();
        (size > 0).then_some((file, size))
    });
    let Some((mut file, size)) = opened else {
        return reply(&mut stream, "404 Not Found", "Content-Length: 0\r\n");
    };

    let range = range_header.and_then(|h| parse_range(&h, size));
    let (start, end) = range.unwrap_or((0, size - 1));
    let len = end - start + 1;
    if file.seek(SeekFrom::Start(start)).is_err() {
        return reply(&mut stream, "500 Internal Server Error", "Content-Length: 0\r\n");
    }

    let (status, content_range) = match range {
        Some(_) => ("206 Partial Content", format!("Content-Range: bytes {start}-{end}/{size}\r\n")),
        None => ("200 OK", String::new()),
    };
    let headers = format!(
        "Content-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {len}\r\n{content_range}"
    );
    reply(&mut stream, status, &headers);
    let _ = std::io::copy(&mut file.take(len), &mut stream);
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

    #[test]
    fn serves_a_range_and_hides_unknown_ids() {
        let path = std::env::temp_dir().join("shiori-media-test.mp4");
        std::fs::write(&path, b"0123456789").unwrap();
        FILES.lock().unwrap().insert("testid".into(), path.clone());
        let port = start().unwrap();

        let get = |id: &str, extra: &str| {
            let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            write!(s, "GET /{id} HTTP/1.1\r\nHost: x\r\n{extra}\r\n").unwrap();
            let mut out = Vec::new();
            s.read_to_end(&mut out).unwrap();
            String::from_utf8_lossy(&out).into_owned()
        };

        let ok = get("testid", "Range: bytes=2-5\r\n");
        assert!(ok.starts_with("HTTP/1.1 206"));
        assert!(ok.ends_with("2345"));
        assert!(get("nope", "").starts_with("HTTP/1.1 404"));
        let _ = std::fs::remove_file(path);
    }
}