//! Shells on this computer, each running in a pseudo-terminal.
//!
//! Only shells found by [`detect`] can be started. The UI picks one by id and
//! can't supply a program or arguments of its own.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self as std_mpsc, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use tokio::sync::mpsc;

use crate::error::{AppError, Result};
use crate::localfs::Disk;
use crate::ssh::check_start_dir;
use crate::state::Shared;
use crate::terminal::{self, Conn, OnClosed, Output, ShellCmd, FLUSH_BYTES, FLUSH_INTERVAL};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalShell {
    pub id: String,
    pub name: String,
    /// A Linux distribution under Windows Subsystem for Linux.
    pub wsl: bool,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalShells {
    pub shells: Vec<LocalShell>,
    /// Set on Windows. The terminal needs it to wrap ConPTY's lines correctly.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_build: Option<u32>,
}

#[derive(Clone)]
struct Found {
    shell: LocalShell,
    program: PathBuf,
    args: Vec<String>,
}

pub struct LocalRequest {
    pub conn_id: String,
    pub shell: String,
    pub cols: u32,
    pub rows: u32,
    pub start_dir: Option<String>,
}

/// The shells that can be opened, best default first.
pub fn list() -> LocalShells {
    LocalShells {
        shells: detect().into_iter().map(|f| f.shell).collect(),
        windows_build: windows_build(),
    }
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .ok()?;
    let build: String = key.get_value("CurrentBuildNumber").ok()?;
    build.parse().ok()
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

#[cfg(unix)]
fn detect() -> Vec<Found> {
    let login = std::env::var("SHELL").ok();
    let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    unix_shells(login.as_deref(), &listed, |p| p.is_file())
}

/// The user's own shell first, then the others in `/etc/shells`, one per name.
#[cfg(unix)]
fn unix_shells(login: Option<&str>, listed: &str, exists: impl Fn(&Path) -> bool) -> Vec<Found> {
    // /etc/shells also lists things like tmux and rbash, which aren't offered.
    const KNOWN: [&str; 8] = ["bash", "zsh", "fish", "ksh", "tcsh", "csh", "nu", "pwsh"];

    let own = login.map(|p| (p, true));
    let others = listed.lines().map(str::trim).filter(|l| l.starts_with('/')).map(|p| (p, false));
    let mut found: Vec<Found> = Vec::new();
    for (path, is_own) in own.into_iter().chain(others) {
        let path = Path::new(path);
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let wanted = is_own && !matches!(name, "nologin" | "false") || KNOWN.contains(&name);
        if !wanted || !exists(path) || found.iter().any(|f| f.shell.name == name) {
            continue;
        }
        found.push(unix_found(path, name));
    }
    if found.is_empty() {
        found.push(unix_found(Path::new("/bin/sh"), "sh"));
    }
    found
}

#[cfg(unix)]
fn unix_found(path: &Path, name: &str) -> Found {
    // macOS terminals start login shells, which is where PATH is usually set up.
    let args = if cfg!(target_os = "macos") { vec!["-l".to_string()] } else { Vec::new() };
    Found {
        shell: LocalShell { id: format!("shell:{}", path.display()), name: name.to_string(), wsl: false },
        program: path.to_path_buf(),
        args,
    }
}

#[cfg(windows)]
fn detect() -> Vec<Found> {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let system = system32();
    let programs = var("ProgramFiles");

    let mut found = Vec::new();
    let mut add = |id: String, name: String, wsl: bool, program: Option<PathBuf>, args: Vec<String>| {
        if let Some(program) = program.filter(|p| p.is_file()) {
            found.push(Found { shell: LocalShell { id, name, wsl }, program, args });
        }
    };
    let words = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    let pwsh = programs
        .as_ref()
        .map(|p| p.join(r"PowerShell\7\pwsh.exe"))
        .filter(|p| p.is_file())
        .or_else(|| {
            let path = std::env::var_os("PATH")?;
            let found = std::env::split_paths(&path).map(|d| d.join("pwsh.exe")).find(|p| p.is_file());
            found
        });
    add("pwsh".into(), "PowerShell".into(), false, pwsh, words(&["-NoLogo"]));
    add(
        "powershell".into(),
        "Windows PowerShell".into(),
        false,
        Some(system.join(r"WindowsPowerShell\v1.0\powershell.exe")),
        words(&["-NoLogo"]),
    );
    add("cmd".into(), "Command Prompt".into(), false, Some(system.join("cmd.exe")), Vec::new());
    add(
        "git-bash".into(),
        "Git Bash".into(),
        false,
        programs.map(|p| p.join(r"Git\bin\bash.exe")),
        words(&["--login", "-i"]),
    );

    let wsl = system.join("wsl.exe");
    for distro in wsl_distros(&wsl) {
        add(format!("wsl:{distro}"), distro.clone(), true, Some(wsl.clone()), vec!["-d".into(), distro]);
    }
    found
}

#[cfg(windows)]
fn system32() -> PathBuf {
    let root = std::env::var_os("SystemRoot").map(PathBuf::from);
    root.unwrap_or_else(|| r"C:\Windows".into()).join("System32")
}

#[cfg(windows)]
fn wsl_distros(wsl: &Path) -> Vec<String> {
    let output = run_wsl(wsl, &["-l", "-q"], Duration::from_secs(5));
    output.map(|bytes| parse_distros(&bytes)).unwrap_or_default()
}

/// The user's home folder inside a distribution, for the Files panel.
#[cfg(windows)]
pub fn wsl_home(distro: &str) -> Option<String> {
    let args = ["-d", distro, "-e", "printenv", "HOME"];
    let output = run_wsl(&system32().join("wsl.exe"), &args, Duration::from_secs(15))?;
    Some(String::from_utf8_lossy(&output).trim().to_string())
}

#[cfg(not(windows))]
pub fn wsl_home(_distro: &str) -> Option<String> {
    None
}

/// Runs `wsl.exe` without a console window and returns what it printed.
#[cfg(windows)]
fn run_wsl(wsl: &Path, args: &[&str], patience: Duration) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // wsl.exe can stall while its service starts, so don't wait for ever.
    let (tx, rx) = std_mpsc::channel();
    let mut command = std::process::Command::new(wsl);
    command.args(args).creation_flags(CREATE_NO_WINDOW);
    std::thread::spawn(move || {
        let _ = tx.send(command.output());
    });
    match rx.recv_timeout(patience) {
        Ok(Ok(out)) if out.status.success() => Some(out.stdout),
        _ => None,
    }
}

/// `wsl.exe -l -q` prints one distribution per line, in UTF-16 unless told otherwise.
#[cfg(any(windows, test))]
fn parse_distros(bytes: &[u8]) -> Vec<String> {
    let text = if bytes.contains(&0) {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.lines()
        .map(|line| line.trim_matches(['\u{feff}', '\0', ' ', '\r', '\t']))
        // Docker's internal distributions aren't meant to be opened.
        .filter(|line| !line.is_empty() && !line.starts_with("docker-desktop"))
        .map(String::from)
        .collect()
}

/// The folder a running process is in.
#[cfg(target_os = "linux")]
pub fn folder_of(pid: u32) -> Option<String> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?.into_os_string().into_string().ok()
}

#[cfg(target_os = "macos")]
pub fn folder_of(pid: u32) -> Option<String> {
    let pid = pid.to_string();
    let found = std::process::Command::new("/usr/sbin/lsof").args(["-a", "-p", &pid, "-d", "cwd", "-Fn"]).output().ok()?;
    let text = String::from_utf8(found.stdout).ok()?;
    text.lines().find_map(|line| line.strip_prefix('n')).map(String::from)
}

/// Windows has no simple way to ask. Git Bash reports its folder itself.
#[cfg(windows)]
pub fn folder_of(_pid: u32) -> Option<String> {
    None
}

/// Whether the shell `pid` has a program running in front of it. A shell waiting
/// at its prompt is itself the terminal's foreground process group.
#[cfg(target_os = "linux")]
pub fn is_busy(pid: u32) -> Option<bool> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name comes first, in brackets, and can itself hold spaces and brackets.
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    let group = fields.nth(2)?;
    let foreground = fields.nth(2)?;
    Some(group != foreground)
}

#[cfg(target_os = "macos")]
pub fn is_busy(pid: u32) -> Option<bool> {
    let out = std::process::Command::new("/bin/ps").args(["-o", "pgid=,tpgid=", "-p", &pid.to_string()]).output().ok()?;
    let text = String::from_utf8(out.stdout).ok()?;
    let mut fields = text.split_whitespace();
    Some(fields.next()? != fields.next()?)
}

#[cfg(windows)]
pub fn is_busy(_pid: u32) -> Option<bool> {
    None
}

/// Starts a shell and wires it up as the terminal `req.conn_id`.
pub fn open(state: &Shared, home: Option<PathBuf>, req: LocalRequest, output: Output, closed: OnClosed) -> Result<()> {
    state.store.ensure_usable()?;
    let found = detect()
        .into_iter()
        .find(|f| f.shell.id == req.shell)
        .ok_or_else(|| AppError::msg("That shell isn't installed on this computer."))?;
    let start_dir = req.start_dir.as_deref().map(str::trim).filter(|d| !d.is_empty());
    if let Some(dir) = start_dir {
        check_start_dir(dir)?;
    }

    let failed = |e: &dyn std::fmt::Display| AppError::msg(format!("Couldn't start {}: {e}", found.shell.name));
    let pair = native_pty_system()
        .openpty(size(req.cols, req.rows))
        .map_err(|e| failed(&e))?;

    let mut command = CommandBuilder::new(&found.program);
    command.args(&found.args);
    if found.shell.wsl {
        // The folder is a Linux path inside the distribution.
        command.arg("--cd");
        command.arg(start_dir.unwrap_or("~"));
    } else {
        let dir = start_dir
            .map(|d| expand_home(d, home.as_deref()))
            .filter(|d| d.is_dir())
            .or_else(|| home.clone());
        if let Some(dir) = dir {
            command.cwd(dir);
        }
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    remove_bundle_env(&mut command);

    let mut child = pair.slave.spawn_command(command).map_err(|e| failed(&e))?;
    drop(pair.slave);
    let master = pair.master;
    let mut reader = master.try_clone_reader().map_err(|e| failed(&e))?;
    let mut writer = master.take_writer().map_err(|e| failed(&e))?;

    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
    let disk = if found.shell.wsl { Disk::Wsl(found.shell.name.clone()) } else { Disk::Host };
    let conn = Arc::new(Conn::local(cmd_tx.clone(), child.clone_killer(), disk, child.process_id()));
    terminal::register(state, &req.conn_id, conn.clone());

    // Input and resizing. Dropping the terminal at the end also ends the reader.
    std::thread::spawn(move || {
        while let Some(cmd) = cmd_rx.blocking_recv() {
            match cmd {
                ShellCmd::Write(bytes) => {
                    if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                        break;
                    }
                }
                ShellCmd::Resize(cols, rows) => {
                    let _ = master.resize(size(cols, rows));
                }
                ShellCmd::Close => break,
            }
        }
    });

    let (data_tx, data_rx) = std_mpsc::sync_channel::<Vec<u8>>(32);
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if data_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let (exit_tx, exit_rx) = std_mpsc::channel();
    std::thread::spawn(move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        let _ = exit_tx.send(code);
        let _ = cmd_tx.send(ShellCmd::Close);
    });

    let state = state.clone();
    let conn_id = req.conn_id;
    std::thread::spawn(move || {
        let code = pump(data_rx, exit_rx, &output);
        terminal::unregister(&state, &conn_id, &conn);
        closed(code);
    });
    Ok(())
}

/// Forwards output until the shell is gone, then says why it ended.
fn pump(
    data: std_mpsc::Receiver<Vec<u8>>,
    exit: std_mpsc::Receiver<Option<u32>>,
    output: &Output,
) -> Option<String> {
    let started = Instant::now();
    let mut ended: Option<(Option<u32>, Instant)> = None;
    loop {
        match data.recv_timeout(Duration::from_millis(100)) {
            Ok(mut batch) => {
                let deadline = Instant::now() + FLUSH_INTERVAL;
                while batch.len() < FLUSH_BYTES {
                    match data.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                        Ok(more) => batch.extend(more),
                        Err(_) => break,
                    }
                }
                output(batch);
                // A background program can keep writing after the shell has exited.
                if ended.is_some_and(|(_, at)| at.elapsed() > Duration::from_secs(1)) {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                if ended.is_some() {
                    break;
                }
            }
        }
        if ended.is_none() {
            ended = exit.try_recv().ok().map(|code| (code, Instant::now()));
        }
    }

    let code = ended
        .map(|(code, _)| code)
        .or_else(|| exit.recv_timeout(Duration::from_secs(2)).ok())
        .flatten();
    match code {
        // An immediate failure is worth explaining; a later `exit 1` is not.
        Some(code) if code != 0 && started.elapsed() < Duration::from_secs(2) => {
            Some(format!("The shell closed straight away (exit code {code})."))
        }
        _ => None,
    }
}

fn size(cols: u32, rows: u32) -> PtySize {
    let clamp = |n: u32| n.clamp(1, 1000) as u16;
    PtySize { rows: clamp(rows), cols: clamp(cols), pixel_width: 0, pixel_height: 0 }
}

fn expand_home(path: &str, home: Option<&Path>) -> PathBuf {
    match home {
        Some(home) if path == "~" => home.to_path_buf(),
        Some(home) => match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
            Some(rest) => home.join(rest),
            None => PathBuf::from(path),
        },
        None => PathBuf::from(path),
    }
}

/// An AppImage points library paths at its own contents. The user's shell
/// mustn't inherit them.
fn remove_bundle_env(command: &mut CommandBuilder) {
    if std::env::var_os("APPDIR").is_none() {
        return;
    }
    for name in [
        "APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "GTK_PATH", "GTK_DATA_PREFIX",
        "GTK_EXE_PREFIX", "GTK_IM_MODULE_FILE", "GDK_PIXBUF_MODULE_FILE", "GSETTINGS_SCHEMA_DIR",
        "GIO_MODULE_DIR", "PYTHONHOME", "PYTHONPATH", "PERLLIB", "QT_PLUGIN_PATH",
    ] {
        command.env_remove(name);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn finds_the_folder_a_process_is_in() {
        let here = std::env::current_dir().unwrap().canonicalize().unwrap();
        assert_eq!(folder_of(std::process::id()).as_deref(), here.to_str());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn tells_a_waiting_shell_from_a_busy_one() {
        let pair = native_pty_system().openpty(size(80, 24)).unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg("-i");
        let mut child = pair.slave.spawn_command(command).unwrap();
        let pid = child.process_id().unwrap();
        let mut input = pair.master.take_writer().unwrap();
        let becomes = |busy: bool| {
            (0..100).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(50));
                is_busy(pid) == Some(busy)
            })
        };
        assert!(becomes(false));
        input.write_all(b"sleep 60\n").unwrap();
        assert!(becomes(true));
        input.write_all(b"\x03").unwrap();
        assert!(becomes(false));
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn reads_the_wsl_list_in_either_encoding() {
        let utf16: Vec<u8> = "\u{feff}Ubuntu-24.04\r\ndocker-desktop\r\nDebian\r\n\r\n"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(parse_distros(&utf16), ["Ubuntu-24.04", "Debian"]);
        assert_eq!(parse_distros(b"Ubuntu\nArch Linux\n"), ["Ubuntu", "Arch Linux"]);
        assert!(parse_distros(b"").is_empty());
    }

    #[test]
    fn home_is_expanded() {
        let home = Path::new("/home/me");
        assert_eq!(expand_home("~", Some(home)), home);
        assert_eq!(expand_home("~/work", Some(home)), home.join("work"));
        assert_eq!(expand_home("/tmp", Some(home)), Path::new("/tmp"));
        assert_eq!(expand_home("~other", Some(home)), Path::new("~other"));
    }
}

#[cfg(all(test, unix))]
mod unix_tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::state::AppState;
    use crate::store::Store;

    #[test]
    fn offers_the_users_shell_first_and_each_shell_once() {
        let listed = "# comment\n/bin/sh\n/bin/bash\n/usr/bin/bash\n/usr/bin/zsh\n/usr/bin/tmux\n/bin/rbash\n/gone/fish\n";
        let found = unix_shells(Some("/usr/bin/zsh"), listed, |p| !p.starts_with("/gone"));
        let ids: Vec<&str> = found.iter().map(|f| f.shell.id.as_str()).collect();
        assert_eq!(ids, ["shell:/usr/bin/zsh", "shell:/bin/bash"]);
    }

    #[test]
    fn always_offers_something() {
        let found = unix_shells(Some("/usr/sbin/nologin"), "", |_| true);
        assert_eq!(found[0].shell.id, "shell:/bin/sh");
    }

    struct Running {
        state: Shared,
        seen: Arc<Mutex<Vec<u8>>>,
        ended: std_mpsc::Receiver<Option<String>>,
    }

    impl Running {
        fn start(start_dir: Option<&str>) -> Self {
            let state: Shared = Arc::new(AppState::new(Store::memory()));
            let shell = list().shells.first().expect("a shell").id.clone();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let (ended_tx, ended) = std_mpsc::channel();
            let sink = seen.clone();
            open(
                &state,
                std::env::var_os("HOME").map(PathBuf::from),
                LocalRequest {
                    conn_id: "t".into(),
                    shell,
                    cols: 80,
                    rows: 24,
                    start_dir: start_dir.map(String::from),
                },
                Arc::new(move |bytes: Vec<u8>| sink.lock().unwrap().extend(bytes)),
                Box::new(move |reason| {
                    let _ = ended_tx.send(reason);
                }),
            )
            .unwrap();
            Self { state, seen, ended }
        }

        fn type_text(&self, text: &str) {
            self.state.conn("t").unwrap().send(ShellCmd::Write(text.as_bytes().to_vec()));
        }

        fn wait_for(&self, needle: &str) {
            let until = Instant::now() + Duration::from_secs(10);
            while !String::from_utf8_lossy(&self.seen.lock().unwrap()).contains(needle) {
                assert!(Instant::now() < until, "never saw {needle:?}");
                std::thread::sleep(Duration::from_millis(20));
            }
        }

        fn wait_end(&self) -> Option<String> {
            self.ended.recv_timeout(Duration::from_secs(10)).expect("the shell ends")
        }
    }

    #[test]
    fn runs_commands_in_the_start_folder_and_ends_on_exit() {
        let dir = std::env::temp_dir().join(format!("santerm-local-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = Running::start(dir.to_str());
        run.type_text("echo sum-$((40+2)); pwd; echo $TERM\n");
        run.wait_for("sum-42");
        run.wait_for(dir.file_name().unwrap().to_str().unwrap());
        run.wait_for("xterm-256color");
        run.state.conn("t").unwrap().send(ShellCmd::Resize(100, 30));
        run.type_text("stty size\n");
        run.wait_for("30 100");
        run.type_text("exit\n");
        assert_eq!(run.wait_end(), None);
        assert!(run.state.conn("t").is_err(), "forgotten once it ends");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn closing_the_tab_ends_the_shell() {
        let run = Running::start(None);
        run.type_text("echo ready-$((1+1))\n");
        run.wait_for("ready-2");
        run.type_text("sleep 60\n");
        std::thread::sleep(Duration::from_millis(200));
        run.state.conn("t").unwrap().send(ShellCmd::Close);
        run.wait_end();
    }

    #[test]
    fn only_detected_shells_and_clean_folders_are_accepted() {
        let state: Shared = Arc::new(AppState::new(Store::memory()));
        let attempt = |shell: &str, start_dir: Option<&str>| {
            let request = LocalRequest {
                conn_id: "t".into(),
                shell: shell.into(),
                cols: 80,
                rows: 24,
                start_dir: start_dir.map(String::from),
            };
            open(&state, None, request, Arc::new(|_| {}), Box::new(|_| {}))
        };
        assert!(attempt("shell:/usr/bin/env", None).is_err());
        assert!(attempt("/bin/sh", None).is_err());
        let first = list().shells.first().unwrap().id.clone();
        assert!(attempt(&first, Some("a\nb")).is_err());
    }
}
