import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ConfigHost,
  ConnectRequest,
  ConnectResult,
  ConnectTarget,
  DirListing,
  HostKeyPrompt,
  LocalOpenRequest,
  LocalShells,
  Recent,
  SavedTab,
  SessionInput,
  SessionView,
  ShellRequest,
  Snippet,
  TransferEvent,
  VaultInfo,
} from "./types";

/** The two streams a terminal sends back: its output, and one note when it ends. */
function channels(onData: (bytes: Uint8Array) => void, onClose: (reason?: string) => void) {
  const output = new Channel<ArrayBuffer | number[]>();
  output.onmessage = (m) => onData(new Uint8Array(m));
  const closed = new Channel<string | null>();
  closed.onmessage = (reason) => onClose(reason ?? undefined);
  return { output, closed };
}

/**
 * Typed wrappers over the Rust commands in src-tauri. Command names are the
 * snake_case names of the `#[tauri::command]` functions.
 */
export const api = {
  vault: {
    status: () => invoke<VaultInfo>("vault_status"),
    unlock: (password: string) => invoke<VaultInfo>("vault_unlock", { password }),
    /** Forgets everything decrypted. Only with a master password. */
    lock: () => invoke<VaultInfo>("vault_lock"),
    /** Sets the master password, or changes it (then `current` is required). */
    setPassword: (password: string, current?: string) =>
      invoke<VaultInfo>("vault_set_password", { password, current }),
    /** Goes back to protecting the key with the system keychain. */
    removePassword: (current: string) => invoke<VaultInfo>("vault_remove_password", { current }),
    /** Continue without saving anything to disk. */
    skip: () => invoke<VaultInfo>("vault_skip"),
    retry: () => invoke<VaultInfo>("vault_retry"),
    /** Starts over after an unreadable vault; the old file is kept beside the new one. */
    reset: () => invoke<VaultInfo>("vault_reset"),
  },
  recents: {
    list: () => invoke<Recent[]>("recents_list"),
    /** Records a successful connection; resolves to the updated list, newest first. */
    add: (target: ConnectTarget) => invoke<Recent[]>("recent_add", { target }),
    remove: (id: string) => invoke<Recent[]>("recent_remove", { id }),
    clear: () => invoke<void>("recents_clear"),
  },
  sessions: {
    list: () => invoke<SessionView[]>("sessions_list"),
    save: (input: SessionInput) => invoke<SessionView>("session_save", { input }),
    remove: (id: string) => invoke<void>("session_delete", { id }),
    /** The servers in `~/.ssh/config`. Nothing is saved yet. */
    fromSshConfig: () => invoke<ConfigHost[]>("ssh_config_hosts"),
  },
  snippets: {
    list: () => invoke<Snippet[]>("snippets_list"),
    /** Adds it, or replaces the one with its id; resolves to the updated list. */
    save: (snippet: Snippet) => invoke<Snippet[]>("snippet_save", { snippet }),
    remove: (id: string) => invoke<Snippet[]>("snippet_delete", { id }),
  },
  /** The tabs to open again at the next start. */
  tabs: {
    list: () => invoke<SavedTab[]>("tabs_list"),
    save: (tabs: SavedTab[]) => invoke<void>("tabs_save", { tabs }),
  },

  ssh: {
    /**
     * Opens the connection and shell. Terminal output streams into `onData`
     * as raw bytes (UTF-8 may be split across chunks, so feed xterm bytes).
     */
    connect: (
      req: ConnectRequest,
      onData: (bytes: Uint8Array) => void,
      onClose: (reason?: string) => void,
    ) => invoke<ConnectResult>("ssh_connect", { req, ...channels(onData, onClose) }),
    /** Another shell on an existing connection, without signing in again. */
    openShell: (req: ShellRequest, onData: (bytes: Uint8Array) => void, onClose: (reason?: string) => void) =>
      invoke<void>("ssh_open_shell", { ...req, ...channels(onData, onClose) }),
    respondHostKey: (requestId: string, accept: boolean) =>
      invoke<void>("hostkey_respond", { requestId, accept }),
    onHostKeyPrompt: (cb: (p: HostKeyPrompt) => void): Promise<UnlistenFn> =>
      listen<HostKeyPrompt>("hostkey://prompt", (e) => cb(e.payload)),
  },

  local: {
    shells: () => invoke<LocalShells>("local_shells"),
    /** Starts a shell on this computer; its output streams like an SSH session's. */
    open: (req: LocalOpenRequest, onData: (bytes: Uint8Array) => void, onClose: (reason?: string) => void) =>
      invoke<void>("local_open", { ...req, ...channels(onData, onClose) }),
  },

  /** Input, size and closing work the same for SSH and local terminals. */
  terminal: {
    write: (connId: string, data: string) => invoke<void>("terminal_write", { connId, data }),
    resize: (connId: string, cols: number, rows: number) =>
      invoke<void>("terminal_resize", { connId, cols, rows }),
    close: (connId: string) => invoke<void>("terminal_close", { connId }),
    folder: (connId: string) => invoke<string | null>("terminal_folder", { connId }),
    /** Whether a program is running in it. `null` if that can't be told. */
    busy: (connId: string) => invoke<boolean | null>("terminal_busy", { connId }),
    /** Asks where to save `text`. False if the user cancelled. */
    saveText: (name: string, text: string) => invoke<boolean>("text_save", { name, text }),
  },

  links: {
    /** Opens a web address in the browser. Anything else is refused. */
    open: (url: string) => invoke<void>("link_open", { url }),
  },

  sftp: {
    home: (connId: string) => invoke<string>("sftp_home", { connId }),
    list: (connId: string, path: string) => invoke<DirListing>("sftp_list", { connId, path }),
    mkdir: (connId: string, path: string) => invoke<void>("sftp_mkdir", { connId, path }),
    rename: (connId: string, from: string, to: string) =>
      invoke<void>("sftp_rename", { connId, from, to }),
    /** Deletes a file or a whole folder. Symlinks are removed, never followed. */
    remove: (connId: string, path: string) => invoke<void>("sftp_remove", { connId, path }),
    /** Asks for a destination via the native dialog, then streams the transfer. */
    download: (connId: string, paths: string[]) => invoke<void>("sftp_download", { connId, paths }),
    /** `localPaths` omitted → native picker (files, or a folder with `pickFolder`). */
    upload: (connId: string, remoteDir: string, localPaths?: string[], pickFolder = false) =>
      invoke<void>("sftp_upload", { connId, remoteDir, localPaths, pickFolder }),
    cancel: (transferId: string) => invoke<void>("transfer_cancel", { transferId }),
    onTransfer: (cb: (t: TransferEvent) => void): Promise<UnlistenFn> =>
      listen<TransferEvent>("transfer://progress", (e) => cb(e.payload)),
  },
};
