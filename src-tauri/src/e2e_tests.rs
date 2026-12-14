//! End-to-end tests against a real OpenSSH server on this machine.
//!
//! They are skipped unless these variables are set:
//!   SANTERM_E2E_PORT      port of the test sshd (it listens on 127.0.0.1)
//!   SANTERM_E2E_KEY       private key sshd accepts (no passphrase)
//!   SANTERM_E2E_ENC_KEY   private key sshd accepts, passphrase "testpass"
//!   SANTERM_E2E_BAD_KEY   private key sshd does NOT accept
//!   SANTERM_E2E_HOST_FP   the server's SHA256 host-key fingerprint
//!
//! The server must run as the same user as the tests (the SFTP assertions
//! read the server's files straight from disk).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::model::{
    AuthMethod, ConnectRequest, ConnectResult, ConnectTarget, EntryKind, FailCode, HostKeyPrompt,
    KnownHost, SecretKind, SessionSecrets, TransferEvent, TransferState,
};
use crate::sftp;
use crate::ssh;
use crate::terminal::{self, ShellCmd};
use crate::state::{AppState, Events, Shared};
use crate::store::Store;
use crate::transfer;

struct Cfg {
    port: u16,
    key: String,
    enc_key: String,
    bad_key: String,
    host_fp: String,
}

fn cfg() -> Option<Cfg> {
    let get = |k: &str| std::env::var(k).ok();
    Some(Cfg {
        port: get("SANTERM_E2E_PORT")?.parse().ok()?,
        key: get("SANTERM_E2E_KEY")?,
        enc_key: get("SANTERM_E2E_ENC_KEY")?,
        bad_key: get("SANTERM_E2E_BAD_KEY")?,
        host_fp: get("SANTERM_E2E_HOST_FP")?,
    })
}

macro_rules! require_server {
    () => {
        match cfg() {
            Some(c) => c,
            None => {
                eprintln!("skipped: SANTERM_E2E_* not set");
                return;
            }
        }
    };
}

/// Stands in for the UI: answers host-key prompts and records events.
struct TestEvents {
    state: OnceLock<Shared>,
    accept_host_keys: AtomicBool,
    cancel_transfers_on_start: AtomicBool,
    prompts: Mutex<Vec<HostKeyPrompt>>,
    transfers: Mutex<Vec<TransferEvent>>,
}

impl Events for TestEvents {
    fn host_key_prompt(&self, prompt: &HostKeyPrompt) -> bool {
        self.prompts.lock().unwrap().push(prompt.clone());
        ssh::respond_host_key(
            self.state.get().unwrap(),
            &prompt.request_id,
            self.accept_host_keys.load(Ordering::SeqCst),
        );
        true
    }

    fn transfer(&self, event: &TransferEvent) {
        self.transfers.lock().unwrap().push(event.clone());
        if self.cancel_transfers_on_start.load(Ordering::SeqCst)
            && event.state == TransferState::Running
            && event.bytes == 0
        {
            transfer::cancel(self.state.get().unwrap(), &event.id);
        }
    }

    fn home_dir(&self) -> Option<PathBuf> {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn setup(accept_host_keys: bool) -> (Shared, Arc<TestEvents>) {
    let state: Shared = Arc::new(AppState::new(Store::memory()));
    let events = Arc::new(TestEvents {
        state: OnceLock::new(),
        accept_host_keys: AtomicBool::new(accept_host_keys),
        cancel_transfers_on_start: AtomicBool::new(false),
        prompts: Mutex::new(Vec::new()),
        transfers: Mutex::new(Vec::new()),
    });
    events.state.set(state.clone()).ok();
    (state, events)
}

struct Live {
    result: ConnectResult,
    output: Arc<Mutex<Vec<u8>>>,
    closed: oneshot::Receiver<Option<String>>,
}

fn request(cfg: &Cfg, id: &str, key: &str, secrets: Option<SessionSecrets>) -> ConnectRequest {
    ConnectRequest {
        conn_id: id.into(),
        target: ConnectTarget {
            profile_id: None,
            host: "127.0.0.1".into(),
            port: cfg.port,
            username: std::env::var("USER").unwrap_or_else(|_| "root".into()),
            auth: AuthMethod::Key,
            private_key_path: Some(key.into()),
            start_dir: None,
        },
        secrets,
        remember: false,
        cols: 100,
        rows: 30,
    }
}

type Sinks = (Arc<Mutex<Vec<u8>>>, oneshot::Receiver<Option<String>>, terminal::Output, terminal::OnClosed);

/// Where a test terminal's output and closing note go.
fn sinks() -> Sinks {
    let output = Arc::new(Mutex::new(Vec::new()));
    let sink = output.clone();
    let on_output: terminal::Output = Arc::new(move |bytes| sink.lock().unwrap().extend(bytes));
    let (tx, closed) = oneshot::channel();
    let on_closed: terminal::OnClosed = Box::new(move |reason| {
        let _ = tx.send(reason);
    });
    (output, closed, on_output, on_closed)
}

async fn connect(events: &Arc<TestEvents>, state: &Shared, req: ConnectRequest) -> Live {
    let (output, closed, on_output, on_closed) = sinks();
    let result = ssh::connect(events.clone(), state.clone(), req, on_output, on_closed).await;
    Live { result, output, closed }
}

struct Pane {
    id: String,
    output: Arc<Mutex<Vec<u8>>>,
    closed: oneshot::Receiver<Option<String>>,
}

async fn split(state: &Shared, source: &str, id: String, start_dir: Option<&str>) -> crate::error::Result<Pane> {
    let (output, closed, on_output, on_closed) = sinks();
    let shell = ssh::ShellRequest {
        conn_id: id.clone(),
        cols: 80,
        rows: 24,
        start_dir: start_dir.map(String::from),
    };
    ssh::open_shell(state.clone(), source, shell, on_output, on_closed).await?;
    Ok(Pane { id, output, closed })
}

/// Which TCP connection a shell arrived on, as the server sees it.
async fn connection_of(state: &Shared, id: &str, output: &Arc<Mutex<Vec<u8>>>) -> String {
    output.lock().unwrap().clear();
    // The empty quotes keep the echoed command line from matching "via<".
    state.conn(id).unwrap().send(ShellCmd::Write(b"echo v''ia\"<$SSH_CONNECTION>\"\n".to_vec()));
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        if let Some((_, rest)) = text.split_once("via<") {
            if let Some((found, _)) = rest.split_once('>') {
                return found.to_string();
            }
        }
        assert!(Instant::now() < deadline, "no connection info; got {text:?}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

async fn wait_for_output(out: &Arc<Mutex<Vec<u8>>>, needle: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let text = String::from_utf8_lossy(&out.lock().unwrap()).into_owned();
        if text.contains(needle) {
            return text;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {needle:?}; got {text:?}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Waits until `count` transfers have finished and returns their last events.
async fn finished_transfers(events: &Arc<TestEvents>, count: usize) -> Vec<TransferEvent> {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let mut latest: Vec<TransferEvent> = Vec::new();
        for e in events.transfers.lock().unwrap().iter() {
            match latest.iter_mut().find(|l| l.id == e.id) {
                Some(slot) => *slot = e.clone(),
                None => latest.push(e.clone()),
            }
        }
        let done: Vec<_> = latest.into_iter().filter(|e| e.state != TransferState::Running).collect();
        if done.len() >= count {
            return done;
        }
        assert!(Instant::now() < deadline, "transfers did not finish in time");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn scratch(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Deterministic pseudo-random bytes, so corruption can't hide in zeros.
fn noise(len: usize) -> Vec<u8> {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 24) as u8
        })
        .collect()
}

// -

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_shell_says_which_folder_it_is_in() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let dir = scratch("santerm folder's");
    let here = dir.canonicalize().unwrap().to_str().unwrap().to_string();
    let folder_of = |id: &str| {
        let conn = state.conn(id).unwrap();
        async move { conn.folder().await }
    };
    let type_in = |id: &str, line: String| state.conn(id).unwrap().send(ShellCmd::Write(line.into_bytes()));

    let first = connect(&events, &state, request(&cfg, "a", &cfg.key, None)).await;
    assert!(first.result.ok, "connect failed: {:?}", first.result.message);
    // Moved there by hand, as a user would, so the shell reports nothing.
    type_in("a", format!("cd \"{here}\" && echo arr''ived\n"));
    wait_for_output(&first.output, "arrived").await;
    assert_eq!(folder_of("a").await, Some(here.clone()));

    // With a program in front, it is still the folder that program runs in.
    type_in("a", "echo wait''ing; sleep 30\n".into());
    wait_for_output(&first.output, "waiting").await;
    assert_eq!(folder_of("a").await, Some(here.clone()));
    type_in("a", "\u{3}".into());

    // Two shells on one connection: there is an answer only if they agree.
    let pane = split(&state, "a", "p".into(), Some(&here)).await.expect("another shell");
    type_in("p", "echo rea''dy\n".into());
    wait_for_output(&pane.output, "ready").await;
    assert_eq!(folder_of("a").await, Some(here.clone()));
    type_in("p", "cd / && echo mov''ed\n".into());
    wait_for_output(&pane.output, "moved").await;
    assert_eq!(folder_of("a").await, None);

    state.conn("p").unwrap().send(ShellCmd::Close);
    pane.closed.await.unwrap();
    state.conn("a").unwrap().send(ShellCmd::Close);
    first.closed.await.unwrap();
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn split_shells_share_one_connection() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let dir = scratch("santerm-split");
    let folder = dir.file_name().unwrap().to_str().unwrap().to_string();

    let first = connect(&events, &state, request(&cfg, "a", &cfg.key, None)).await;
    assert!(first.result.ok, "connect failed: {:?}", first.result.message);
    let mut panes = Vec::new();
    for i in 0..7 {
        panes.push(split(&state, "a", format!("p{i}"), dir.to_str()).await.expect("another shell"));
    }

    // Eight shells, one connection, each starting in the folder asked for.
    let via = connection_of(&state, "a", &first.output).await;
    for pane in &panes {
        assert_eq!(connection_of(&state, &pane.id, &pane.output).await, via);
        state.conn(&pane.id).unwrap().send(ShellCmd::Write(b"pwd\n".to_vec()));
        wait_for_output(&pane.output, &folder).await;
    }
    // The file explorer still fits beside eight terminals.
    sftp::home(&state.conn("p3").unwrap()).await.expect("sftp alongside");

    // Closing the first terminal leaves the connection to the others.
    state.conn("a").unwrap().send(ShellCmd::Close);
    first.closed.await.unwrap();
    assert!(split(&state, "a", "late".into(), None).await.is_err(), "that terminal is gone");
    assert_eq!(connection_of(&state, "p0", &panes[0].output).await, via);
    sftp::home(&state.conn("p0").unwrap()).await.expect("sftp after the first closed");

    for pane in panes {
        state.conn(&pane.id).unwrap().send(ShellCmd::Close);
        assert_eq!(pane.closed.await.unwrap(), None);
    }
    assert!(state.conns.lock().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_server_that_refuses_more_shells_keeps_the_open_ones() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let first = connect(&events, &state, request(&cfg, "a", &cfg.key, None)).await;
    assert!(first.result.ok);

    // OpenSSH allows ten sessions on a connection unless told otherwise.
    let mut panes = Vec::new();
    let mut refused = false;
    for i in 0..12 {
        match split(&state, "a", format!("p{i}"), None).await {
            Ok(pane) => panes.push(pane),
            Err(_) => {
                refused = true;
                break;
            }
        }
    }
    assert!(refused, "the server accepted {} extra shells", panes.len());
    connection_of(&state, "a", &first.output).await;
    connection_of(&state, "p0", &panes[0].output).await;

    for pane in panes {
        state.conn(&pane.id).unwrap().send(ShellCmd::Close);
        pane.closed.await.unwrap();
    }
    state.conn("a").unwrap().send(ShellCmd::Close);
    first.closed.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn shell_roundtrip_resize_and_trusted_host() {
    let cfg = require_server!();
    let (state, events) = setup(true);

    let live = connect(&events, &state, request(&cfg, "a", &cfg.key, None)).await;
    assert!(live.result.ok, "connect failed: {:?}", live.result.message);

    // First contact asks the user, with the server's real fingerprint.
    {
        let prompts = events.prompts.lock().unwrap();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].fingerprint, cfg.host_fp);
        assert_eq!(prompts[0].algorithm, "ssh-ed25519");
        assert!(prompts[0].changed_from.is_none());
    }

    let conn = state.conn("a").unwrap();
    conn.send(ShellCmd::Write(b"echo santerm-$((20+22))\n".to_vec()));
    wait_for_output(&live.output, "santerm-42").await;

    // The PTY was opened with the size we asked for, and resize reaches it.
    live.output.lock().unwrap().clear();
    conn.send(ShellCmd::Write(b"stty size\n".to_vec()));
    wait_for_output(&live.output, "30 100").await;
    conn.send(ShellCmd::Resize(120, 40));
    tokio::time::sleep(Duration::from_millis(200)).await;
    live.output.lock().unwrap().clear();
    conn.send(ShellCmd::Write(b"stty size\n".to_vec()));
    wait_for_output(&live.output, "40 120").await;

    // UTF-8 survives both directions.
    live.output.lock().unwrap().clear();
    conn.send(ShellCmd::Write("echo héllo-日本-✓\n".as_bytes().to_vec()));
    wait_for_output(&live.output, "héllo-日本-✓").await;

    // A second connection to the same host doesn't ask again.
    let second = connect(&events, &state, request(&cfg, "b", &cfg.key, None)).await;
    assert!(second.result.ok);
    assert_eq!(events.prompts.lock().unwrap().len(), 1, "trusted host must not prompt again");

    // Closing ends the shell and reports a normal logout.
    conn.send(ShellCmd::Close);
    let reason = tokio::time::timeout(Duration::from_secs(5), live.closed).await.unwrap().unwrap();
    assert_eq!(reason, None);
    assert!(state.conn("a").is_err(), "closed connection must be forgotten");

    state.conn("b").unwrap().send(ShellCmd::Close);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn typing_exit_ends_the_session_cleanly() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let live = connect(&events, &state, request(&cfg, "x", &cfg.key, None)).await;
    assert!(live.result.ok);

    state.conn("x").unwrap().send(ShellCmd::Write(b"exit\n".to_vec()));
    let reason = tokio::time::timeout(Duration::from_secs(5), live.closed).await.unwrap().unwrap();
    assert_eq!(reason, None, "a normal logout is not an error");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_host_key_cancels_the_connection() {
    let cfg = require_server!();
    let (state, events) = setup(false);
    let live = connect(&events, &state, request(&cfg, "r", &cfg.key, None)).await;
    assert!(!live.result.ok);
    assert!(matches!(live.result.code, Some(FailCode::HostKeyRejected)), "{:?}", live.result);
    assert!(state.store.known_host("127.0.0.1", cfg.port).is_none(), "a rejected key must not be remembered");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changed_host_key_warns_and_keeps_the_old_one() {
    let cfg = require_server!();
    let (state, events) = setup(false);
    state
        .store
        .trust_host(
            "127.0.0.1",
            cfg.port,
            KnownHost { algorithm: "ssh-ed25519".into(), fingerprint: "SHA256:previouslytrustedkey".into() },
        )
        .unwrap();

    let live = connect(&events, &state, request(&cfg, "c", &cfg.key, None)).await;
    assert!(matches!(live.result.code, Some(FailCode::HostKeyRejected)));

    let prompts = events.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].changed_from.as_deref(), Some("SHA256:previouslytrustedkey"));
    assert_eq!(prompts[0].fingerprint, cfg.host_fp);
    assert_eq!(
        state.store.known_host("127.0.0.1", cfg.port).unwrap().fingerprint,
        "SHA256:previouslytrustedkey",
        "declining must leave the trusted key untouched"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unauthorized_key_is_reported_as_auth_failure() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let live = connect(&events, &state, request(&cfg, "bad", &cfg.bad_key, None)).await;
    assert!(!live.result.ok);
    assert!(matches!(live.result.code, Some(FailCode::AuthFailed)), "{:?}", live.result);
    assert!(state.conn("bad").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn encrypted_key_asks_for_a_passphrase_then_connects() {
    let cfg = require_server!();
    let (state, events) = setup(true);

    // No passphrase: asked for before touching the network.
    let first = connect(&events, &state, request(&cfg, "e", &cfg.enc_key, None)).await;
    assert!(!first.result.ok);
    assert!(matches!(first.result.code, Some(FailCode::SecretRequired)));
    assert!(matches!(first.result.secret, Some(SecretKind::Passphrase)));
    assert!(events.prompts.lock().unwrap().is_empty(), "must not connect before having the passphrase");

    // Wrong passphrase: asked again, and told why.
    let secrets = SessionSecrets { password: None, passphrase: Some("nope".into()) };
    let wrong = connect(&events, &state, request(&cfg, "e", &cfg.enc_key, Some(secrets))).await;
    assert!(matches!(wrong.result.code, Some(FailCode::SecretRequired)));
    assert!(wrong.result.message.as_deref().unwrap_or("").contains("didn't unlock"));

    let secrets = SessionSecrets { password: None, passphrase: Some("testpass".into()) };
    let ok = connect(&events, &state, request(&cfg, "e", &cfg.enc_key, Some(secrets))).await;
    assert!(ok.result.ok, "{:?}", ok.result.message);
    state.conn("e").unwrap().send(ShellCmd::Close);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unreachable_server_gives_a_readable_error() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let mut req = request(&cfg, "dead", &cfg.key, None);
    req.target.port = 1; // nothing listens here
    let live = connect(&events, &state, req).await;
    assert!(!live.result.ok);
    let msg = live.result.message.unwrap();
    assert!(msg.contains("refused"), "unexpected message: {msg}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sftp_browse_transfer_rename_and_delete() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    let live = connect(&events, &state, request(&cfg, "f", &cfg.key, None)).await;
    assert!(live.result.ok, "{:?}", live.result.message);
    let conn = state.conn("f").unwrap();

    // Home folder and a fresh remote folder.
    let home = sftp::home(&conn).await.unwrap();
    assert_eq!(Some(home.as_str()), std::env::var("HOME").ok().as_deref());
    let remote = format!("/tmp/santerm-e2e-{}", uuid::Uuid::new_v4());
    sftp::mkdir(&conn, &remote).await.unwrap();

    // Local fixtures: a small file, a 5 MiB file, and a folder tree that
    // contains a symlink back to itself (must not loop).
    let local = scratch("santerm-e2e-local");
    std::fs::write(local.join("small.txt"), "hello santerm").unwrap();
    let big = noise(5 * 1024 * 1024);
    std::fs::write(local.join("big.bin"), &big).unwrap();
    let tree = local.join("tree");
    std::fs::create_dir_all(tree.join("sub")).unwrap();
    std::fs::write(tree.join("a.txt"), "a").unwrap();
    std::fs::write(tree.join("sub/b.txt"), "b").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&tree, tree.join("loop")).unwrap();

    // Upload
    transfer::upload_to(
        events.clone(),
        state.clone(),
        "f".into(),
        remote.clone(),
        vec![local.join("small.txt"), local.join("big.bin"), tree.clone()],
    )
    .await
    .unwrap();
    let done = finished_transfers(&events, 3).await;
    assert!(done.iter().all(|t| t.state == TransferState::Done), "{done:?}");
    let big_event = done.iter().find(|t| t.name == "big.bin").unwrap();
    assert_eq!(big_event.bytes, big.len() as u64);
    assert_eq!(big_event.total, big.len() as u64);

    assert_eq!(std::fs::read(format!("{remote}/big.bin")).unwrap(), big, "uploaded bytes must match");
    assert_eq!(std::fs::read_to_string(format!("{remote}/small.txt")).unwrap(), "hello santerm");
    assert_eq!(std::fs::read_to_string(format!("{remote}/tree/sub/b.txt")).unwrap(), "b");
    assert!(!Path::new(&format!("{remote}/tree/loop")).exists(), "symlinked folders are skipped, not followed");

    // Browsing
    let listing = sftp::list(&conn, &remote).await.unwrap();
    assert_eq!(listing.path, remote);
    let names: Vec<_> = listing.entries.iter().map(|e| e.name.as_str()).collect();
    assert!(names.contains(&"small.txt") && names.contains(&"big.bin") && names.contains(&"tree"));
    assert!(!names.contains(&".") && !names.contains(&".."));
    let tree_entry = listing.entries.iter().find(|e| e.name == "tree").unwrap();
    assert!(tree_entry.is_dir && tree_entry.kind == EntryKind::Dir);
    let big_entry = listing.entries.iter().find(|e| e.name == "big.bin").unwrap();
    assert_eq!(big_entry.size, big.len() as u64);
    assert!(big_entry.modified.is_some() && big_entry.mode.is_some());

    // Download (and never overwrite local files)
    let dest = scratch("santerm-e2e-dest");
    let remote_paths = vec![format!("{remote}/small.txt"), format!("{remote}/big.bin"), format!("{remote}/tree")];
    events.transfers.lock().unwrap().clear();
    transfer::download_to(events.clone(), state.clone(), "f".into(), remote_paths.clone(), dest.clone())
        .await
        .unwrap();
    let done = finished_transfers(&events, 3).await;
    assert!(done.iter().all(|t| t.state == TransferState::Done), "{done:?}");
    assert_eq!(std::fs::read(dest.join("big.bin")).unwrap(), big, "downloaded bytes must match");
    assert_eq!(std::fs::read_to_string(dest.join("tree/sub/b.txt")).unwrap(), "b");

    events.transfers.lock().unwrap().clear();
    transfer::download_to(events.clone(), state.clone(), "f".into(), remote_paths, dest.clone())
        .await
        .unwrap();
    finished_transfers(&events, 3).await;
    assert_eq!(std::fs::read_to_string(dest.join("small.txt")).unwrap(), "hello santerm", "original kept");
    assert_eq!(std::fs::read_to_string(dest.join("small (1).txt")).unwrap(), "hello santerm");
    assert!(dest.join("tree (1)").is_dir());

    // Rename
    sftp::rename(&conn, &format!("{remote}/small.txt"), &format!("{remote}/renamed.txt")).await.unwrap();
    assert!(Path::new(&format!("{remote}/renamed.txt")).exists());
    assert!(!Path::new(&format!("{remote}/small.txt")).exists());

    // Symlinks look like what they point at, and deleting one is safe
    #[cfg(unix)]
    {
        let victim = scratch("santerm-e2e-victim");
        std::fs::write(victim.join("keep.txt"), "must survive").unwrap();
        std::os::unix::fs::symlink(&victim, format!("{remote}/link-to-victim")).unwrap();

        let listing = sftp::list(&conn, &remote).await.unwrap();
        let link = listing.entries.iter().find(|e| e.name == "link-to-victim").unwrap();
        assert_eq!(link.kind, EntryKind::Link);
        assert!(link.is_dir, "a link to a folder should open like a folder");

        // Deleting the whole tree removes the link, not what it points to.
        sftp::remove(&conn, &remote).await.unwrap();
        assert!(!Path::new(&remote).exists(), "tree should be gone");
        assert_eq!(
            std::fs::read_to_string(victim.join("keep.txt")).unwrap(),
            "must survive",
            "deleting a symlink must never delete its target"
        );
        std::fs::remove_dir_all(&victim).ok();
    }

    // Errors are readable
    let err = sftp::list(&conn, "/definitely/not/here").await.unwrap_err().to_string();
    assert!(!err.is_empty());
    eprintln!("missing-folder error shown to users: {err}");

    conn.send(ShellCmd::Close);
    std::fs::remove_dir_all(&local).ok();
    std::fs::remove_dir_all(&dest).ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancelled_upload_leaves_no_partial_file() {
    let cfg = require_server!();
    let (state, events) = setup(true);
    events.cancel_transfers_on_start.store(true, Ordering::SeqCst);
    let live = connect(&events, &state, request(&cfg, "k", &cfg.key, None)).await;
    assert!(live.result.ok);
    let conn = state.conn("k").unwrap();

    let remote = format!("/tmp/santerm-e2e-{}", uuid::Uuid::new_v4());
    sftp::mkdir(&conn, &remote).await.unwrap();
    let local = scratch("santerm-e2e-cancel");
    std::fs::write(local.join("big.bin"), noise(8 * 1024 * 1024)).unwrap();

    transfer::upload_to(events.clone(), state.clone(), "k".into(), remote.clone(), vec![local.join("big.bin")])
        .await
        .unwrap();
    let done = finished_transfers(&events, 1).await;
    assert_eq!(done[0].state, TransferState::Cancelled, "{:?}", done[0]);
    assert!(!Path::new(&format!("{remote}/big.bin")).exists(), "partial upload must be removed");

    sftp::remove(&conn, &remote).await.unwrap();
    conn.send(ShellCmd::Close);
    std::fs::remove_dir_all(&local).ok();
}
