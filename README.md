<p align="center"><img src="branding/logo.svg" alt="SanTerm logo" width="96" height="96"></p>

# SanTerm

An SSH terminal with a built-in file explorer. Open a server, run commands and move files in one window, on Windows, macOS and Linux.

![SanTerm with the file explorer beside a tab split into two terminals, the left half of the window in dark mode and the right half in light mode](docs/screenshot.png)

<sub>One window, half in dark and half in light mode. Shown with demo data.</sub>

## Features

- **Tabs.** One tab per connection. Sign in with a password, a private key (with passphrase) or your SSH agent.
- **Split view.** Right-click a session or tab and split it into 2, 4, 6 or 8 panes. Every pane opens in the session's start folder over a single sign-in, and **Type in all panes** sends what you type to each of them. A session can remember its layout.
- **Local terminals.** Open a shell on your own computer in a tab: bash, zsh or fish on Linux and macOS; PowerShell, Command Prompt, Git Bash and your WSL distributions on Windows. Save one as a session with its own start folder. The file explorer shows this computer's files beside them (a WSL tab shows the Linux files).
- **File explorer.** Browse the server beside the terminal. Upload, download, rename, delete and create folders. Drag files onto the window to upload. Folders transfer with progress and can be cancelled.
- **Saved sessions.** Keep your servers in named groups with colors, or type `user@host:port` to connect right away. A session can have its own terminal colors, such as red for production.
- **Import from SSH config.** Copy the servers in `~/.ssh/config` into your saved sessions. Servers that need a jump host can't be imported.
- **Snippets.** Keep commands you use often and send them to the terminal with one click. Each one can run right away or wait for you to press Enter.
- **Reconnects by itself.** When a connection drops, SanTerm keeps trying to get it back. You can try right away, stop it, or turn this off in Settings. The shell on the server starts anew, so use tmux or screen for work that must survive.
- **Tabs that keep up.** Drag tabs to reorder them and double-click one to rename it. Tabs in the background show when they have new output or ring the bell. SanTerm asks before closing one that is in use, can reopen closed tabs, and can open your last tabs, or a session you choose, at startup.
- **Recent connections.** Servers you connect to without saving are remembered, so you can reconnect with a double-click. SanTerm stores only the address and sign-in method for these, never a password.
- **Safe by default.** The first connection to a server asks you to confirm its fingerprint, and a changed fingerprint shows a clear warning.
- **Encrypted storage.** Everything SanTerm saves is encrypted. You can also add a master password and an automatic lock. See [Your data](#your-data).
- **Terminal comforts.** Search, copy and paste, saving the output to a file, and text zoom.
- **Light and dark.** SanTerm follows your system, or you can switch with the sun or moon button in the left bar.
- **Colors.** Eleven palettes, each in light and dark. The whole window takes the colors of the one you choose, not just the terminal. A session with its own colors keeps them in its tab and terminal.
- **Settings.** Colors, font, line spacing and cursor; how the mouse, scrolling, tabs and reconnecting behave; and how your data is protected. Open them with the gear in the left bar.
- **Open tabs list.** The arrow at the top right lists every open tab, with a search box, and the ones you closed last.

## Install

Download the installer for your system from the [latest release](https://github.com/santbohara/santerm/releases/latest). For any other system, [build it from source](#build-from-source).

| System | File name ends in |
| --- | --- |
| Windows (64-bit) | `x64-setup.exe` or `x64_en-US.msi` |
| macOS, Apple Silicon (M1 and later) | `aarch64.dmg` |
| macOS, Intel | `x64.dmg` |
| Debian, Ubuntu (64-bit) | `amd64.deb` |
| Fedora, openSUSE (64-bit) | `x86_64.rpm` |
| Other Linux (64-bit) | `amd64.AppImage` |

- **macOS:** builds are not signed yet, so macOS warns the first time you open the app. You can allow it in System Settings under Privacy & Security.
- **Linux:** needs WebKitGTK 4.1, which most current distributions include.

## Getting started

1. Type `user@host` (or `user@host:port`) on the start screen and press Enter, or choose **+** to create a saved session.
2. Confirm the server's fingerprint the first time, then enter your password or choose a key.
3. Open the folder icon in the left bar to browse files on the server.

To work on your own computer instead, pick a shell under **This computer** on the start screen or in the Sessions panel.

To skip the start screen, choose a saved session or a shell on this computer for **Open at startup**, under Behavior in Settings.

Select text with the mouse to copy it, and right-click to paste. Shift+right-click opens the menu with Find, Clear and the rest. Both can be changed under Behavior in Settings. A program that uses the mouse itself, such as tmux with mouse mode on, gets your right-click instead.

**Duplicate** in a tab's right-click menu opens another session in the folder the first one is in. SanTerm can tell that folder on Linux servers and in local shells on Linux and macOS, or from any shell that reports it (which **Follow terminal folder** sets up). Otherwise the copy starts in the session's usual folder.

When a session ends or fails to connect, press **R** to reconnect or **Enter** to close its tab or pane. While SanTerm is reconnecting by itself, Enter does nothing, so a key meant for the shell can't close the tab.

In a split tab, click a pane to work in it; the file explorer follows. Double-click a pane's title bar to enlarge it. Servers limit how many shells one connection may have (OpenSSH allows 10 by default); past that limit SanTerm signs in again for the extra panes.

### Keyboard shortcuts

The keyboard button in the left bar also lists them in the app.

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| New tab | Ctrl+Shift+T | ⌘T |
| Close tab (or pane) | Ctrl+Shift+W | ⌘W |
| Reopen closed tab | Ctrl+Shift+Z | ⌘⇧T |
| Find in terminal | Ctrl+Shift+F | ⌘F |
| Show or hide Sessions | Ctrl+S | ⌘S |
| Show or hide Files | Ctrl+B | ⌘B |
| Search sessions | Ctrl+Shift+S | ⌘⇧S |
| Show or hide the sidebar | Ctrl+Shift+B | ⌘⇧B |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab | same |
| Go to a tab by number | | ⌘1 to ⌘9 |
| Move tab left / right | Ctrl+Shift+← / Ctrl+Shift+→ | ⌘⇧← / ⌘⇧→ |
| List open tabs | Ctrl+Shift+A | ⌘⇧A |
| Show or hide Settings | Ctrl+, | ⌘, |
| Delete a word | Ctrl+Backspace | ⌥⌫ |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V | ⌘C / ⌘V |
| Text size | Ctrl+= / Ctrl+- / Ctrl+0 | ⌘= / ⌘- / ⌘0 |

On Windows and Linux the shortcuts use Ctrl+Shift so they don't clash with shell keys such as Ctrl+W. Ctrl+B, Ctrl+S, Ctrl+, and Ctrl+Backspace are the exceptions: while a full-screen program such as tmux, vim or nano is running, those keys go to it.

## Your data

- Sessions, saved passwords, recent connections, trusted servers, snippets and the tabs to reopen are kept in one encrypted file on your computer.
- By default the key is held by your operating system's keychain. You can add a master password instead, under Security in Settings, which also lets SanTerm lock itself after a time you choose.
- If your system has no keychain, SanTerm asks you to choose a master password, or lets you continue without saving anything.
- SanTerm has no analytics and no update checks. It only connects to the servers you tell it to.
- Pasted text has hidden control characters removed. A multi-line paste asks for confirmation unless the program in the terminal handles pastes safely.

[SECURITY.md](SECURITY.md) explains what this protects against and what it doesn't, and how to report a problem.

## Not supported yet

Jump hosts and port forwarding, X11 forwarding, two-step sign-in prompts, and resuming interrupted transfers. Uploads replace a file with the same name on the server without asking.

## Build from source

You need [Node.js](https://nodejs.org) 20 or newer and [Rust](https://rustup.rs), plus:

- **Linux:** `sudo apt install build-essential libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev`
- **macOS:** Xcode command line tools (`xcode-select --install`), macOS 12 or newer.
- **Windows:** Visual Studio Build Tools with the C++ workload. WebView2 comes with Windows 10 and 11.

```bash
npm install
npm run tauri build
```

The installer is written to `src-tauri/target/release/bundle/`.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers running the app, the project layout and the tests.

## License

[MIT](LICENSE)
