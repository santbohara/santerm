//! SSH connections: host-key verification, authentication, and the
//! interactive shell that feeds the terminal.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::ssh_key::{Algorithm, PrivateKey};
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect, Preferred};
use russh_sftp::client::SftpSession;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

use zeroize::Zeroizing;

use crate::error::{AppError, Result};
use crate::model::{
    ConnectRequest, ConnectResult, FailCode, HostKeyPrompt, KnownHost, SecretKind,
};
use crate::state::{Events, Shared};
use crate::terminal::{self, Conn, OnClosed, Output, ShellCmd, FLUSH_BYTES, FLUSH_INTERVAL};

const TCP_TIMEOUT: Duration = Duration::from_secs(20);
const HOSTKEY_TIMEOUT: Duration = Duration::from_secs(180);

/// One signed-in connection. Terminals and the file explorer open channels on it.
pub struct SshLink {
    handle: Handle<SshHandler>,
    /// Opened on first use.
    sftp: AsyncMutex<Option<Arc<SftpSession>>>,
    /// Terminals using this connection. It closes when the last one ends.
    shells: Mutex<usize>,
}

impl SshLink {
    /// A new connection, already counting its first terminal.
    fn new(handle: Handle<SshHandler>) -> Arc<Self> {
        Arc::new(Self { handle, sftp: AsyncMutex::new(None), shells: Mutex::new(1) })
    }

    /// Counts another terminal. False once the last one has ended.
    fn claim(&self) -> bool {
        let mut shells = self.shells.lock().unwrap();
        if *shells == 0 {
            return false;
        }
        *shells += 1;
        true
    }

    async fn release(&self) {
        let last = {
            let mut shells = self.shells.lock().unwrap();
            *shells -= 1;
            *shells == 0
        };
        if last {
            let _ = self.handle.disconnect(Disconnect::ByApplication, "", "en").await;
        }
    }

    /// The folder the shell on this connection is in, read from `/proc` on the
    /// server over a channel of its own, so nothing is typed into the shell.
    /// None if the server can't say, or if it has shells in different folders.
    pub async fn shell_folder(&self) -> Option<String> {
        let ask = async {
            let mut channel = self.handle.channel_open_session().await.ok()?;
            channel.exec(true, FOLDER_PROBE).await.ok()?;
            let mut reply = Vec::new();
            while let Some(msg) = channel.wait().await {
                match msg {
                    ChannelMsg::Data { data } if reply.len() < 64 * 1024 => reply.extend_from_slice(&data),
                    ChannelMsg::Failure => return None,
                    ChannelMsg::Eof | ChannelMsg::Close => break,
                    _ => {}
                }
            }
            let _ = channel.close().await;
            Some(reply)
        };
        let reply = tokio::time::timeout(Duration::from_secs(5), ask).await.ok()??;
        folder_in(&String::from_utf8_lossy(&reply))
    }

    pub async fn sftp(&self) -> Result<Arc<SftpSession>> {
        let mut slot = self.sftp.lock().await;
        if let Some(s) = slot.as_ref() {
            return Ok(s.clone());
        }
        // A server that never answers would otherwise leave the file list empty forever.
        let open = async {
            let channel = self.handle.channel_open_session().await?;
            channel.request_subsystem(true, "sftp").await?;
            let cfg = russh_sftp::client::Config {
                max_concurrent_reads: 32,
                max_concurrent_writes: 32,
                request_timeout_secs: 30,
                ..Default::default()
            };
            Ok::<_, AppError>(SftpSession::new_with_config(channel.into_stream(), cfg).await?)
        };
        let session = tokio::time::timeout(Duration::from_secs(20), open)
            .await
            .map_err(|_| AppError::msg("The server didn't start file browsing (SFTP) in time. Check that SFTP is enabled on it."))??;
        let session = Arc::new(session);
        *slot = Some(session.clone());
        Ok(session)
    }
}

/// Finds the `sshd` this command runs under, then prints the folder of each
/// program it has on a terminal: the one in front, else the shell itself.
/// One line without single quotes inside, so any login shell passes it on.
const FOLDER_PROBE: &str = r#"sh -c 'p=$$; while [ "$p" -gt 1 ]; do read -r c < /proc/$p/comm || exit; case $c in sshd*|dropbear) break;; esac; p=$(sed -n "s/^PPid:[^0-9]*//p" /proc/$p/status); done; [ "$p" -gt 1 ] || exit; for d in /proc/[0-9]*; do read -r s < $d/stat || continue; set -- ${s##*\) }; [ "$2" = "$p" ] && [ "$5" != 0 ] || continue; f=$(readlink /proc/$6/cwd) || f=$(readlink $d/cwd) || continue; echo "santerm-folder:$f"; done' 2>/dev/null"#;

/// The one folder the probe's reply names.
fn folder_in(reply: &str) -> Option<String> {
    let mut folders = reply.lines().filter_map(|line| line.strip_prefix("santerm-folder:"));
    let first = folders.next()?;
    let usable = first.starts_with('/') && check_start_dir(first).is_ok();
    (usable && folders.all(|other| other == first)).then(|| first.to_string())
}

// Host key verification

pub struct SshHandler {
    events: Arc<dyn Events>,
    state: Shared,
    host: String,
    port: u16,
    rejected: Arc<AtomicBool>,
}

impl client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        // For a host certificate we pin the certified key, as for a plain key.
        // The CA is not evaluated, so the user's decision stands.
        let (fingerprint, algorithm) = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => {
                (key.fingerprint(HashAlg::Sha256).to_string(), key.algorithm().to_string())
            }
            PublicKeyOrCertificate::Certificate(cert) => {
                let key = cert.public_key();
                (key.fingerprint(HashAlg::Sha256).to_string(), key.algorithm().to_string())
            }
        };

        let known = self.state.store.known_host(&self.host, self.port);
        if let Some(k) = &known {
            if k.fingerprint == fingerprint {
                return Ok(true);
            }
        }

        // Unknown or changed key: ask the user, and wait for the answer.
        let request_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.state
            .pending_hostkeys
            .lock()
            .unwrap()
            .insert(request_id.clone(), tx);

        let prompt = HostKeyPrompt {
            request_id: request_id.clone(),
            host: self.host.clone(),
            port: self.port,
            algorithm: algorithm.clone(),
            fingerprint: fingerprint.clone(),
            changed_from: known.map(|k| k.fingerprint),
        };
        let accepted = if self.events.host_key_prompt(&prompt) {
            matches!(tokio::time::timeout(HOSTKEY_TIMEOUT, rx).await, Ok(Ok(true)))
        } else {
            false
        };
        self.state.pending_hostkeys.lock().unwrap().remove(&request_id);

        if accepted {
            // Failing to persist only means we ask again next time.
            let _ = self.state.store.trust_host(
                &self.host,
                self.port,
                KnownHost { algorithm, fingerprint },
            );
            Ok(true)
        } else {
            self.rejected.store(true, Ordering::SeqCst);
            Ok(false)
        }
    }
}

/// Resolves a pending host-key prompt.
pub fn respond_host_key(state: &Shared, request_id: &str, accept: bool) {
    if let Some(tx) = state.pending_hostkeys.lock().unwrap().remove(request_id) {
        let _ = tx.send(accept);
    }
}

// Connecting

pub async fn connect(
    events: Arc<dyn Events>,
    state: Shared,
    req: ConnectRequest,
    output: Output,
    closed: OnClosed,
) -> ConnectResult {
    match connect_inner(events, state, req, output, closed).await {
        Ok(result) => result,
        Err(e) => ConnectResult::fail(FailCode::Failed, e.to_string()),
    }
}

async fn connect_inner(
    events: Arc<dyn Events>,
    state: Shared,
    req: ConnectRequest,
    output: Output,
    closed: OnClosed,
) -> Result<ConnectResult> {
    let target = &req.target;
    // Saved data is only available while the vault is open.
    state.store.ensure_usable()?;
    if let Some(dir) = target.start_dir.as_deref() {
        check_start_dir(dir)?;
    }

    let typed = req.secrets.clone().unwrap_or_default();
    let stored = |kind: SecretKind| {
        target
            .profile_id
            .as_deref()
            .and_then(|id| state.store.secret(id, kind))
    };
    let typed_or_stored = |typed: &Option<String>, kind: SecretKind| -> Option<Zeroizing<String>> {
        typed
            .as_deref()
            .filter(|p| !p.is_empty())
            .map(|p| Zeroizing::new(p.to_string()))
            .or_else(|| stored(kind))
    };
    let password = typed_or_stored(&typed.password, SecretKind::Password);
    let passphrase = typed_or_stored(&typed.passphrase, SecretKind::Passphrase);
    let password_ref = password.as_ref().map(|p| p.as_str());
    let passphrase_ref = passphrase.as_ref().map(|p| p.as_str());

    // Collect the credentials first, so missing ones are asked for before connecting.
    let mut keys: Vec<PrivateKey> = Vec::new();
    match target.auth {
        crate::model::AuthMethod::Password => {
            if password_ref.is_none() {
                return Ok(ConnectResult::need_secret(
                    SecretKind::Password,
                    format!("Password for {}@{}", target.username, target.host),
                ));
            }
        }
        crate::model::AuthMethod::Key => {
            match prepare_keys(events.home_dir(), target.private_key_path.as_deref(), passphrase_ref) {
                Ok(k) => keys = k,
                Err(result) => return Ok(result),
            }
        }
        crate::model::AuthMethod::Agent => {}
    }

    // TCP first (with a timeout), then the handshake. The handshake can wait
    // on the user's host-key decision, so it must not share that timeout.
    let stream = match tokio::time::timeout(
        TCP_TIMEOUT,
        TcpStream::connect((target.host.as_str(), target.port)),
    )
    .await
    {
        Err(_) => {
            return Ok(ConnectResult::fail(
                FailCode::Failed,
                format!("Timed out connecting to {}:{}.", target.host, target.port),
            ))
        }
        Ok(Err(e)) => {
            return Ok(ConnectResult::fail(
                FailCode::Failed,
                describe_connect_error(&e, &target.host, target.port),
            ))
        }
        Ok(Ok(s)) => s,
    };
    let _ = stream.set_nodelay(true);

    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(15)),
        keepalive_max: 3,
        inactivity_timeout: None,
        nodelay: true,
        preferred: preferred_algorithms(),
        ..Default::default()
    });
    let rejected = Arc::new(AtomicBool::new(false));
    let handler = SshHandler {
        events: events.clone(),
        state: state.clone(),
        host: target.host.clone(),
        port: target.port,
        rejected: rejected.clone(),
    };

    let mut handle = match client::connect_stream(config, stream, handler).await {
        Ok(h) => h,
        Err(e) => {
            return Ok(if rejected.load(Ordering::SeqCst) {
                ConnectResult::fail(
                    FailCode::HostKeyRejected,
                    "The server's host key wasn't trusted, so the connection was cancelled.",
                )
            } else {
                ConnectResult::fail(FailCode::Failed, format!("SSH handshake failed: {e}"))
            });
        }
    };

    let user = target.username.clone();
    let authenticated = match target.auth {
        crate::model::AuthMethod::Password => {
            let pw = password_ref.unwrap_or_default();
            if auth_password(&mut handle, &user, pw).await? {
                true
            } else {
                return Ok(ConnectResult::need_secret(
                    SecretKind::Password,
                    "Authentication failed. Check the username and password.",
                ));
            }
        }
        crate::model::AuthMethod::Key => auth_keys(&mut handle, &user, keys).await?,
        crate::model::AuthMethod::Agent => match auth_agent(&mut handle, &user).await {
            Ok(ok) => ok,
            Err(message) => return Ok(ConnectResult::fail(FailCode::Failed, message)),
        },
    };
    if !authenticated {
        let hint = match target.auth {
            crate::model::AuthMethod::Key => {
                "The server didn't accept the key. Check the username and that the public key is in the server's authorized_keys."
            }
            _ => "The server didn't accept any of the SSH agent's keys.",
        };
        return Ok(ConnectResult::fail(FailCode::AuthFailed, hint));
    }

    // Remember typed secrets only after they worked.
    if req.remember {
        if let Some(id) = target.profile_id.as_deref() {
            // Failing to save only means we ask again next time.
            let _ = state.store.remember_secrets(
                id,
                target.auth,
                typed.password.as_deref(),
                typed.passphrase.as_deref(),
            );
        }
    }

    let shell = ShellRequest {
        conn_id: req.conn_id.clone(),
        cols: req.cols,
        rows: req.rows,
        start_dir: target.start_dir.clone(),
    };
    start_shell(&state, SshLink::new(handle), shell, output, closed).await?;
    Ok(ConnectResult::success(None))
}

/// Where and how big a new terminal is.
pub struct ShellRequest {
    pub conn_id: String,
    pub cols: u32,
    pub rows: u32,
    pub start_dir: Option<String>,
}

/// Another terminal on the connection that `source_id` already has, so there is
/// no second sign-in. Fails if that connection has ended, or the server won't
/// allow another shell on it (OpenSSH's `MaxSessions`).
pub async fn open_shell(
    state: Shared,
    source_id: &str,
    shell: ShellRequest,
    output: Output,
    closed: OnClosed,
) -> Result<()> {
    state.store.ensure_usable()?;
    if let Some(dir) = shell.start_dir.as_deref() {
        check_start_dir(dir)?;
    }
    let link = state.conn(source_id)?.link().cloned().filter(|link| link.claim());
    let link = link.ok_or(AppError::NotConnected)?;
    start_shell(&state, link, shell, output, closed).await
}

/// Runs a shell on a new channel. The caller has already counted it on the link.
async fn start_shell(
    state: &Shared,
    link: Arc<SshLink>,
    shell: ShellRequest,
    output: Output,
    closed: OnClosed,
) -> Result<()> {
    let opened = tokio::time::timeout(TCP_TIMEOUT, open_channel(&link, &shell))
        .await
        .unwrap_or_else(|_| Err(AppError::msg("The server didn't answer.")));
    let channel = match opened {
        Ok(channel) => channel,
        Err(e) => {
            link.release().await;
            return Err(e);
        }
    };

    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let conn = Arc::new(Conn::ssh(cmd_tx, link.clone()));
    // Replaces any previous terminal with this id (reconnect).
    terminal::register(state, &shell.conn_id, conn.clone());

    let state = state.clone();
    tokio::spawn(async move {
        let reason = run_shell(channel, cmd_rx, output).await;
        terminal::unregister(&state, &shell.conn_id, &conn);
        link.release().await;
        closed(reason);
    });
    Ok(())
}

async fn open_channel(link: &SshLink, shell: &ShellRequest) -> Result<russh::Channel<client::Msg>> {
    let channel = link.handle.channel_open_session().await?;
    channel
        .request_pty(false, "xterm-256color", shell.cols.max(1), shell.rows.max(1), 0, 0, &[])
        .await?;
    channel.request_shell(true).await?;
    if let Some(dir) = shell.start_dir.as_deref().filter(|d| !d.trim().is_empty()) {
        let cmd = format!("cd -- {}\n", shell_quote(dir));
        channel.data(cmd.as_bytes()).await?;
    }
    Ok(channel)
}

/// Why a shell ended when nobody ended it. The UI reconnects on exactly this text
/// (`CONNECTION_LOST` in src/lib/connections.ts).
const LOST: &str = "Connection lost.";

/// Pumps bytes between the SSH channel and the UI until either side ends.
/// Returns why it ended: `None` for a normal logout.
async fn run_shell(
    mut channel: russh::Channel<client::Msg>,
    mut rx: mpsc::UnboundedReceiver<ShellCmd>,
    output: Output,
) -> Option<String> {
    let mut pending: Vec<u8> = Vec::new();
    let mut flush_at: Option<tokio::time::Instant> = None;
    let mut reason: Option<String> = None;

    loop {
        let timer = async {
            match flush_at {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending::<()>().await,
            }
        };

        tokio::select! {
            _ = timer => {
                flush(&output, &mut pending);
                flush_at = None;
            }
            msg = channel.wait() => match msg {
                Some(ChannelMsg::Data { data }) => {
                    pending.extend_from_slice(&data);
                    if pending.len() >= FLUSH_BYTES {
                        flush(&output, &mut pending);
                        flush_at = None;
                    } else if flush_at.is_none() {
                        flush_at = Some(tokio::time::Instant::now() + FLUSH_INTERVAL);
                    }
                }
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    pending.extend_from_slice(&data);
                    if flush_at.is_none() {
                        flush_at = Some(tokio::time::Instant::now() + FLUSH_INTERVAL);
                    }
                }
                Some(ChannelMsg::Failure) => {
                    reason = Some("The server refused to start a shell.".into());
                    break;
                }
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) => break,
                Some(_) => {}
                None => {
                    reason = Some(LOST.into());
                    break;
                }
            },
            cmd = rx.recv() => match cmd {
                Some(ShellCmd::Write(bytes)) => {
                    if channel.data(&bytes[..]).await.is_err() {
                        reason = Some(LOST.into());
                        break;
                    }
                }
                Some(ShellCmd::Resize(cols, rows)) => {
                    let _ = channel.window_change(cols, rows, 0, 0).await;
                }
                Some(ShellCmd::Close) | None => break,
            },
        }
    }

    flush(&output, &mut pending);
    let _ = channel.close().await;
    reason
}

fn flush(output: &Output, pending: &mut Vec<u8>) {
    if !pending.is_empty() {
        output(std::mem::take(pending));
    }
}

// Authentication helpers

async fn auth_password(handle: &mut Handle<SshHandler>, user: &str, password: &str) -> Result<bool> {
    if handle.authenticate_password(user, password).await?.success() {
        return Ok(true);
    }
    // Many servers expose password login only as keyboard-interactive (PAM).
    let mut reply = handle
        .authenticate_keyboard_interactive_start(user, None::<String>)
        .await?;
    for _ in 0..4 {
        match reply {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                let answers = prompts.iter().map(|_| password.to_string()).collect();
                reply = handle.authenticate_keyboard_interactive_respond(answers).await?;
            }
        }
    }
    Ok(false)
}

async fn auth_keys(handle: &mut Handle<SshHandler>, user: &str, keys: Vec<PrivateKey>) -> Result<bool> {
    let hash = handle.best_supported_rsa_hash().await?.flatten();
    for key in keys {
        let result = handle
            .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
            .await?;
        if result.success() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Authenticates with whatever keys the SSH agent holds. `Err` carries a
/// message for the user (agent missing, etc.).
async fn auth_agent(
    handle: &mut Handle<SshHandler>,
    user: &str,
) -> std::result::Result<bool, String> {
    #[cfg(unix)]
    {
        let agent = AgentClient::connect_env().await.map_err(|_| {
            "No SSH agent found. Start ssh-agent (SSH_AUTH_SOCK) or choose another sign-in method."
                .to_string()
        })?;
        agent_login(handle, user, agent).await
    }
    #[cfg(windows)]
    {
        // The built-in OpenSSH agent first, then PuTTY's Pageant.
        match AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            Ok(agent) => agent_login(handle, user, agent).await,
            Err(_) => {
                let agent = AgentClient::connect_pageant().await.map_err(|_| {
                    "No SSH agent found. Start the OpenSSH agent or Pageant, or choose another sign-in method."
                        .to_string()
                })?;
                agent_login(handle, user, agent).await
            }
        }
    }
}

async fn agent_login<S>(
    handle: &mut Handle<SshHandler>,
    user: &str,
    mut agent: AgentClient<S>,
) -> std::result::Result<bool, String>
where
    S: AgentStream + Send + Unpin + 'static,
{
    let identities = agent
        .request_identities()
        .await
        .map_err(|e| format!("Couldn't read keys from the SSH agent: {e}"))?;
    if identities.is_empty() {
        return Err("The SSH agent has no keys loaded. Add one with ssh-add.".into());
    }
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .map_err(|e| e.to_string())?
        .flatten();
    for identity in identities {
        let result = handle
            .authenticate_publickey_with(user, identity.public_key().into_owned(), hash, &mut agent)
            .await
            .map_err(|e| format!("SSH agent error: {e}"))?;
        if result.success() {
            return Ok(true);
        }
    }
    Ok(false)
}

enum KeyLoad {
    Loaded(PrivateKey),
    NeedPassphrase { wrong: bool },
    Bad(String),
}

fn load_key(path: &Path, passphrase: Option<&str>) -> KeyLoad {
    match keys::load_secret_key(path, passphrase) {
        Ok(k) => KeyLoad::Loaded(k),
        Err(keys::Error::KeyIsEncrypted) => KeyLoad::NeedPassphrase { wrong: false },
        Err(e) => {
            if passphrase.is_some() {
                KeyLoad::NeedPassphrase { wrong: true }
            } else {
                KeyLoad::Bad(e.to_string())
            }
        }
    }
}

/// Loads the chosen key, or the usual default keys in `~/.ssh`. `Err` is a
/// ready-to-return result (passphrase needed, file missing, ...).
fn prepare_keys(
    home: Option<PathBuf>,
    path: Option<&str>,
    passphrase: Option<&str>,
) -> std::result::Result<Vec<PrivateKey>, ConnectResult> {
    let candidates: Vec<PathBuf> = match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => vec![expand_home(p, home.as_deref())],
        None => match &home {
            Some(h) => ["id_ed25519", "id_ecdsa", "id_rsa"]
                .iter()
                .map(|n| h.join(".ssh").join(n))
                .filter(|p| p.is_file())
                .collect(),
            None => vec![],
        },
    };

    if candidates.is_empty() {
        return Err(ConnectResult::fail(
            FailCode::Failed,
            "No private key found in ~/.ssh. Choose a key file in the session settings.",
        ));
    }

    let mut loaded = Vec::new();
    let mut need_passphrase: Option<bool> = None;
    let mut last_error = None;
    for candidate in &candidates {
        if !candidate.is_file() {
            return Err(ConnectResult::fail(
                FailCode::Failed,
                format!("Key file not found: {}", candidate.display()),
            ));
        }
        match load_key(candidate, passphrase) {
            KeyLoad::Loaded(k) => loaded.push(k),
            KeyLoad::NeedPassphrase { wrong } => need_passphrase = Some(wrong),
            KeyLoad::Bad(e) => last_error = Some(format!("{}: {e}", candidate.display())),
        }
    }

    if !loaded.is_empty() {
        return Ok(loaded);
    }
    if let Some(wrong) = need_passphrase {
        let msg = if wrong {
            "That passphrase didn't unlock the key."
        } else {
            "Passphrase for your private key"
        };
        return Err(ConnectResult::need_secret(SecretKind::Passphrase, msg));
    }
    Err(ConnectResult::fail(
        FailCode::Failed,
        last_error.unwrap_or_else(|| "Couldn't read the private key.".into()),
    ))
}

fn expand_home(path: &str, home: Option<&Path>) -> PathBuf {
    if let (Some(rest), Some(home)) = (path.strip_prefix("~/"), home) {
        return home.join(rest);
    }
    PathBuf::from(path)
}

fn describe_connect_error(e: &std::io::Error, host: &str, port: u16) -> String {
    use std::io::ErrorKind::*;
    let text = e.to_string();
    match e.kind() {
        ConnectionRefused => format!("{host}:{port} refused the connection. Is an SSH server running on that port?"),
        TimedOut => format!("Timed out connecting to {host}:{port}."),
        _ if text.contains("lookup") || text.contains("resolve") || text.contains("Name or service") => {
            format!("Couldn't find a host named \"{host}\". Check the address.")
        }
        _ => format!("Couldn't connect to {host}:{port}: {text}"),
    }
}

/// The library defaults (hybrid post-quantum and curve25519 key exchange,
/// ChaCha20/AES-GCM/AES-CTR, SHA-2 MACs) minus the one legacy leftover: the
/// SHA-1 `ssh-rsa` host-key signature, which OpenSSH itself has disabled since
/// 8.8. Servers must offer ed25519, ECDSA or RSA with SHA-2.
fn preferred_algorithms() -> Preferred {
    let mut preferred = Preferred::DEFAULT;
    preferred.key = std::borrow::Cow::Owned(
        Preferred::DEFAULT
            .key
            .iter()
            .filter(|a| !matches!(a, Algorithm::Rsa { hash: None }))
            .cloned()
            .collect(),
    );
    preferred
}

/// A start folder is typed into the remote shell, so it must not contain
/// anything the terminal would act on rather than type (Ctrl+C, Ctrl+U, an
/// escape, a newline...). Such a name could run commands in the user's shell.
pub fn check_start_dir(dir: &str) -> Result<()> {
    if has_control_chars(dir) {
        return Err(AppError::msg("That folder name contains control characters, so it can't be used."));
    }
    Ok(())
}

pub fn has_control_chars(text: &str) -> bool {
    text.chars().any(char::is_control)
}

/// Quotes a string for POSIX shells.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use super::folder_in;

    #[test]
    fn takes_a_folder_only_when_the_reply_is_clear() {
        let one = "Welcome!\nsanterm-folder:/var/log\nsanterm-folder:/var/log\n";
        assert_eq!(folder_in(one).as_deref(), Some("/var/log"));
        assert_eq!(folder_in("santerm-folder:/a\nsanterm-folder:/b\n"), None);
        assert_eq!(folder_in("santerm-folder:relative\n"), None);
        assert_eq!(folder_in("santerm-folder:/bad\u{7}name\n"), None);
        assert_eq!(folder_in("sh: not found\n"), None);
    }
}
