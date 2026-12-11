//! The file browser for terminals on this computer: the same operations as
//! `sftp`, on the local disk.
//!
//! The panel's paths are always POSIX. On Linux and macOS those are the real
//! paths. On Windows they look like `/C:/Users/me` (as Windows' own SFTP server
//! writes them) and `/` lists the drives. A WSL terminal's paths are the
//! distribution's own, reached through `\\wsl$\<name>`.

use std::fs::Metadata;
use std::path::PathBuf;

use crate::error::{AppError, Result};
use crate::model::{DirListing, EntryKind, FileEntry};
use crate::sftp::join;
use crate::transfer::safe_local_name;

/// Whose files a terminal on this computer is looking at.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Disk {
    #[default]
    Host,
    /// A Linux distribution under Windows Subsystem for Linux.
    Wsl(String),
}

/// A panel path, and where it is on disk.
struct Place {
    /// As the panel writes it.
    shown: String,
    /// As the system opens it. `None` for the list of Windows drives.
    real: Option<PathBuf>,
    /// The top of a disk or drive, which is never renamed or deleted.
    top: bool,
}

/// The names along a path, with `.` and `..` worked out.
fn parts<'a>(path: &'a str, separators: &[char]) -> Vec<&'a str> {
    let mut parts = Vec::new();
    for part in path.split(|c| separators.contains(&c)) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts
}

/// Understands every way a Windows folder gets written: `/C:/Users` from the
/// panel, `C:\Users` as typed, and `/c/Users` as Git Bash writes it.
fn windows_place(path: &str) -> Result<Place> {
    let parts = parts(path, &['/', '\\']);
    let Some((first, rest)) = parts.split_first() else {
        return Ok(Place { shown: "/".into(), real: None, top: true });
    };
    let letter = first.strip_suffix(':').unwrap_or(first);
    if letter.len() != 1 || !letter.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err(AppError::msg("That folder isn't on a drive of this computer."));
    }
    let drive = format!("{}:", letter.to_ascii_uppercase());
    let shown = rest.iter().fold(format!("/{drive}"), |dir, name| join(&dir, name));
    // `C:` alone means the current folder on that drive; `C:\` is its top.
    let real = format!("{drive}\\{}", rest.join("\\"));
    Ok(Place { shown, real: Some(real.into()), top: rest.is_empty() })
}

fn wsl_place(distro: &str, path: &str) -> Place {
    // A backslash is never part of a name here: Windows would read it as a separator.
    let parts = parts(path, &['/', '\\']);
    Place {
        shown: format!("/{}", parts.join("/")),
        real: Some(format!(r"\\wsl$\{distro}\{}", parts.join("\\")).into()),
        top: parts.is_empty(),
    }
}

fn locate(disk: &Disk, path: &str) -> Result<Place> {
    match disk {
        Disk::Wsl(distro) => Ok(wsl_place(distro, path)),
        Disk::Host if cfg!(windows) => windows_place(path),
        Disk::Host => Ok(Place {
            shown: path.into(),
            real: Some(path.into()),
            top: parts(path, &['/']).is_empty(),
        }),
    }
}

/// Where `path` is on disk, for changing it. Disks and drives themselves are left alone.
fn changeable(disk: &Disk, path: &str) -> Result<PathBuf> {
    let place = locate(disk, path)?;
    match place.real {
        Some(real) if !place.top => Ok(real),
        _ => Err(AppError::msg("A whole disk or drive can't be changed.")),
    }
}

/// Windows would quietly turn some names into something else (`a:b`, `a\b`).
fn check_new_name(disk: &Disk, path: &str) -> Result<()> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let usable = match disk {
        Disk::Host => !cfg!(windows) || safe_local_name(name).is_some(),
        Disk::Wsl(_) => !name.contains('\\'),
    };
    if usable {
        Ok(())
    } else {
        Err(AppError::msg("Windows doesn't allow that name."))
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::msg(format!("The file operation stopped unexpectedly: {e}")))?
}

pub async fn home(disk: Disk) -> Result<String> {
    blocking(move || {
        let home = match &disk {
            Disk::Wsl(distro) => crate::local::wsl_home(distro),
            Disk::Host => std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok(),
        };
        let missing = || AppError::msg("Couldn't find your home folder.");
        let shown = locate(&disk, &home.ok_or_else(missing)?)?.shown;
        if shown.starts_with('/') {
            Ok(shown)
        } else {
            Err(missing())
        }
    })
    .await
}

pub async fn list(disk: Disk, path: String) -> Result<DirListing> {
    blocking(move || {
        let place = locate(&disk, &path)?;
        let Some(mut real) = place.real else {
            return Ok(DirListing { path: place.shown, entries: drives() });
        };
        let mut dir = place.shown;
        // Linux and macOS show where a path really leads.
        if cfg!(unix) {
            real = std::fs::canonicalize(&real)?;
            dir = real.to_str().ok_or_else(|| AppError::msg("That folder's path isn't valid text."))?.to_string();
        }

        let mut entries = Vec::new();
        for item in std::fs::read_dir(&real)? {
            let Ok(item) = item else { continue };
            let name = item.file_name().to_string_lossy().into_owned();
            // Doesn't follow links, and on Windows doesn't need to open the file.
            let Ok(meta) = item.metadata() else { continue };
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
            let target = if kind == EntryKind::Link { std::fs::metadata(item.path()).ok() } else { None };
            let is_dir = kind == EntryKind::Dir || target.as_ref().is_some_and(|t| t.is_dir());
            let size = match &target {
                Some(t) if !t.is_dir() => t.len(),
                _ => meta.len(),
            };
            let (mode, owner, group) = permissions(&meta);
            entries.push(FileEntry {
                path: join(&dir, &name),
                name,
                kind,
                is_dir,
                hidden: is_hidden(&meta),
                size,
                modified: modified(&meta),
                mode,
                owner,
                group,
            });
        }
        Ok(DirListing { path: dir, entries })
    })
    .await
}

fn modified(meta: &Metadata) -> Option<u32> {
    let since = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    u32::try_from(since.as_secs()).ok()
}

#[cfg(unix)]
fn permissions(meta: &Metadata) -> (Option<u32>, Option<u32>, Option<u32>) {
    use std::os::unix::fs::MetadataExt;
    (Some(meta.mode() & 0o7777), Some(meta.uid()), Some(meta.gid()))
}

#[cfg(not(unix))]
fn permissions(_: &Metadata) -> (Option<u32>, Option<u32>, Option<u32>) {
    (None, None, None)
}

/// Windows marks hidden files with an attribute rather than a leading dot.
#[cfg(windows)]
fn is_hidden(meta: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

#[cfg(not(windows))]
fn is_hidden(_: &Metadata) -> bool {
    false
}

#[cfg(windows)]
fn drives() -> Vec<FileEntry> {
    ('A'..='Z')
        .filter(|letter| std::path::Path::new(&format!("{letter}:\\")).is_dir())
        .map(|letter| FileEntry {
            name: format!("{letter}:"),
            path: format!("/{letter}:"),
            kind: EntryKind::Dir,
            is_dir: true,
            hidden: false,
            size: 0,
            modified: None,
            mode: None,
            owner: None,
            group: None,
        })
        .collect()
}

#[cfg(not(windows))]
fn drives() -> Vec<FileEntry> {
    Vec::new()
}

pub async fn mkdir(disk: Disk, path: String) -> Result<()> {
    blocking(move || {
        check_new_name(&disk, &path)?;
        Ok(std::fs::create_dir(changeable(&disk, &path)?)?)
    })
    .await
}

pub async fn rename(disk: Disk, from: String, to: String) -> Result<()> {
    blocking(move || {
        check_new_name(&disk, &to)?;
        let (old, new) = (changeable(&disk, &from)?, changeable(&disk, &to)?);
        // Windows finds `A.txt` when asked for `a.txt`: a change of case isn't a clash.
        let case_only = cfg!(windows) && disk == Disk::Host && from.to_lowercase() == to.to_lowercase();
        // Unlike SFTP, a local rename would silently replace what's there.
        if !case_only && std::fs::symlink_metadata(&new).is_ok() {
            return Err(AppError::msg("Something with that name already exists."));
        }
        Ok(std::fs::rename(old, new)?)
    })
    .await
}

/// Deletes a file, a symlink, or a folder tree. Symlinks are removed, not followed.
pub async fn remove(disk: Disk, path: String) -> Result<()> {
    blocking(move || {
        let path = changeable(&disk, &path)?;
        let meta = std::fs::symlink_metadata(&path)?;
        if meta.is_dir() {
            std::fs::remove_dir_all(path)?;
        } else if is_folder_link(&meta) {
            std::fs::remove_dir(path)?;
        } else {
            std::fs::remove_file(path)?;
        }
        Ok(())
    })
    .await
}

/// Windows removes a link to a folder (or a junction) as a folder, not as a file.
#[cfg(windows)]
fn is_folder_link(meta: &Metadata) -> bool {
    use std::os::windows::fs::FileTypeExt;
    meta.file_type().is_symlink_dir()
}

#[cfg(not(windows))]
fn is_folder_link(_: &Metadata) -> bool {
    false
}

#[cfg(test)]
mod path_tests {
    use super::*;

    fn windows(path: &str) -> (String, Option<String>, bool) {
        let place = windows_place(path).unwrap();
        (place.shown, place.real.map(|p| p.to_str().unwrap().to_string()), place.top)
    }

    #[test]
    fn windows_folders_are_understood_however_they_are_written() {
        let expected = ("/C:/Users/me".to_string(), Some(r"C:\Users\me".to_string()), false);
        for written in ["/C:/Users/me", r"C:\Users\me", "c:/Users/me/", "/c/Users/me", "/C:/Users/x/../me"] {
            assert_eq!(windows(written), expected, "{written}");
        }
        assert_eq!(windows("/"), ("/".into(), None, true));
        assert_eq!(windows("/d"), ("/D:".into(), Some("D:\\".into()), true));
        assert_eq!(windows("/C:/Users/.."), ("/C:".into(), Some("C:\\".into()), true));
        assert!(windows_place("/tmp").is_err());
        assert!(windows_place(r"\\server\share").is_err());
    }

    #[test]
    fn wsl_folders_are_reached_through_the_network_share() {
        let place = wsl_place("Ubuntu-24.04", "/home/me/../you/");
        assert_eq!(place.shown, "/home/you");
        assert_eq!(place.real.unwrap().to_str().unwrap(), r"\\wsl$\Ubuntu-24.04\home\you");
        assert!(wsl_place("Debian", "/etc/..").top);
        assert!(wsl_place("Debian", r"/a\..").top);
    }

    #[test]
    fn whole_disks_are_never_changed() {
        let wsl = Disk::Wsl("Debian".into());
        assert!(changeable(&wsl, "/").is_err());
        assert!(changeable(&Disk::Host, "/").is_err());
        assert!(check_new_name(&wsl, r"/home/a\b").is_err());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn browses_renames_and_deletes_on_the_local_disk() {
        let root = std::env::temp_dir().join(format!("santerm-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let dir = std::fs::canonicalize(&root).unwrap().to_str().unwrap().to_string();
        std::fs::write(root.join("a.txt"), b"hello").unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();

        mkdir(Disk::Host, join(&dir, "sub")).await.unwrap();
        std::fs::write(root.join("sub/inner"), b"x").unwrap();
        let listing = list(Disk::Host, dir.clone()).await.unwrap();
        let find = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap().clone();
        assert_eq!((find("a.txt").kind, find("a.txt").size), (EntryKind::File, 5));
        assert!(find("sub").is_dir);
        assert!(find("loop").kind == EntryKind::Link && find("loop").is_dir, "a link looks like its target");

        let sub = join(&dir, "sub");
        assert!(rename(Disk::Host, join(&dir, "a.txt"), sub.clone()).await.is_err(), "never replaces");
        rename(Disk::Host, join(&dir, "a.txt"), join(&dir, "b.txt")).await.unwrap();
        remove(Disk::Host, join(&dir, "loop")).await.unwrap();
        assert!(root.join("sub/inner").exists(), "removing a link leaves its target alone");
        remove(Disk::Host, sub).await.unwrap();

        let entries = list(Disk::Host, dir.clone()).await.unwrap().entries;
        let names: Vec<String> = entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["b.txt".to_string()]);
        std::fs::remove_dir_all(&root).unwrap();
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[tokio::test]
    async fn browses_renames_and_deletes_on_a_drive() {
        let home = home(Disk::Host).await.unwrap();
        assert!(home.starts_with("/C:/"), "{home}");
        let drives = list(Disk::Host, "/".into()).await.unwrap();
        assert!(drives.entries.iter().any(|e| e.path == "/C:"));
        assert!(remove(Disk::Host, "/C:".into()).await.is_err());

        let root = std::env::temp_dir().join(format!("santerm-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        // Typed the Windows way, answered the panel's way.
        let listing = list(Disk::Host, root.to_str().unwrap().into()).await.unwrap();
        let dir = listing.path;
        assert!(dir.starts_with("/C:/") && !dir.contains('\\'), "{dir}");

        mkdir(Disk::Host, join(&dir, "sub")).await.unwrap();
        assert!(mkdir(Disk::Host, join(&dir, "a:b")).await.is_err());
        std::fs::write(root.join("sub").join("inner"), b"x").unwrap();
        std::fs::write(root.join("a.txt"), b"hello").unwrap();
        let junction = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(root.join("link"))
            .arg(root.join("sub"))
            .output()
            .unwrap();
        assert!(junction.status.success(), "{junction:?}");

        let listing = list(Disk::Host, dir.clone()).await.unwrap();
        let find = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap().clone();
        assert_eq!((find("a.txt").kind, find("a.txt").size), (EntryKind::File, 5));
        assert!(find("a.txt").modified.is_some());
        assert!(find("link").kind == EntryKind::Link && find("link").is_dir);

        assert!(rename(Disk::Host, join(&dir, "a.txt"), join(&dir, "sub")).await.is_err(), "never replaces");
        rename(Disk::Host, join(&dir, "a.txt"), join(&dir, "A.txt")).await.unwrap();
        remove(Disk::Host, join(&dir, "link")).await.unwrap();
        assert!(root.join("sub").join("inner").exists(), "removing a link leaves its target alone");
        remove(Disk::Host, join(&dir, "sub")).await.unwrap();

        let entries = list(Disk::Host, dir.clone()).await.unwrap().entries;
        let names: Vec<String> = entries.into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["A.txt".to_string()]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Needs a WSL distribution, so it only checks when there is one.
    #[tokio::test]
    async fn browses_a_wsl_distribution() {
        let Some(shell) = crate::local::list().shells.into_iter().find(|s| s.wsl) else { return };
        let disk = Disk::Wsl(shell.name);
        let home = home(disk.clone()).await.unwrap();
        assert!(home.starts_with('/'), "{home}");
        let dir = join(&home, &format!(".santerm-test-{}", uuid::Uuid::new_v4()));
        mkdir(disk.clone(), dir.clone()).await.unwrap();
        mkdir(disk.clone(), join(&dir, "sub")).await.unwrap();
        rename(disk.clone(), join(&dir, "sub"), join(&dir, "kept")).await.unwrap();
        let listing = list(disk.clone(), dir.clone()).await.unwrap();
        assert_eq!(listing.entries.iter().map(|e| e.path.clone()).collect::<Vec<_>>(), vec![join(&dir, "kept")]);
        remove(disk.clone(), dir).await.unwrap();
        assert!(remove(disk, "/".into()).await.is_err());
    }
}
