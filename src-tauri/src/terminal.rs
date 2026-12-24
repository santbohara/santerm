//! What a terminal is connected to: a shell over SSH, or one on this computer.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::ChildKiller;
use russh_sftp::client::SftpSession;
use tokio::sync::mpsc;

use crate::error::{AppError, Result};
use crate::localfs::Disk;
use crate::local;
use crate::ssh::SshLink;
use crate::state::Shared;

/// Receives terminal output bytes.
pub type Output = Arc<dyn Fn(Vec<u8>) + Send + Sync>;
/// Called once when the shell ends; `None` means a normal logout.
pub type OnClosed = Box<dyn FnOnce(Option<String>) + Send>;

/// Output is collected for this long, or up to this size, before it is sent on.
pub const FLUSH_INTERVAL: Duration = Duration::from_millis(4);
pub const FLUSH_BYTES: usize = 64 * 1024;

pub enum ShellCmd {
    Write(Vec<u8>),
    Resize(u32, u32),
    Close,
}

enum Kind {
    Ssh(Arc<SshLink>),
    Local { killer: Mutex<Box<dyn ChildKiller + Send + Sync>>, disk: Disk, pid: Option<u32> },
}

/// One live terminal.
pub struct Conn {
    generation: String,
    cmd: mpsc::UnboundedSender<ShellCmd>,
    kind: Kind,
}

impl Conn {
    pub fn ssh(cmd: mpsc::UnboundedSender<ShellCmd>, link: Arc<SshLink>) -> Self {
        Self { generation: uuid::Uuid::new_v4().to_string(), cmd, kind: Kind::Ssh(link) }
    }

    pub fn local(
        cmd: mpsc::UnboundedSender<ShellCmd>,
        killer: Box<dyn ChildKiller + Send + Sync>,
        disk: Disk,
        pid: Option<u32>,
    ) -> Self {
        let kind = Kind::Local { killer: Mutex::new(killer), disk, pid };
        Self { generation: uuid::Uuid::new_v4().to_string(), cmd, kind }
    }

    /// Whose files a terminal on this computer sees.
    pub fn disk(&self) -> Option<&Disk> {
        match &self.kind {
            Kind::Local { disk, .. } => Some(disk),
            Kind::Ssh(_) => None,
        }
    }

    pub fn send(&self, cmd: ShellCmd) {
        // Killed directly: the writer thread may be stuck on a program that isn't reading.
        if let (ShellCmd::Close, Kind::Local { killer, .. }) = (&cmd, &self.kind) {
            let _ = killer.lock().unwrap().kill();
        }
        let _ = self.cmd.send(cmd);
    }

    /// The signed-in connection behind an SSH terminal.
    pub fn link(&self) -> Option<&Arc<SshLink>> {
        match &self.kind {
            Kind::Ssh(link) => Some(link),
            Kind::Local { .. } => None,
        }
    }

    /// The folder the shell is in now, where that can be found out without
    /// typing into it.
    pub async fn folder(&self) -> Option<String> {
        match &self.kind {
            Kind::Ssh(link) => link.shell_folder().await,
            // For a WSL shell the process here is only the launcher.
            Kind::Local { disk: Disk::Host, pid, .. } => local::folder_of((*pid)?),
            Kind::Local { .. } => None,
        }
    }

    /// Whether a program is running in the shell, where that can be told.
    pub fn busy(&self) -> Option<bool> {
        match &self.kind {
            Kind::Local { disk: Disk::Host, pid, .. } => local::is_busy((*pid)?),
            _ => None,
        }
    }

    pub async fn sftp(&self) -> Result<Arc<SftpSession>> {
        match self.link() {
            Some(link) => link.sftp().await,
            None => Err(AppError::msg("Files aren't available for terminals on this computer.")),
        }
    }
}

/// Makes `conn` the terminal for `id`, closing whatever had that id before.
pub fn register(state: &Shared, id: &str, conn: Arc<Conn>) {
    let old = state.conns.lock().unwrap().insert(id.to_string(), conn);
    if let Some(old) = old {
        old.send(ShellCmd::Close);
    }
}

/// Forgets a finished terminal, unless a newer one has taken its id.
pub fn unregister(state: &Shared, id: &str, conn: &Conn) {
    let mut conns = state.conns.lock().unwrap();
    if conns.get(id).map(|c| c.generation == conn.generation) == Some(true) {
        conns.remove(id);
    }
}
