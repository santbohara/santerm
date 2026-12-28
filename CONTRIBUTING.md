# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

Please report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Run the app

Install the prerequisites listed in the [README](README.md#build-from-source), then:

```bash
npm install
npm run tauri dev
```

To work on the interface alone, run `npm run dev` and open `http://localhost:1420/?mock`. This uses a fake backend with demo data (`src/dev/mock.ts`), so no Rust or SSH server is needed. Add `&vault=locked` (or `setup`, `broken`, `memory`, `opening`) to see the lock screen states. In the `locked` state the master password is `correct horse battery`.

## Project layout

```
src/                 React interface
  lib/api.ts         typed wrappers over the Rust commands
  lib/types.ts       types shared with Rust (mirrors src-tauri/src/model.rs)
  lib/terminals.ts   xterm.js instances, kept outside React so background tabs keep their scrollback
  lib/connections.ts opening, splitting, reconnecting and closing tabs
  lib/split.ts       split tabs: layout, zoom and typing in all panes
  lib/settings.ts    what the Settings panel can change, with defaults (palettes are in lib/theme.ts)
  lib/colors.ts      works out the window's colors from a palette, and keeps text readable on them
  lib/closing.ts     asking before a tab closes, and reopening closed ones
  lib/restore.ts     opening the last tabs, or the default session, at startup
  lib/activity.ts    marks on background tabs
  lib/snippets.ts    saved commands
  lib/focus.ts       gives the keyboard back to the terminal after clicks elsewhere
  components/        tabs, sidebar panels, terminal, file explorer, dialogs
src-tauri/src/
  terminal.rs        a running terminal, over SSH or on this computer
  ssh.rs             connecting, host keys, sign-in, the shell
  local.rs           finding and running the shells on this computer
  sshconfig.rs       reading ~/.ssh/config for import
  sftp.rs            listing, rename, new folder, delete
  transfer.rs        uploads and downloads with progress and cancel
  vault.rs           the encrypted file format
  store.rs           saved data on top of the vault: lock, unlock, import of older files
  keystore.rs        where the vault key lives (the OS keychain)
  keychain.rs        reading and writing the keychain on each system
  commands.rs        the commands the interface calls
  e2e_tests.rs       end-to-end tests against a real SSH server
```

## Tests

```bash
npm run typecheck
cd src-tauri && cargo test
```

The encryption, storage and download tests need nothing else. The end-to-end tests run the SSH and SFTP code against a real OpenSSH server and are skipped unless these variables are set (see the top of [`src-tauri/src/e2e_tests.rs`](src-tauri/src/e2e_tests.rs)): `SANTERM_E2E_PORT`, `SANTERM_E2E_KEY`, `SANTERM_E2E_ENC_KEY`, `SANTERM_E2E_BAD_KEY` and `SANTERM_E2E_HOST_FP`. The server must run as the same user as the tests.

## Dependency checks

CI runs `npm audit` and `cargo audit` on every push and once a week. To run them yourself:

```bash
npm audit
cargo install cargo-audit --locked && (cd src-tauri && cargo audit)
```

## Releases

Tauri can't cross-compile, so the [release workflow](.github/workflows/release.yml) builds each operating system on its own runner. Run it from the Actions tab or push a tag that starts with `v`. It creates a draft release for you to review.
