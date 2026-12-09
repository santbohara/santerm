<p align="center"><img src="branding/logo.svg" alt="SanTerm logo" width="96" height="96"></p>

# SanTerm

A fast, modern SSH terminal with a built-in SFTP file explorer. Think MobaXterm's layout (saved sessions on the left, tabs on top, a file browser beside the terminal) without the dated look.

Built with **Tauri 2**: a Rust backend ([russh](https://github.com/Eugeny/russh) for SSH and SFTP) and a React + [xterm.js](https://xtermjs.org) interface in the system webview. No bundled Chromium and no Node at runtime, so installers are a few MB.

Runs on Windows, macOS and Linux.

## What it does

- **SSH sessions in tabs.** Password, private key (with passphrase) or SSH agent sign-in. Keyboard-interactive password prompts work too.
- **File explorer per session.** Browse, upload, download, rename, delete and create folders over SFTP. Drag files onto the window to upload. Folders transfer recursively with progress and cancel.
- **Saved sessions** with groups, colours and a quick-connect prompt (`user@host:port`).
- **Recent connections.** Every server you connect to without saving it is remembered (newest first, last 50), so it survives closing the tab and restarting the app. Reconnect with a double-click, or use the save icon to keep it. Only the address and sign-in method are stored, never a password; save the session if you want SanTerm to remember one.
- **Host-key verification.** The first connection to a server asks you to trust its fingerprint. A changed key shows a clear warning and defaults to cancelling.
- **Everything SanTerm saves is encrypted** (sessions, passwords, recent connections, trusted hosts) in one vault file, with XChaCha20-Poly1305. The key sits in your OS keychain, or behind an optional **master password** (Argon2id) that locks the app, also after a set idle time. See [SECURITY.md](SECURITY.md) for exactly what that does and doesn't protect against.
- Terminal search, copy/paste, text zoom, light and dark themes.
- A compact one-row header: tabs double as the title bar. Windows and Linux use a frameless window with built-in minimise/maximise/close buttons; macOS keeps its native traffic lights (see `src-tauri/tauri.macos.conf.json`).

### Shortcuts

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| New session | Ctrl+Shift+T | ⌘T |
| Close tab | Ctrl+Shift+W | ⌘W |
| Find in terminal | Ctrl+Shift+F | ⌘F |
| Toggle sidebar | Ctrl+Shift+B | ⌘B |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab | same |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V | ⌘C / ⌘V |
| Text size | Ctrl+= / Ctrl+- / Ctrl+0 | ⌘= / ⌘- / ⌘0 |

When a session has ended or failed to connect, press **R** to reconnect or **Enter** to close its tab.

On Windows and Linux the app shortcuts use Ctrl+Shift so they never collide with shell keys such as Ctrl+W or Ctrl+B.

## Develop

Prerequisites: [Node 20+](https://nodejs.org), [Rust](https://rustup.rs), plus per OS:

- **Linux:** `sudo apt install build-essential libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev`
- **macOS:** Xcode command line tools (`xcode-select --install`). macOS 12 or newer.
- **Windows:** Visual Studio Build Tools with the C++ workload. WebView2 ships with Windows 10/11.

```bash
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # produce an installer for this OS
```

Tauri can't cross-compile between operating systems. [`.github/workflows/release.yml`](.github/workflows/release.yml) builds Windows, Linux and macOS (Apple Silicon and Intel) installers on GitHub runners; run it from the Actions tab or push a `v*` tag. macOS builds are unsigned unless you add the Apple secrets listed in the workflow, so Gatekeeper will warn on first launch.

## Layout

```
src/                 React UI
  lib/api.ts         typed wrappers over the Rust commands
  lib/types.ts       the UI <-> Rust contract (mirrors src-tauri/src/model.rs)
  lib/terminals.ts   xterm.js instances (outside React, so background tabs keep scrollback)
  components/        tabs, sidebar panels, terminal, file explorer, dialogs
src-tauri/src/
  ssh.rs             connect, host keys, auth, shell pump
  sftp.rs            listing, rename, mkdir, safe recursive delete
  transfer.rs        uploads and downloads with progress and cancel
  vault.rs           the encrypted file format (XChaCha20-Poly1305, Argon2id)
  store.rs           saved data on top of the vault: lock/unlock, migration, secrets
  keystore.rs        where the vault key lives (OS keychain)
  commands.rs        the #[tauri::command] surface
  e2e_tests.rs       end-to-end tests against a real sshd
```

## Tests

```bash
npm run typecheck
cd src-tauri && cargo test
```

The crypto, storage and download-safety tests need nothing else. The end-to-end tests drive the real SSH and SFTP code against a real OpenSSH server and are skipped unless these variables are set (see the header of [`src-tauri/src/e2e_tests.rs`](src-tauri/src/e2e_tests.rs)): `SANTERM_E2E_PORT`, `SANTERM_E2E_KEY`, `SANTERM_E2E_ENC_KEY`, `SANTERM_E2E_BAD_KEY`, `SANTERM_E2E_HOST_FP`. The server must run as the same user as the tests.

## Security

`cargo audit` and `npm audit` run in CI on every push and weekly ([`audit.yml`](.github/workflows/audit.yml)); to run them yourself:

```bash
npm audit
cargo install cargo-audit --locked && (cd src-tauri && cargo audit)
```

## Not yet supported

Jump hosts and port forwarding, X11 forwarding, `~/.ssh/config` import, multi-factor (non-password) keyboard-interactive prompts, and resuming interrupted transfers. Uploads overwrite an existing remote file of the same name without asking.
