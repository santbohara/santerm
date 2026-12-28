//! The Tauri commands the UI calls. See `src/lib/api.ts` for the other side.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, Result};
use crate::model::{
    ConnectRequest, ConnectResult, ConnectTarget, DirListing, HostKeyPrompt, Recent, SavedTab, Session,
    SessionInput, Snippet, TransferEvent, VaultInfo,
};
use crate::local::{self, LocalShells};
use crate::ssh;
use crate::sshconfig::{self, ConfigHost};
use crate::store::SecretChange;
use crate::state::{Events, Shared};
use crate::terminal::{self, ShellCmd};
use crate::{sftp, transfer};

/// Delivers backend events to the UI as Tauri events.
struct TauriEvents(AppHandle);

impl Events for TauriEvents {
    fn host_key_prompt(&self, prompt: &HostKeyPrompt) -> bool {
        self.0.emit("hostkey://prompt", prompt).is_ok()
    }

    fn transfer(&self, event: &TransferEvent) {
        let _ = self.0.emit("transfer://progress", event);
    }

    fn home_dir(&self) -> Option<PathBuf> {
        self.0.path().home_dir().ok()
    }
}

// Saved sessions

#[tauri::command]
pub fn sessions_list(state: State<'_, Shared>) -> Vec<Session> {
    state.store.sessions()
}

#[tauri::command]
pub fn session_save(state: State<'_, Shared>, input: SessionInput) -> Result<Session> {
    let blank = |s: Option<String>| s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let shell = blank(input.shell);
    let mut host = input.host.trim().to_string();
    let mut username = input.username.trim().to_string();
    let mut port = input.port;
    if shell.is_some() {
        (host, username, port) = (String::new(), String::new(), 0);
    } else if host.is_empty() {
        return Err(AppError::msg("Enter a host name or IP address."));
    } else if username.is_empty() {
        return Err(AppError::msg("Enter a username."));
    } else if port == 0 {
        return Err(AppError::msg("Port must be between 1 and 65535."));
    }

    let start_dir = blank(input.start_dir);
    if let Some(dir) = &start_dir {
        ssh::check_start_dir(dir)?;
    }

    // `None` keeps what is saved, an empty string removes it.
    let change = |value: Option<&String>| match value {
        None => SecretChange::Keep,
        Some(v) if v.is_empty() => SecretChange::Clear,
        Some(v) => SecretChange::Set(zeroize::Zeroizing::new(v.clone())),
    };
    let (password, passphrase) = match &input.secrets {
        Some(s) if shell.is_none() => (change(s.password.as_ref()), change(s.passphrase.as_ref())),
        // A local terminal has no password to keep.
        _ if shell.is_some() => (SecretChange::Clear, SecretChange::Clear),
        _ => (SecretChange::Keep, SecretChange::Keep),
    };

    let name = input.name.trim();
    let session = Session {
        id: input.id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: match name {
            "" if shell.is_some() => "Terminal".to_string(),
            "" => host.clone(),
            other => other.to_string(),
        },
        host,
        port,
        username,
        auth: input.auth,
        private_key_path: blank(input.private_key_path),
        start_dir,
        folder: blank(input.folder),
        color: blank(input.color),
        shell,
        split: input.split.filter(|n| matches!(n, 2 | 4 | 6 | 8)),
        palette: blank(input.palette),
        // Filled in by the store from what is actually saved.
        has_password: false,
        has_passphrase: false,
    };
    state.store.save_session(session, password, passphrase)
}

#[tauri::command]
pub fn session_delete(state: State<'_, Shared>, id: String) -> Result<()> {
    state.store.remove_session(&id)
}

/// The servers in `~/.ssh/config`, for the user to choose from.
#[tauri::command]
pub async fn ssh_config_hosts(app: AppHandle) -> Result<Vec<ConfigHost>> {
    let home = app.path().home_dir().map_err(|e| AppError::msg(e.to_string()))?;
    let user = std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || sshconfig::read(&home, &user))
        .await
        .map_err(|e| AppError::msg(e.to_string()))
}

// Snippets, and the tabs to reopen

#[tauri::command]
pub fn snippets_list(state: State<'_, Shared>) -> Vec<Snippet> {
    state.store.snippets()
}

#[tauri::command]
pub fn snippet_save(state: State<'_, Shared>, snippet: Snippet) -> Result<Vec<Snippet>> {
    if snippet.name.trim().is_empty() || snippet.command.trim().is_empty() {
        return Err(AppError::msg("Enter a name and a command."));
    }
    state.store.save_snippet(snippet)
}

#[tauri::command]
pub fn snippet_delete(state: State<'_, Shared>, id: String) -> Result<Vec<Snippet>> {
    state.store.remove_snippet(&id)
}

#[tauri::command]
pub fn tabs_list(state: State<'_, Shared>) -> Vec<SavedTab> {
    state.store.tabs()
}

#[tauri::command]
pub fn tabs_save(state: State<'_, Shared>, tabs: Vec<SavedTab>) -> Result<()> {
    state.store.set_tabs(tabs)
}

// Recent connections

#[tauri::command]
pub fn recents_list(state: State<'_, Shared>) -> Vec<Recent> {
    state.store.recents()
}

/// Called after a successful connection to a server that isn't a saved session.
/// Returns the updated list, newest first.
#[tauri::command]
pub fn recent_add(state: State<'_, Shared>, target: ConnectTarget) -> Result<Vec<Recent>> {
    let host = target.host.trim();
    let username = target.username.trim();
    if host.is_empty() || username.is_empty() || target.port == 0 {
        return Err(AppError::msg("That connection has no host, username or port to remember."));
    }
    if let Some(dir) = &target.start_dir {
        ssh::check_start_dir(dir)?;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    state.store.touch_recent(
        host,
        target.port,
        username,
        target.auth,
        target.private_key_path,
        target.start_dir,
        now,
    )
}

#[tauri::command]
pub fn recent_remove(state: State<'_, Shared>, id: String) -> Result<Vec<Recent>> {
    state.store.remove_recent(&id)
}

#[tauri::command]
pub fn recents_clear(state: State<'_, Shared>) -> Result<()> {
    state.store.clear_recents()
}

// Terminals

/// Wraps the UI's two channels for the terminal code.
fn channels(
    output: Channel<InvokeResponseBody>,
    closed: Channel<Option<String>>,
) -> (terminal::Output, terminal::OnClosed) {
    let output: terminal::Output = Arc::new(move |bytes| {
        let _ = output.send(InvokeResponseBody::Raw(bytes));
    });
    let closed: terminal::OnClosed = Box::new(move |reason| {
        let _ = closed.send(reason);
    });
    (output, closed)
}

#[tauri::command]
pub async fn ssh_connect(
    app: AppHandle,
    state: State<'_, Shared>,
    req: ConnectRequest,
    output: Channel<InvokeResponseBody>,
    closed: Channel<Option<String>>,
) -> Result<ConnectResult> {
    let (output, closed) = channels(output, closed);
    let events = Arc::new(TauriEvents(app));
    Ok(ssh::connect(events, state.inner().clone(), req, output, closed).await)
}

/// A further terminal on an existing SSH connection, for split view.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ssh_open_shell(
    state: State<'_, Shared>,
    source_id: String,
    conn_id: String,
    cols: u32,
    rows: u32,
    start_dir: Option<String>,
    output: Channel<InvokeResponseBody>,
    closed: Channel<Option<String>>,
) -> Result<()> {
    let (output, closed) = channels(output, closed);
    let shell = ssh::ShellRequest { conn_id, cols, rows, start_dir };
    ssh::open_shell(state.inner().clone(), &source_id, shell, output, closed).await
}

// Finding and starting shells can take a moment (WSL especially), so both run
// off the UI thread.

#[tauri::command]
pub async fn local_shells() -> LocalShells {
    tauri::async_runtime::spawn_blocking(local::list).await.unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn local_open(
    app: AppHandle,
    state: State<'_, Shared>,
    conn_id: String,
    shell: String,
    cols: u32,
    rows: u32,
    start_dir: Option<String>,
    output: Channel<InvokeResponseBody>,
    closed: Channel<Option<String>>,
) -> Result<()> {
    let (output, closed) = channels(output, closed);
    let home = app.path().home_dir().ok();
    let state = state.inner().clone();
    let request = local::LocalRequest { conn_id, shell, cols, rows, start_dir };
    tauri::async_runtime::spawn_blocking(move || local::open(&state, home, request, output, closed))
        .await
        .map_err(|e| AppError::msg(format!("Couldn't start the terminal: {e}")))?
}

#[tauri::command]
pub fn terminal_write(state: State<'_, Shared>, conn_id: String, data: String) -> Result<()> {
    state.conn(&conn_id)?.send(ShellCmd::Write(data.into_bytes()));
    Ok(())
}

#[tauri::command]
pub fn terminal_resize(state: State<'_, Shared>, conn_id: String, cols: u32, rows: u32) -> Result<()> {
    state.conn(&conn_id)?.send(ShellCmd::Resize(cols.max(1), rows.max(1)));
    Ok(())
}

/// Where a terminal's shell is, for opening another one in the same place.
#[tauri::command]
pub async fn terminal_folder(state: State<'_, Shared>, conn_id: String) -> Result<Option<String>> {
    Ok(state.conn(&conn_id)?.folder().await)
}

/// Whether a program is running in a terminal on this computer. `None` if that
/// can't be told (always so over SSH).
#[tauri::command]
pub async fn terminal_busy(state: State<'_, Shared>, conn_id: String) -> Result<Option<bool>> {
    let conn = state.conn(&conn_id)?;
    tauri::async_runtime::spawn_blocking(move || conn.busy())
        .await
        .map_err(|e| AppError::msg(e.to_string()))
}

/// Asks where to save `text` and writes it there. False if the user cancelled.
#[tauri::command]
pub async fn text_save(app: AppHandle, name: String, text: String) -> Result<bool> {
    let name = transfer::safe_local_name(&name).unwrap_or_else(|| "terminal.txt".into());
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().set_title("Save output").set_file_name(name).blocking_save_file();
        let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(false) };
        std::fs::write(path, text)?;
        Ok(true)
    })
    .await
    .map_err(|e| AppError::msg(e.to_string()))?
}

/// Opens a link from a terminal in the browser. Whatever a server prints can be a
/// link, so only web addresses are let through to the system.
#[tauri::command]
pub async fn link_open(url: String) -> Result<()> {
    let url = web_address(&url).ok_or_else(|| AppError::msg("Only web links can be opened."))?;
    open::that_detached(url.as_str()).map_err(|e| AppError::msg(format!("Couldn't open the link. {e}")))
}

fn web_address(text: &str) -> Option<tauri::Url> {
    tauri::Url::parse(text).ok().filter(|u| matches!(u.scheme(), "http" | "https"))
}

#[tauri::command]
pub fn terminal_close(state: State<'_, Shared>, conn_id: String) {
    if let Ok(conn) = state.conn(&conn_id) {
        conn.send(ShellCmd::Close);
    }
}

#[tauri::command]
pub fn hostkey_respond(state: State<'_, Shared>, request_id: String, accept: bool) {
    ssh::respond_host_key(state.inner(), &request_id, accept);
}

// SFTP

#[tauri::command]
pub async fn sftp_home(state: State<'_, Shared>, conn_id: String) -> Result<String> {
    sftp::home(&*state.conn(&conn_id)?).await
}

#[tauri::command]
pub async fn sftp_list(state: State<'_, Shared>, conn_id: String, path: String) -> Result<DirListing> {
    sftp::list(&*state.conn(&conn_id)?, &path).await
}

#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, Shared>, conn_id: String, path: String) -> Result<()> {
    sftp::mkdir(&*state.conn(&conn_id)?, &path).await
}

#[tauri::command]
pub async fn sftp_rename(state: State<'_, Shared>, conn_id: String, from: String, to: String) -> Result<()> {
    sftp::rename(&*state.conn(&conn_id)?, &from, &to).await
}

#[tauri::command]
pub async fn sftp_remove(state: State<'_, Shared>, conn_id: String, path: String) -> Result<()> {
    sftp::remove(&*state.conn(&conn_id)?, &path).await
}

#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    state: State<'_, Shared>,
    conn_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let events = Arc::new(TauriEvents(app.clone()));
    transfer::download(app, events, state.inner().clone(), conn_id, paths).await
}

#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, Shared>,
    conn_id: String,
    remote_dir: String,
    local_paths: Option<Vec<String>>,
    pick_folder: Option<bool>,
) -> Result<()> {
    let events = Arc::new(TauriEvents(app.clone()));
    transfer::upload(
        app,
        events,
        state.inner().clone(),
        conn_id,
        remote_dir,
        local_paths,
        pick_folder.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub fn transfer_cancel(state: State<'_, Shared>, transfer_id: String) {
    transfer::cancel(state.inner(), &transfer_id);
}

// The encrypted vault
//
// Key derivation takes a moment by design, so these run off the UI thread.

async fn vault_task<T: Send + 'static>(
    state: &State<'_, Shared>,
    work: impl FnOnce(&Shared) -> Result<T> + Send + 'static,
) -> Result<T> {
    let shared = state.inner().clone();
    tokio::task::spawn_blocking(move || work(&shared))
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
}

#[tauri::command]
pub fn vault_status(state: State<'_, Shared>) -> VaultInfo {
    state.store.info()
}

#[tauri::command]
pub async fn vault_unlock(state: State<'_, Shared>, password: zeroize::Zeroizing<String>) -> Result<VaultInfo> {
    vault_task(&state, move |s| s.store.unlock(&password)).await
}

#[tauri::command]
pub fn vault_lock(state: State<'_, Shared>) -> Result<VaultInfo> {
    state.store.lock()
}

/// Sets the master password, or changes it (then `current` is required).
#[tauri::command]
pub async fn vault_set_password(
    state: State<'_, Shared>,
    password: zeroize::Zeroizing<String>,
    current: Option<zeroize::Zeroizing<String>>,
) -> Result<VaultInfo> {
    vault_task(&state, move |s| s.store.set_password(&password, current.as_deref().map(String::as_str))).await
}

#[tauri::command]
pub async fn vault_remove_password(state: State<'_, Shared>, current: zeroize::Zeroizing<String>) -> Result<VaultInfo> {
    vault_task(&state, move |s| s.store.remove_password(&current)).await
}

#[tauri::command]
pub fn vault_skip(state: State<'_, Shared>) -> Result<VaultInfo> {
    state.store.skip_setup()
}

#[tauri::command]
pub async fn vault_retry(state: State<'_, Shared>) -> Result<VaultInfo> {
    vault_task(&state, |s| Ok(s.store.retry())).await
}

#[tauri::command]
pub async fn vault_reset(state: State<'_, Shared>) -> Result<VaultInfo> {
    vault_task(&state, |s| s.store.reset()).await
}

#[cfg(test)]
mod tests {
    use super::web_address;

    #[test]
    fn only_web_addresses_are_opened() {
        for ok in ["https://example.com", "http://10.0.0.5:8080/a?b=c#d", "HTTPS://Example.com/x"] {
            assert!(web_address(ok).is_some(), "{ok}");
        }
        for no in ["file:///etc/passwd", "javascript:alert(1)", "ssh://host", "smb://host/share", "/usr/bin/id", "--help", "C:\\Windows\\calc.exe", ""] {
            assert!(web_address(no).is_none(), "{no}");
        }
        // Nothing a shell would treat as special gets through in the host or as a space or quote.
        assert_eq!(web_address("https://example.com/a b\"c").unwrap().as_str(), "https://example.com/a%20b%22c");
    }
}
