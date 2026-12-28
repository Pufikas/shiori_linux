use std::fs::File;
use std::io::{Read, Write};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const REPO: &str = "lennmoe/shiori";
pub const CURRENT: &str = env!("CARGO_PKG_VERSION");

fn http() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent(format!("ShioriRPC/{CURRENT}"))
        .timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
}

pub(crate) fn get_json(url: &str) -> Result<Value, String> {
    http()
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json())
        .map_err(|e| e.to_string())
}

pub fn parse_version(tag: &str) -> Vec<u64> {
    let digits = tag.trim().trim_start_matches(['v', 'V']);
    let end = digits
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(digits.len());
    let mut parts = Vec::new();
    for piece in digits[..end].split('.') {
        match piece.parse() {
            Ok(n) => parts.push(n),
            Err(_) => break,
        }
    }
    parts
}

pub fn is_newer(tag: &str, current: &str) -> bool {
    let mut new = parse_version(tag);
    let mut cur = parse_version(current);
    if new.is_empty() {
        return false;
    }
    let width = new.len().max(cur.len());
    new.resize(width, 0);
    cur.resize(width, 0);
    new > cur
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
    pub notes: String,
    pub page: String,
}

pub fn latest(pick: impl Fn(&[&str]) -> Option<usize>) -> Result<Option<Release>, String> {
    let data = get_json(&format!(
        "https://api.github.com/repos/{REPO}/releases/latest"
    ))?;

    let tag = data["tag_name"].as_str().unwrap_or("");
    let draft = data["draft"].as_bool().unwrap_or(false);
    let prerelease = data["prerelease"].as_bool().unwrap_or(false);
    if draft || prerelease || !is_newer(tag, CURRENT) {
        return Ok(None);
    }

    let assets = data["assets"].as_array().cloned().unwrap_or_default();
    let names: Vec<&str> = assets
        .iter()
        .map(|asset| asset["name"].as_str().unwrap_or(""))
        .collect();
    let Some(asset) = pick(&names).map(|i| &assets[i]) else {
        return Ok(None);
    };

    let digest = asset["digest"].as_str().unwrap_or("");
    Ok(Some(Release {
        version: tag.trim_start_matches(['v', 'V']).to_string(),
        url: asset["browser_download_url"]
            .as_str()
            .unwrap_or("")
            .to_string(),
        size: asset["size"].as_u64().unwrap_or(0),
        sha256: digest.strip_prefix("sha256:").unwrap_or("").to_lowercase(),
        notes: data["body"].as_str().unwrap_or("").trim().to_string(),
        page: data["html_url"].as_str().unwrap_or("").to_string(),
    }))
}

const CORRUPTED: &str = "the downloaded file is incomplete or corrupted";

pub fn fetch_into(release: &Release, file: &mut File) -> Result<(), String> {
    if !release.url.starts_with(&format!("https://github.com/{REPO}/releases/download/")) {
        return Err("the update link doesn't point to the official releases".into());
    }
    if release.sha256.len() != 64 {
        return Err(CORRUPTED.into());
    }
    let mut response = reqwest::blocking::Client::builder()
        .user_agent(format!("ShioriRPC/{CURRENT}"))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(|e| e.to_string())?
        .get(&release.url)
        .send()
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;

    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let read = response.read(&mut chunk).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&chunk[..read]);
        file.write_all(&chunk[..read]).map_err(|e| e.to_string())?;
        size += read as u64;
    }
    file.sync_all().map_err(|e| e.to_string())?;

    let hash: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let wrong_size = release.size > 0 && size != release.size;
    if wrong_size || hash != release.sha256 {
        return Err(CORRUPTED.into());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct Notes {
    pub version: String,
    pub date: String,
    pub body: String,
}

pub fn release_notes() -> Result<Vec<Notes>, String> {
    let data = get_json(&format!(
        "https://api.github.com/repos/{REPO}/releases?per_page=30"
    ))?;

    let mut notes: Vec<Notes> = data
        .as_array()
        .into_iter()
        .flatten()
        .filter(|rel| !rel["draft"].as_bool().unwrap_or(false))
        .filter(|rel| !rel["prerelease"].as_bool().unwrap_or(false))
        .filter(|rel| !parse_version(rel["tag_name"].as_str().unwrap_or("")).is_empty())
        .map(|rel| Notes {
            version: rel["tag_name"]
                .as_str()
                .unwrap_or("")
                .trim_start_matches(['v', 'V'])
                .to_string(),
            date: rel["published_at"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(10)
                .collect(),
            body: rel["body"].as_str().unwrap_or("").to_string(),
        })
        .collect();

    notes.sort_by(|a, b| parse_version(&b.version).cmp(&parse_version(&a.version)));
    Ok(notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_like_python() {
        assert!(is_newer("v1.2.1", "1.2.0"));
        assert!(!is_newer("1.2.1", "1.2.1"));
        assert!(is_newer("v1.10.0", "1.9.3"));
        assert!(!is_newer("v1.2", "1.2.0"));
        assert!(is_newer("1.2.0.1", "1.2"));
        assert!(!is_newer("v1.1.0", "1.2.0"));
        assert!(!is_newer("vn", "1.2.0"));
    }
}
