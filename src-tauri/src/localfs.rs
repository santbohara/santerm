//! The file browser for terminals on this computer: the same operations as
//! `sftp`, on the local disk. Paths are POSIX, so this is for Linux and macOS.

use std::path::Path;

use crate::error::{AppError, Result};
use crate::model::{DirListing, EntryKind, FileEntry};
use crate::sftp::join;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::msg(format!("The file operation stopped unexpectedly: {e}")))?
}

#[cfg(not(unix))]
fn unsupported<T>() -> Result<T> {
    Err(AppError::msg("Files for terminals on this computer aren't available on Windows yet."))
}

pub async fn home() -> Result<String> {
    #[cfg(unix)]
    {
        std::env::var("HOME")
            .ok()
            .filter(|h| h.starts_with('/'))
            .ok_or_else(|| AppError::msg("Couldn't find your home folder."))
    }
    #[cfg(not(unix))]
    unsupported()
}

pub async fn list(path: String) -> Result<DirListing> {
    #[cfg(not(unix))]
    {
        let _ = path;
        return unsupported();
    }
    #[cfg(unix)]
    blocking(move || {
        use std::os::unix::fs::MetadataExt;

        let dir = std::fs::canonicalize(&path)?;
        let dir = dir.to_str().ok_or_else(|| AppError::msg("That folder's path isn't valid text."))?.to_string();
        let mut entries = Vec::new();
        for item in std::fs::read_dir(&dir)? {
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().into_owned();
            let full = join(&dir, &name);
            let Ok(meta) = std::fs::symlink_metadata(&full) else { continue };
            let ft = meta.file_type();
            let kind = if ft.is_symlink() {
                EntryKind::Link
            } else if ft.is_dir() {
                EntryKind::Dir
            } else if ft.is_file() {
                EntryKind::File
            } else {
                EntryKind::Other
            };
            // A symlink should look like what it points at (a folder opens like one).
            let target = if kind == EntryKind::Link { std::fs::metadata(&full).ok() } else { None };
            let is_dir = kind == EntryKind::Dir || target.as_ref().is_some_and(|t| t.is_dir());
            let size = match &target {
                Some(t) if !t.is_dir() => t.len(),
                _ => meta.len(),
            };
            entries.push(FileEntry {
                path: full,
                name,
                kind,
                is_dir,
                size,
                modified: u32::try_from(meta.mtime()).ok(),
                mode: Some(meta.mode() & 0o7777),
                owner: Some(meta.uid()),
                group: Some(meta.gid()),
            });
        }
        Ok(DirListing { path: dir, entries })
    })
    .await
}

pub async fn mkdir(path: String) -> Result<()> {
    blocking(move || Ok(std::fs::create_dir(path)?)).await
}

pub async fn rename(from: String, to: String) -> Result<()> {
    blocking(move || {
        // Unlike SFTP, a local rename would silently replace what's there.
        if std::fs::symlink_metadata(&to).is_ok() {
            return Err(AppError::msg("Something with that name already exists."));
        }
        Ok(std::fs::rename(from, to)?)
    })
    .await
}

/// Deletes a file, a symlink, or a folder tree. Symlinks are removed, not followed.
pub async fn remove(path: String) -> Result<()> {
    blocking(move || {
        let path = Path::new(&path);
        if std::fs::symlink_metadata(path)?.is_dir() {
            std::fs::remove_dir_all(path)?;
        } else {
            std::fs::remove_file(path)?;
        }
        Ok(())
    })
    .await
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn browses_renames_and_deletes_on_the_local_disk() {
        let root = std::env::temp_dir().join(format!("santerm-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let dir = root.to_str().unwrap().to_string();
        std::fs::write(root.join("a.txt"), b"hello").unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();

        mkdir(join(&dir, "sub")).await.unwrap();
        std::fs::write(root.join("sub/inner"), b"x").unwrap();
        let listing = list(dir.clone()).await.unwrap();
        let find = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap().clone();
        assert_eq!((find("a.txt").kind, find("a.txt").size), (EntryKind::File, 5));
        assert!(find("sub").is_dir);
        assert!(find("loop").kind == EntryKind::Link && find("loop").is_dir, "a link looks like its target");

        assert!(rename(join(&dir, "a.txt"), join(&dir, "sub")).await.is_err(), "never replaces");
        rename(join(&dir, "a.txt"), join(&dir, "b.txt")).await.unwrap();
        remove(join(&dir, "loop")).await.unwrap();
        assert!(root.join("sub/inner").exists(), "removing a link leaves its target alone");
        remove(join(&dir, "sub")).await.unwrap();

        let names: Vec<String> = list(dir.clone()).await.unwrap().entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["b.txt".to_string()]);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
