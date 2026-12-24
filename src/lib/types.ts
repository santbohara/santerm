// The contract between the UI and the Rust backend (src-tauri).
// Every type here must stay in sync with the serde structs in Rust.
// Rust side uses `#[serde(rename_all = "camelCase")]`.

export type AuthMethod = "password" | "key" | "agent";

/** A saved session as the UI sees it. Secrets never leave the backend. */
export interface SessionView {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
  privateKeyPath?: string;
  startDir?: string;
  folder?: string;
  color?: string;
  /** Set for a terminal on this computer: the shell to start. It has no server. */
  shell?: string;
  /** Panes the session opens in (2, 4, 6 or 8); unset means one. */
  split?: number;
  /** Terminal colours for this session (a palette id); unset uses the ones in Settings. */
  palette?: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
}

/** Secrets: `undefined` keeps the stored value, `""` clears it. */
export interface SessionSecrets {
  password?: string;
  passphrase?: string;
}

export type SessionInput = Omit<SessionView, "id" | "hasPassword" | "hasPassphrase"> & {
  id?: string;
  secrets?: SessionSecrets;
};

/** What the UI needs to open a connection (saved or quick-connect). */
export interface ConnectTarget {
  profileId?: string;
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
  privateKeyPath?: string;
  startDir?: string;
  /** A terminal on this computer instead of a server. */
  shell?: string;
}

/** A shell installed on this computer. */
export interface LocalShell {
  id: string;
  name: string;
  /** A Linux distribution under Windows Subsystem for Linux. */
  wsl: boolean;
}

export interface LocalShells {
  shells: LocalShell[];
  /** Only on Windows. */
  windowsBuild?: number;
}

export interface ShellRequest {
  /** An open terminal whose connection the new one shares. */
  sourceId: string;
  connId: string;
  startDir?: string;
  cols: number;
  rows: number;
}

export interface LocalOpenRequest {
  connId: string;
  shell: string;
  startDir?: string;
  cols: number;
  rows: number;
}

export interface ConnectRequest {
  connId: string;
  target: ConnectTarget;
  secrets?: SessionSecrets;
  /** Offer to store the secrets for `target.profileId`. */
  remember?: boolean;
  cols: number;
  rows: number;
}

export type ConnectResult =
  | { ok: true; banner?: string }
  | {
      ok: false;
      /** `secret-required` means: prompt for a password/passphrase and retry. */
      code: "secret-required" | "host-key-rejected" | "auth-failed" | "failed";
      secret?: "password" | "passphrase";
      message: string;
    };

export interface HostKeyPrompt {
  requestId: string;
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  /** Set when a different key was previously trusted for this host. */
  changedFrom?: string;
}

export type EntryKind = "dir" | "file" | "link" | "other";

export interface FileEntry {
  name: string;
  path: string;
  kind: EntryKind;
  /** True for dirs and for symlinks that point to dirs. */
  isDir: boolean;
  /** Marked hidden by Windows (dot files are hidden by their name). */
  hidden?: boolean;
  size: number;
  /** Unix seconds. */
  modified?: number;
  /** Octal permission bits, e.g. 0o755 → 493. */
  mode?: number;
  owner?: number;
  group?: number;
}

export interface DirListing {
  path: string;
  entries: FileEntry[];
}

export type TransferDirection = "upload" | "download";
export type TransferState = "running" | "done" | "error" | "cancelled";

export interface TransferEvent {
  id: string;
  connId: string;
  direction: TransferDirection;
  name: string;
  bytes: number;
  total: number;
  state: TransferState;
  error?: string;
}

/** A server connected to before without being saved. Never holds a secret. */
export interface Recent {
  /** `user@host:port`, host lower-cased. */
  id: string;
  host: string;
  port: number;
  username: string;
  auth: AuthMethod;
  privateKeyPath?: string | null;
  startDir?: string | null;
  /** Unix seconds of the last successful connection. */
  lastUsed: number;
  uses: number;
}

/** A server found in `~/.ssh/config`. */
export interface ConfigHost {
  name: string;
  host: string;
  port: number;
  username: string;
  privateKeyPath?: string;
  /** Reached through a jump host or proxy command, which SanTerm can't use. */
  needsProxy: boolean;
}

/** A command kept to send to a terminal with one click. */
export interface Snippet {
  id: string;
  name: string;
  command: string;
  /** Press Enter after it. */
  run: boolean;
}

/** A tab to open again at the next start. */
export interface SavedTab {
  title: string;
  target: ConnectTarget;
  color?: string;
  palette?: string;
  panes: number;
  /** The tab that was on screen. */
  active: boolean;
}

// Encrypted vault

/**
 * opening still looking for the key (the system keychain can be slow to answer)
 * ready   open: sessions and passwords are available
 * locked  protected by a master password that hasn't been entered
 * setup   first run without a usable keychain: choose a master password (or skip)
 * memory  the user chose not to save anything this run
 * broken  a vault exists but can't be opened
 */
export type VaultState = "opening" | "ready" | "locked" | "setup" | "memory" | "broken";

export interface VaultInfo {
  state: VaultState;
  /** How the data key is protected, once a vault exists. */
  mode?: "keychain" | "password";
  /** Whether the system keychain can be used to protect the key. */
  keychainAvailable: boolean;
  message?: string;
}
