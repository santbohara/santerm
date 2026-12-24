# Security

SanTerm stores the keys to your servers, so it is built to keep them safe. No
program can honestly promise to be "impossible to hack", so this page says what
is protected, how, and what is not.

## What is encrypted

Everything SanTerm remembers lives in a single file, `vault.json`, in its data
folder. It holds your saved sessions, saved passwords and key passphrases, recent
connections, trusted server keys, command snippets and, if you turn that on, the
tabs to reopen. Nothing about your servers is written
anywhere else, and the file reveals neither the host names nor how many sessions
there are (it is padded to 4 KiB blocks).

| Data | Stored | Protected by |
| --- | --- | --- |
| Sessions, recents, trusted host keys, snippets, tabs to reopen | `vault.json` | the vault key |
| Saved passwords and key passphrases | `vault.json` | the vault key |
| The vault key | OS keychain, **or** wrapped by your master password | the keychain, **or** the password |
| Private key files (`~/.ssh/...`) | untouched, never copied | their own passphrase |
| Window size, theme, settings | the browser store | not secret |

## How

* **Cipher:** XChaCha20-Poly1305 with a random 256-bit key and a fresh random
  192-bit nonce on every write. Any change to the file, the header or the
  padding makes decryption fail instead of loading altered data.
* **Header is authenticated.** The format version, mode and password-hashing
  settings are bound into every seal, so editing them to weaken the file breaks
  it rather than downgrading it. Settings read from a file are bounded, so a
  tampered file can't make SanTerm allocate gigabytes.
* **Keychain mode (default).** The vault key is held by Keychain (macOS),
  Credential Manager (Windows) or Secret Service (Linux). The vault opens
  automatically for your signed-in account.
* **Master password (optional, recommended on shared or high-risk machines).**
  The vault key is wrapped with a key derived from your password by
  **Argon2id** (64 MiB, 3 passes, random 16-byte salt). Nothing on the computer
  can open the vault without it. Passwords must be at least 10 characters.
  Changing the password also replaces the vault key.
* **Without a keychain** (a Linux machine with no secret service, for example),
  SanTerm asks you to choose a master password on first run, or to continue
  without saving anything.
* **Locking.** With a master password the app can be locked (the lock in the left bar, or
  automatically after 5 to 60 idle minutes). Locking discards the vault key and
  every decrypted session, password and host key from the backend, and removes
  them from the UI. Open terminals keep running underneath.
* **Wrong passwords** are slowed down after three failures. This only limits
  guessing through the app; against someone holding a copy of the file the
  protection is Argon2id and the strength of your password.
* **Files** are created readable by you alone (folder `0700`, file `0600` on
  Linux and macOS), and written atomically and flushed to disk, so a crash
  leaves either the old file or the new one. A failed save changes nothing in
  memory either.
* **Upgrading from older versions.** Previous versions kept `sessions.json`,
  `recents.json` and `known_hosts.json` in plain text and each saved password as
  a separate keychain item. On first start these are imported into the vault,
  and only after the vault has been written, read back and verified are the old files
  overwritten with zeros and deleted and the old keychain items removed.
  Unreadable old files are never deleted.
* **Memory (best effort).** The vault key, master password, decrypted contents
  and saved secrets are overwritten when no longer needed, and secrets never
  appear in debug output (SanTerm writes no logs). Copies made by the system's
  message passing and the web view can't be wiped.

## What it does not protect against

* **Malware or another person using your unlocked session.** Anything running as
  you can read process memory, record keystrokes or drive the app. In keychain
  mode, anyone signed in to your account can open the vault; a master password
  removes that. Lock the app when you step away.
* **A weak master password** guessed offline from a copy of the file. Use a long
  passphrase.
* **Rollback.** Someone who can replace files could put back an older copy of
  the vault (for example, one without a host key you added later). Tampering is
  detected; replacement by an older valid copy is not.
* **Leftovers outside SanTerm's control.** Copies of the old plaintext files in
  backups, snapshots or on SSDs and journaling file systems (overwriting can't
  be guaranteed to reach old blocks), the swap file or hibernation image, and
  strings held by the web view's JavaScript engine. Use full-disk encryption.
* **What you see in a terminal** (scrollback is held in memory and only saved
  when you choose **Save output**, as a plain text file where you pick), and anything on the servers themselves.
* **Forgotten master passwords.** There is no recovery. That is the point.

## Connections

* **Host keys** are checked on every connection. The first sight of a server asks
  you to trust its fingerprint; a changed key is shown as a warning and
  defaults to cancelling. SanTerm refuses to connect while its saved data is
  locked rather than trust a host blindly.
* **Algorithms.** Hybrid post-quantum and curve25519 key exchange, ChaCha20 and
  AES ciphers with SHA-2 MACs, strict key exchange (Terrapin protection). The
  legacy SHA-1 `ssh-rsa` host-key signature is turned off, as in current OpenSSH.
* **Downloads treat the server as untrusted.** File names from a server are
  checked: `..`, path separators, Windows drive letters and reserved device
  names are refused and stop the download. Downloads never overwrite or follow a
  link to an existing file, and folder trees deeper than 128 levels are refused.
* **Pasting.** Escape and other control characters are stripped from pasted text,
  and a multi-line paste into a plain prompt asks for confirmation (shells that
  use bracketed paste are not interrupted).
* **"Open terminal here"** and start folders refuse paths containing control
  characters, which a hostile folder name could use to run commands.
* **Duplicate** on a tab may run one fixed, read-only command on the server, on
  a channel of its own, to read from `/proc` which folder your shell is in.
  Nothing from the server or the app is put into that command.
* **Reconnecting** after a dropped connection checks the host key as always, uses
  only saved passwords, keys or the agent, and never while the saved data is
  locked. If a password is needed it stops and waits for you.
* **Snippets** go through the same checks as pasted text.
* **Split view** opens its shells over the one signed-in connection. If the
  server allows no more, SanTerm signs in again for the rest, reusing a password
  you typed only while that split is opening.
* **Type in all panes** is off until you turn it on, marks every pane while it is
  on, and turns off when you leave the tab, enlarge a pane or lock the app. A
  terminal's automatic replies to a program are never copied to other panes.

## The app itself

* The window loads only bundled files, under a strict content security policy
  (no remote scripts, frames, forms or plugins). Developer tools are not
  included in release builds.
* The window may only use the few system features it needs: dragging and
  minimising the window, the clipboard, a file picker, and opening
  `http(s)` links.
* **Local terminals** start only shells SanTerm finds on your computer: your
  login shell and those in `/etc/shells`, or PowerShell, Command Prompt, Git
  Bash and WSL on Windows. The interface chooses one of these and can't supply a
  program or arguments of its own. It can type into a running shell, as you do,
  so a flaw that let hostile content run script inside the window would reach
  your computer. The content security policy above is what guards against that.
* **Files outside the vault.** Importing reads `~/.ssh/config` and the files it
  includes, and never changes them. Saving output always goes through the
  system's save dialog; the interface can't choose the path.
* Dependencies are scanned for known vulnerabilities in CI on every push and
  weekly (`cargo audit`, `npm audit`), GitHub Actions are pinned to commit
  hashes, and Dependabot keeps both current.

### Known limitations

* A handful of transitive Rust dependencies (`zbus`/`zvariant` on Linux via the
  keychain library, `chrono`) are flagged **unmaintained**, not vulnerable.
  Nothing can be upgraded to fix that yet.
* Tauri's `freezePrototype` option is not enabled: xterm.js's WebGL renderer
  assigns to inherited properties and the app doesn't start when it is on.
* Release builds are not code-signed unless you provide signing secrets
  (see the release workflow), so verify what you download.

## Reporting a problem

Please report vulnerabilities privately, using the repository's **Security →
Report a vulnerability** form, rather than in a public issue.
