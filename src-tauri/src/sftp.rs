//! File browsing over SFTP. All remote paths are POSIX, whatever OS SanTerm
//! itself runs on. Terminals on this computer are browsed on the local disk
//! instead (see `localfs`).

use std::future::Future;
use std::pin::Pin;

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileType;

use crate::error::Result;
use crate::localfs;
use crate::model::{DirListing, EntryKind, FileEntry};
use crate::terminal::Conn;

pub fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

pub fn basename(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

pub async fn home(conn: &Conn) -> Result<String> {
    if let Some(disk) = conn.disk() {
        return localfs::home(disk.clone()).await;
    }
    let sftp = conn.sftp().await?;
    Ok(sftp.canonicalize(".").await?.to_string())
}

pub async fn list(conn: &Conn, path: &str) -> Result<DirListing> {
    if let Some(disk) = conn.disk() {
        return localfs::list(disk.clone(), path.to_string()).await;
    }
    let sftp = conn.sftp().await?;
    let dir = sftp.canonicalize(path).await?.to_string();

    let mut entries = Vec::new();
    for item in sftp.read_dir(dir.clone()).await? {
        let name = item.file_name().to_string();
        if name == "." || name == ".." {
            continue;
        }
        let meta = item.metadata();
        let kind = match item.file_type() {
            FileType::Dir => EntryKind::Dir,
            FileType::File => EntryKind::File,
            FileType::Symlink => EntryKind::Link,
            FileType::Other => EntryKind::Other,
        };
        entries.push(FileEntry {
            path: join(&dir, &name),
            name,
            kind,
            is_dir: kind == EntryKind::Dir,
            hidden: false,
            size: meta.size.unwrap_or(0),
            modified: meta.mtime,
            mode: meta.permissions.map(|m| m & 0o7777),
            owner: meta.uid,
            group: meta.gid,
        });
    }

    // A symlink should look like what it points at (a folder opens like one).
    let resolved = futures::future::join_all(
        entries
            .iter()
            .filter(|e| e.kind == EntryKind::Link)
            .map(|e| {
                let sftp = sftp.clone();
                let path = e.path.clone();
                async move { (path.clone(), sftp.metadata(path).await.ok()) }
            }),
    )
    .await;
    for (path, meta) in resolved {
        if let (Some(meta), Some(entry)) = (meta, entries.iter_mut().find(|e| e.path == path)) {
            entry.is_dir = meta.file_type().is_dir();
            if !entry.is_dir {
                entry.size = meta.size.unwrap_or(entry.size);
            }
        }
    }

    Ok(DirListing { path: dir, entries })
}

pub async fn mkdir(conn: &Conn, path: &str) -> Result<()> {
    if let Some(disk) = conn.disk() {
        return localfs::mkdir(disk.clone(), path.to_string()).await;
    }
    conn.sftp().await?.create_dir(path.to_string()).await?;
    Ok(())
}

pub async fn rename(conn: &Conn, from: &str, to: &str) -> Result<()> {
    if let Some(disk) = conn.disk() {
        return localfs::rename(disk.clone(), from.to_string(), to.to_string()).await;
    }
    conn.sftp().await?.rename(from.to_string(), to.to_string()).await?;
    Ok(())
}

/// Deletes a file, a symlink, or a folder tree. Symlinks are removed, not followed.
pub async fn remove(conn: &Conn, path: &str) -> Result<()> {
    if let Some(disk) = conn.disk() {
        return localfs::remove(disk.clone(), path.to_string()).await;
    }
    let sftp = conn.sftp().await?;
    remove_tree(&sftp, path.to_string(), 0).await
}

/// Deeper than any real folder tree.
const MAX_DEPTH: usize = 128;

fn remove_tree<'a>(
    sftp: &'a SftpSession,
    path: String,
    depth: usize,
) -> Pin<Box<dyn Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_DEPTH {
            return Err(crate::error::AppError::msg("That folder is nested too deeply to delete safely."));
        }
        let meta = sftp.symlink_metadata(path.clone()).await?;
        if meta.file_type().is_dir() {
            for item in sftp.read_dir(path.clone()).await? {
                let name = item.file_name().to_string();
                if name == "." || name == ".." {
                    continue;
                }
                remove_tree(sftp, join(&path, &name), depth + 1).await?;
            }
            sftp.remove_dir(path).await?;
        } else {
            sftp.remove_file(path).await?;
        }
        Ok(())
    })
}
