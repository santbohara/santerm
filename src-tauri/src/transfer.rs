//! Uploads and downloads, with progress events and cancellation.
//!
//! Each top-level item (a file or a folder) is one transfer. Folders are copied
//! recursively; symlinked folders are not followed.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::{AppError, Result};
use crate::model::{TransferDirection, TransferEvent, TransferState};
use crate::sftp::{basename, join};
use crate::state::{Events, Shared};

const CHUNK: usize = 256 * 1024;
const EMIT_EVERY: Duration = Duration::from_millis(100);
/// Folder trees deeper than this are refused.
const MAX_DEPTH: usize = 128;

fn too_deep() -> AppError {
    AppError::msg(format!("Folders are nested more than {MAX_DEPTH} levels deep, so this was stopped."))
}

/// A server-supplied name as a safe local file name, or `None`. Names like
/// `../../.bashrc` must never leave the chosen folder.
pub(crate) fn safe_local_name(name: &str) -> Option<String> {
    safe_name_for(name, cfg!(windows))
}

fn safe_name_for(name: &str, windows: bool) -> Option<String> {
    if name.is_empty() || name == "." || name == ".." || name.len() > 255 {
        return None;
    }
    // Separators of either kind, NUL and other control characters, on every OS.
    if name.chars().any(|c| c == '/' || c == '\\' || c.is_control()) {
        return None;
    }
    if windows {
        if name.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')) {
            return None;
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return None;
        }
        let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_uppercase();
        const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
        let numbered = |prefix: &str| {
            stem.strip_prefix(prefix)
                .is_some_and(|n| n.len() == 1 && matches!(n.as_bytes()[0], b'1'..=b'9'))
        };
        if RESERVED.contains(&stem.as_str()) || numbered("COM") || numbered("LPT") {
            return None;
        }
    }
    Some(name.to_string())
}

fn unsafe_name(name: &str) -> AppError {
    AppError::msg(format!(
        "The server listed a file named \u{201c}{}\u{201d}, which isn't safe to save on this computer. The download was stopped.",
        name.escape_debug()
    ))
}

struct Progress {
    events: Arc<dyn Events>,
    id: String,
    conn_id: String,
    direction: TransferDirection,
    name: String,
    bytes: u64,
    total: u64,
    last_emit: Instant,
    cancel: Arc<AtomicBool>,
}

impl Progress {
    fn event(&self, state: TransferState, error: Option<String>) -> TransferEvent {
        TransferEvent {
            id: self.id.clone(),
            conn_id: self.conn_id.clone(),
            direction: self.direction,
            name: self.name.clone(),
            bytes: self.bytes,
            total: self.total.max(self.bytes),
            state,
            error,
        }
    }

    fn emit(&mut self, state: TransferState, error: Option<String>) {
        self.last_emit = Instant::now();
        self.events.transfer(&self.event(state, error));
    }

    fn add(&mut self, n: u64) {
        self.bytes += n;
        if self.last_emit.elapsed() >= EMIT_EVERY {
            self.emit(TransferState::Running, None);
        }
    }

    fn check_cancel(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(AppError::Cancelled)
        } else {
            Ok(())
        }
    }
}

pub fn cancel(state: &Shared, transfer_id: &str) {
    if let Some(flag) = state.transfers.lock().unwrap().get(transfer_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Runs one top-level transfer to completion in the background.
fn spawn_transfer<F, Fut>(
    events: &Arc<dyn Events>,
    state: &Shared,
    conn_id: &str,
    direction: TransferDirection,
    name: String,
    work: F,
) where
    F: FnOnce(Progress) -> Fut + Send + 'static,
    Fut: Future<Output = (Progress, Result<()>)> + Send + 'static,
{
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    state.transfers.lock().unwrap().insert(id.clone(), cancel.clone());

    let mut progress = Progress {
        events: events.clone(),
        id: id.clone(),
        conn_id: conn_id.to_string(),
        direction,
        name,
        bytes: 0,
        total: 0,
        last_emit: Instant::now(),
        cancel,
    };
    progress.emit(TransferState::Running, None);

    let state = state.clone();
    tokio::spawn(async move {
        let (mut progress, result) = work(progress).await;
        match result {
            Ok(()) => progress.emit(TransferState::Done, None),
            Err(AppError::Cancelled) => progress.emit(TransferState::Cancelled, None),
            Err(e) => progress.emit(TransferState::Error, Some(e.to_string())),
        }
        state.transfers.lock().unwrap().remove(&id);
    });
}

// Download

/// Asks where to save, then downloads each path in the background.
pub async fn download(
    app: AppHandle,
    events: Arc<dyn Events>,
    state: Shared,
    conn_id: String,
    paths: Vec<String>,
) -> Result<()> {
    state.conn(&conn_id)?; // fail early if the session is gone

    let picker = app.clone();
    let dest = tokio::task::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .set_title("Choose where to save")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?
    .and_then(|p| p.into_path().ok());

    let Some(dest) = dest else { return Ok(()) };
    download_to(events, state, conn_id, paths, dest).await
}

/// Starts a background download of each remote path into `dest`.
pub async fn download_to(
    events: Arc<dyn Events>,
    state: Shared,
    conn_id: String,
    paths: Vec<String>,
    dest: PathBuf,
) -> Result<()> {
    let sftp = state.conn(&conn_id)?.sftp().await?;
    for path in paths {
        let sftp = sftp.clone();
        let dest = dest.clone();
        let name = basename(&path).to_string();
        spawn_transfer(&events, &state, &conn_id, TransferDirection::Download, name, move |mut p| async move {
            let result = download_item(&sftp, &path, &dest, &mut p).await;
            (p, result)
        });
    }
    Ok(())
}

async fn download_item(sftp: &SftpSession, remote: &str, dest_dir: &Path, p: &mut Progress) -> Result<()> {
    // `metadata` follows symlinks: a link the user picked is fetched as its target.
    let meta = sftp.metadata(remote.to_string()).await?;
    let name = safe_local_name(basename(remote)).ok_or_else(|| unsafe_name(basename(remote)))?;
    let local = unique_path(dest_dir.join(name));

    if meta.file_type().is_dir() {
        tokio::fs::create_dir_all(&local).await?;
        p.total = measure_remote(sftp, remote.to_string(), 0).await.unwrap_or(0);
        p.emit(TransferState::Running, None);
        download_dir(sftp, remote.to_string(), local, 0, p).await
    } else {
        p.total = meta.size.unwrap_or(0);
        p.emit(TransferState::Running, None);
        download_file(sftp, remote, &local, p).await
    }
}

fn download_dir<'a>(
    sftp: &'a SftpSession,
    remote: String,
    local: PathBuf,
    depth: usize,
    p: &'a mut Progress,
) -> Pin<Box<dyn Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(too_deep());
        }
        for item in sftp.read_dir(remote.clone()).await? {
            p.check_cancel()?;
            let name = item.file_name().to_string();
            if name == "." || name == ".." {
                continue;
            }
            let safe = safe_local_name(&name).ok_or_else(|| unsafe_name(&name))?;
            let remote_path = join(&remote, &name);
            // Files never overwrite anything (and never follow a link): a name
            // that is taken, e.g. by a case-insensitive twin, gets a number.
            let local_path = local.join(&safe);
            match item.file_type() {
                FileType::Dir => {
                    tokio::fs::create_dir_all(&local_path).await?;
                    download_dir(sftp, remote_path, local_path, depth + 1, p).await?;
                }
                FileType::File => download_file(sftp, &remote_path, &unique_path(local_path), p).await?,
                FileType::Symlink => {
                    // Links to files are fetched; links to folders are skipped.
                    if let Ok(target) = sftp.metadata(remote_path.clone()).await {
                        if target.file_type().is_file() {
                            download_file(sftp, &remote_path, &unique_path(local_path), p).await?;
                        }
                    }
                }
                FileType::Other => {}
            }
        }
        Ok(())
    })
}

async fn download_file(sftp: &SftpSession, remote: &str, local: &Path, p: &mut Progress) -> Result<()> {
    let mut src = sftp.open(remote.to_string()).await?;
    // `create_new` refuses to touch an existing file or follow a link planted at this path.
    let mut dst = tokio::fs::OpenOptions::new().write(true).create_new(true).open(local).await?;
    let mut buf = vec![0u8; CHUNK];

    let result: Result<()> = async {
        loop {
            p.check_cancel()?;
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await?;
            p.add(n as u64);
        }
        dst.flush().await?;
        Ok(())
    }
    .await;

    drop(dst);
    if result.is_err() {
        // Don't leave a half-written file behind.
        let _ = tokio::fs::remove_file(local).await;
    }
    result
}

fn measure_remote<'a>(
    sftp: &'a SftpSession,
    path: String,
    depth: usize,
) -> Pin<Box<dyn Future<Output = Result<u64>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(too_deep());
        }
        let mut total = 0;
        for item in sftp.read_dir(path.clone()).await? {
            let name = item.file_name().to_string();
            if name == "." || name == ".." {
                continue;
            }
            match item.file_type() {
                FileType::Dir => total += measure_remote(sftp, join(&path, &name), depth + 1).await?,
                FileType::File => total += item.metadata().size.unwrap_or(0),
                _ => {}
            }
        }
        Ok(total)
    })
}

/// `name`, or `name (1)`, `name (2)`... if it already exists locally, so a
/// download never overwrites someone's file.
fn unique_path(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let parent = path.parent().map(Path::to_path_buf).unwrap_or_default();
    (1..)
        .map(|n| parent.join(format!("{stem} ({n}){ext}")))
        .find(|candidate| !candidate.exists())
        .expect("an unused name always exists")
}

// Upload

/// Uploads `local_paths` into `remote_dir`. With no paths given, asks with a
/// native file (or folder) picker.
pub async fn upload(
    app: AppHandle,
    events: Arc<dyn Events>,
    state: Shared,
    conn_id: String,
    remote_dir: String,
    local_paths: Option<Vec<String>>,
    pick_folder: bool,
) -> Result<()> {
    state.conn(&conn_id)?; // fail early if the session is gone

    let locals: Vec<PathBuf> = match local_paths {
        Some(paths) => paths.into_iter().map(PathBuf::from).collect(),
        None => {
            let picker = app.clone();
            tokio::task::spawn_blocking(move || {
                let dialog = picker.dialog().file().set_title("Choose what to upload");
                if pick_folder {
                    dialog.blocking_pick_folder().into_iter().collect::<Vec<_>>()
                } else {
                    dialog.blocking_pick_files().unwrap_or_default()
                }
            })
            .await
            .map_err(|e| AppError::msg(e.to_string()))?
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .collect()
        }
    };

    upload_to(events, state, conn_id, remote_dir, locals).await
}

/// Starts a background upload of each local path into `remote_dir`.
pub async fn upload_to(
    events: Arc<dyn Events>,
    state: Shared,
    conn_id: String,
    remote_dir: String,
    locals: Vec<PathBuf>,
) -> Result<()> {
    let sftp = state.conn(&conn_id)?.sftp().await?;
    for local in locals {
        let sftp = sftp.clone();
        let remote_dir = remote_dir.clone();
        let name = local.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        spawn_transfer(&events, &state, &conn_id, TransferDirection::Upload, name, move |mut p| async move {
            let result = upload_item(&sftp, &local, &remote_dir, &mut p).await;
            (p, result)
        });
    }
    Ok(())
}

async fn upload_item(sftp: &SftpSession, local: &Path, remote_dir: &str, p: &mut Progress) -> Result<()> {
    let meta = tokio::fs::metadata(local).await?;
    let name = local
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| AppError::msg("That path has no file name."))?;
    let remote = join(remote_dir, &name);

    if meta.is_dir() {
        ensure_remote_dir(sftp, &remote).await?;
        p.total = measure_local(local.to_path_buf(), 0).await.unwrap_or(0);
        p.emit(TransferState::Running, None);
        upload_dir(sftp, local.to_path_buf(), remote, 0, p).await
    } else {
        p.total = meta.len();
        p.emit(TransferState::Running, None);
        upload_file(sftp, local, &remote, p).await
    }
}

fn upload_dir<'a>(
    sftp: &'a SftpSession,
    local: PathBuf,
    remote: String,
    depth: usize,
    p: &'a mut Progress,
) -> Pin<Box<dyn Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(too_deep());
        }
        let mut entries = tokio::fs::read_dir(&local).await?;
        while let Some(entry) = entries.next_entry().await? {
            p.check_cancel()?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let remote_path = join(&remote, &name);
            // `file_type` does not follow symlinks, so linked folders are skipped.
            let kind = entry.file_type().await?;
            if kind.is_dir() {
                ensure_remote_dir(sftp, &remote_path).await?;
                upload_dir(sftp, entry.path(), remote_path, depth + 1, p).await?;
            } else if kind.is_file() {
                upload_file(sftp, &entry.path(), &remote_path, p).await?;
            }
        }
        Ok(())
    })
}

async fn upload_file(sftp: &SftpSession, local: &Path, remote: &str, p: &mut Progress) -> Result<()> {
    let mut src = tokio::fs::File::open(local).await?;

    // Keep the executable bit etc. so uploaded scripts still run.
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut attrs = FileAttributes::empty();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = src.metadata().await {
            attrs.permissions = Some(meta.permissions().mode() & 0o777);
        }
    }

    let mut dst = sftp
        .open_with_flags_and_attributes(
            remote.to_string(),
            OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
            attrs,
        )
        .await?;
    let mut buf = vec![0u8; CHUNK];

    let result: Result<()> = async {
        loop {
            p.check_cancel()?;
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).await?;
            p.add(n as u64);
        }
        dst.shutdown().await?;
        Ok(())
    }
    .await;

    if result.is_err() {
        drop(dst);
        let _ = sftp.remove_file(remote.to_string()).await;
    }
    result
}

/// Creates `path` unless it is already a folder.
async fn ensure_remote_dir(sftp: &SftpSession, path: &str) -> Result<()> {
    if let Err(e) = sftp.create_dir(path.to_string()).await {
        match sftp.metadata(path.to_string()).await {
            Ok(meta) if meta.file_type().is_dir() => {}
            _ => return Err(e.into()),
        }
    }
    Ok(())
}

fn measure_local(path: PathBuf, depth: usize) -> Pin<Box<dyn Future<Output = Result<u64>> + Send>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(too_deep());
        }
        let mut total = 0;
        let mut entries = tokio::fs::read_dir(&path).await?;
        while let Some(entry) = entries.next_entry().await? {
            let kind = entry.file_type().await?;
            if kind.is_dir() {
                total += measure_local(entry.path(), depth + 1).await?;
            } else if kind.is_file() {
                total += entry.metadata().await?.len();
            }
        }
        Ok(total)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_that_could_escape_the_download_folder_are_refused() {
        for windows in [false, true] {
            for bad in [
                "",
                ".",
                "..",
                "../evil",
                "..\\evil",
                "a/b",
                "a\\b",
                "/etc/passwd",
                "\\\\server\\share",
                "nul\0byte",
                "line\nbreak",
                "esc\x1b[31m",
                &"x".repeat(256),
            ] {
                assert_eq!(safe_name_for(bad, windows), None, "{bad:?} (windows: {windows})");
            }
            for good in ["notes.txt", "my file (1).tar.gz", ".bashrc", "ünïcode-名前", "a b", "-rf"] {
                assert_eq!(safe_name_for(good, windows).as_deref(), Some(good), "{good:?} (windows: {windows})");
            }
        }
    }

    #[test]
    fn windows_specific_names_are_refused_only_on_windows() {
        for bad in ["C:evil", "C:\\x", "con", "CON.txt", "nul", "Aux.log", "COM1", "lpt9.dat", "name.", "name ", "a<b", "a|b", "a?b", "a*b", "a\"b"] {
            assert_eq!(safe_name_for(bad, true), None, "{bad:?}");
        }
        for fine in ["console", "COM10", "COM0", "lpt", "com", "con-sole.txt", "accounts"] {
            assert!(safe_name_for(fine, true).is_some(), "{fine:?} is an ordinary name");
        }
        // On other systems those are just names.
        assert!(safe_name_for("con", false).is_some());
        assert!(safe_name_for("a:b", false).is_some());
        assert!(safe_name_for("name.", false).is_some());
        assert!(safe_name_for("...", false).is_some());
        assert_eq!(safe_name_for("...", true), None, "trailing dots are dropped by Windows");
    }

    #[test]
    fn an_existing_name_is_never_reused() {
        let dir = std::env::temp_dir().join(format!("santerm-unique-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), b"mine").unwrap();
        std::fs::write(dir.join("a (1).txt"), b"mine too").unwrap();
        assert_eq!(unique_path(dir.join("a.txt")), dir.join("a (2).txt"));
        assert_eq!(unique_path(dir.join("fresh.txt")), dir.join("fresh.txt"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
