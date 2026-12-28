// Development-only fake backend. Open http://localhost:1420/?mock in any browser
// to work on the UI without the Rust side. Never included in production builds
// (see the `import.meta.env.DEV` guard in main.tsx).

import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { FileEntry, LocalShells, Recent, SavedTab, SessionView, Snippet, TransferEvent, VaultInfo } from "../lib/types";

const sessions: SessionView[] = [
  { id: "1", name: "prod-api", host: "10.20.0.14", port: 22, username: "deploy", auth: "key", hasPassword: false, hasPassphrase: true, folder: "Production", color: "#ef6a6a" },
  { id: "2", name: "prod-db", host: "10.20.0.31", port: 22, username: "postgres", auth: "key", hasPassword: false, hasPassphrase: false, folder: "Production", color: "#ef6a6a" },
  { id: "3", name: "staging", host: "staging.example.com", port: 22, username: "ubuntu", auth: "key", hasPassword: false, hasPassphrase: false, folder: "Staging", color: "#e5c07b" },
  { id: "4", name: "home-nas", host: "192.168.1.20", port: 2222, username: "admin", auth: "password", hasPassword: true, hasPassphrase: false, color: "#5fcf8b" },
  { id: "5", name: "raspberrypi", host: "pi.local", port: 22, username: "pi", auth: "agent", hasPassword: false, hasPassphrase: false },
];

const day = 86400;
const now = Math.floor(Date.now() / 1000);
const dir = (parent: string, name: string, ageDays: number): FileEntry => ({
  name, path: `${parent}/${name}`, kind: "dir", isDir: true, size: 4096, modified: now - ageDays * day, mode: 0o755, owner: 1000, group: 1000,
});
const file = (parent: string, name: string, size: number, ageDays: number, mode = 0o644): FileEntry => ({
  name, path: `${parent}/${name}`, kind: "file", isDir: false, size, modified: now - ageDays * day, mode, owner: 1000, group: 1000,
});
const link = (parent: string, name: string, toDir: boolean): FileEntry => ({
  name, path: `${parent}/${name}`, kind: "link", isDir: toDir, size: 11, modified: now - 40 * day, mode: 0o777, owner: 1000, group: 1000,
});

const HOME = "/home/deploy";
const tree: Record<string, FileEntry[]> = {
  [HOME]: [
    dir(HOME, "projects", 2), dir(HOME, "logs", 0), dir(HOME, ".config", 30), dir(HOME, ".ssh", 90),
    link(HOME, "current", true), link(HOME, "shared-config", false),
    file(HOME, "backup-2026-12.tar.gz", 184_320_000, 1), file(HOME, "deploy.sh", 2_314, 6, 0o755),
    file(HOME, "notes.md", 1_208, 12), file(HOME, "docker-compose.yml", 3_410, 3), file(HOME, "screenshot.png", 482_913, 20),
    file(HOME, "app.log", 25_411_002, 0), file(HOME, ".bashrc", 3_771, 200), file(HOME, "README", 912, 400),
  ],
  [`${HOME}/projects`]: [dir(`${HOME}/projects`, "api", 1), dir(`${HOME}/projects`, "web", 3), file(`${HOME}/projects`, "Makefile", 640, 9)],
};

let snippets: Snippet[] = [
  { id: "s1", name: "Uptime", command: "uptime", run: true },
  { id: "s2", name: "Follow the web log", command: "tail -f /var/log/nginx/access.log", run: false },
];
const TABS_KEY = "santerm.mock.tabs";

// Recent connections persist across reloads, like the real recents.json does
// across app restarts.
const RECENTS_KEY = "santerm.mock.recents";
const loadRecents = (): Recent[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const storeRecents = (list: Recent[]) => {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  return list;
};

/** `?mock&os=windows` offers the shells a Windows computer would have. */
const localShells = (os: string | null): LocalShells =>
  os === "windows"
    ? {
        windowsBuild: 26100,
        shells: [
          { id: "pwsh", name: "PowerShell", wsl: false },
          { id: "powershell", name: "Windows PowerShell", wsl: false },
          { id: "cmd", name: "Command Prompt", wsl: false },
          { id: "git-bash", name: "Git Bash", wsl: false },
          { id: "wsl:Ubuntu", name: "Ubuntu", wsl: true },
        ],
      }
    : {
        shells: [
          { id: "shell:/bin/bash", name: "bash", wsl: false },
          { id: "shell:/usr/bin/zsh", name: "zsh", wsl: false },
        ],
      };
const LOCAL_PROMPT = "me@laptop:~$ ";
const localConns = new Set<string>();
/** Which connection each extra shell is on. */
const shared = new Map<string, string>();

const PROMPT = "\x1b[1;32mdeploy@prod-api\x1b[0m:\x1b[1;34m~\x1b[0m$ ";
const enc = new TextEncoder();
const outputs = new Map<string, (b: Uint8Array) => void>();
const closers = new Map<string, (reason: string | null) => void>();
const lines = new Map<string, string>();
let hostKeyAnswer: ((accept: boolean) => void) | null = null;

function send(connId: string, text: string) {
  outputs.get(connId)?.(enc.encode(text));
}

/** Where each terminal last `cd`d to, for Duplicate. */
const folders = new Map<string, string>();

function runCommand(connId: string, cmd: string) {
  if (cmd.startsWith("cd ")) {
    folders.set(connId, cmd.slice(3));
  } else if (cmd === "ls") {
    send(connId, "\x1b[1;34mlogs\x1b[0m  \x1b[1;34mprojects\x1b[0m  \x1b[1;36mcurrent\x1b[0m  \x1b[1;32mdeploy.sh\x1b[0m  notes.md  docker-compose.yml  backup-2026-12.tar.gz\r\n");
  } else if (cmd === "uptime") {
    send(connId, " 14:02:11 up 41 days,  3:17,  2 users,  load average: 0.12, 0.09, 0.08\r\n");
  } else if (cmd === "exit") {
    send(connId, "logout\r\n");
    setTimeout(() => closers.get(connId)?.(null), 120);
  } else if (cmd.startsWith("echo ")) {
    send(connId, `${cmd.slice(5)}\r\n`);
  } else if (cmd) {
    send(connId, `bash: ${cmd.split(" ")[0]}: command not found\r\n`);
  }
}

function fakeTransfer(connId: string, direction: TransferEvent["direction"], name: string, total: number) {
  const id = Math.random().toString(36).slice(2);
  let bytes = 0;
  const tick = () => {
    bytes = Math.min(total, bytes + total / 24);
    const state = bytes >= total ? "done" : "running";
    void emit("transfer://progress", { id, connId, direction, name, bytes, total, state } satisfies TransferEvent);
    if (state === "running") setTimeout(tick, 350);
  };
  tick();
}

/**
 * A stand-in for the encrypted vault. `?mock&vault=opening|locked|setup|broken|memory`
 * picks the starting state; the master password in `locked` is "correct horse battery".
 */
function fakeVault(start: string | null) {
  const PASSWORD = "correct horse battery";
  let password: string | null = null;
  let info: VaultInfo = { state: "ready", mode: "keychain", keychainAvailable: true };
  if (start === "locked") {
    password = PASSWORD;
    info = { state: "locked", mode: "password", keychainAvailable: true };
  } else if (start === "setup") info = { state: "setup", keychainAvailable: false };
  else if (start === "memory") info = { state: "memory", keychainAvailable: false };
  else if (start === "broken")
    info = { state: "broken", keychainAvailable: false, message: "The encryption key is no longer in your system keychain, so the saved data can't be opened." };

  const open = () => info.state === "ready" || info.state === "memory";
  const check = (next: string) => {
    if (Array.from(next).length < 10) throw "Use at least 10 characters.";
    if (next.trim() === "") throw "A password can't be only spaces.";
  };
  let failures = 0;
  let polls = 0;
  if (start === "opening") info = { state: "opening", keychainAvailable: false };

  return {
    open,
    run(cmd: string, a: Record<string, any>): VaultInfo {
      switch (cmd) {
        case "vault_status":
          // `?vault=opening` takes a moment, like a slow keychain, then opens.
          if (info.state === "opening" && ++polls >= 4) info = { state: "ready", mode: "keychain", keychainAvailable: true };
          return info;
        case "vault_retry":
          return info;
        case "vault_unlock":
          if (info.state !== "locked") return info;
          if (a.password !== password) {
            failures += 1;
            throw failures >= 3 ? "Too many wrong passwords. Try again in 2 seconds." : "Wrong password.";
          }
          failures = 0;
          return (info = { state: "ready", mode: "password", keychainAvailable: true });
        case "vault_lock":
          if (info.mode !== "password") throw "There's no master password to lock with. Set one in Security first.";
          return (info = { state: "locked", mode: "password", keychainAvailable: true });
        case "vault_set_password":
          check(a.password);
          if (info.mode === "password" && a.current !== password) throw "The current password is wrong.";
          password = a.password;
          return (info = { state: "ready", mode: "password", keychainAvailable: info.keychainAvailable });
        case "vault_remove_password":
          if (a.current !== password) throw "The current password is wrong.";
          password = null;
          return (info = { state: "ready", mode: "keychain", keychainAvailable: true });
        case "vault_skip":
          return (info = { state: "memory", keychainAvailable: false });
        case "vault_reset":
          return (info = { state: "ready", mode: "keychain", keychainAvailable: true });
      }
      throw `unknown vault command ${cmd}`;
    },
  };
}

export function installMock() {
  const params = new URLSearchParams(location.search);
  const vault = fakeVault(params.get("vault"));

  mockIPC(
    async (cmd, args) => {
      const a = (args ?? {}) as Record<string, any>;
      if (cmd.startsWith("vault_")) return vault.run(cmd, a);
      switch (cmd) {
        case "sessions_list":
          return vault.open() ? [...sessions] : [];
        case "session_save": {
          const input = a.input;
          const saved: SessionView = { ...input, id: input.id ?? crypto.randomUUID(), hasPassword: Boolean(input.secrets?.password), hasPassphrase: Boolean(input.secrets?.passphrase) };
          delete (saved as any).secrets;
          const i = sessions.findIndex((s) => s.id === saved.id);
          if (i >= 0) sessions[i] = saved;
          else sessions.push(saved);
          return saved;
        }
        case "session_delete":
          sessions.splice(sessions.findIndex((s) => s.id === a.id), 1);
          return null;

        case "ssh_config_hosts":
          return [
            { name: "web-1", host: "web1.example.com", port: 22, username: "deploy", privateKeyPath: "/home/me/.ssh/web", needsProxy: false },
            { name: "nas", host: "192.168.1.20", port: 2222, username: "admin", needsProxy: false },
            { name: "inner", host: "10.0.0.5", port: 22, username: "me", needsProxy: true },
          ];
        case "snippets_list":
          return snippets;
        case "snippet_save":
          return (snippets = [...snippets.filter((s) => s.id !== a.snippet.id), a.snippet]);
        case "snippet_delete":
          return (snippets = snippets.filter((s) => s.id !== a.id));
        case "tabs_list":
          return JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as SavedTab[];
        case "tabs_save":
          localStorage.setItem(TABS_KEY, JSON.stringify(a.tabs));
          return null;
        case "text_save":
          (window as any).__saved = { name: a.name, text: a.text };
          return true;

        case "recents_list":
          return vault.open() ? loadRecents() : [];
        case "recent_add": {
          const t = a.target;
          const id = `${t.username}@${String(t.host).toLowerCase()}:${t.port}`;
          const list = loadRecents();
          const prev = list.find((r) => r.id === id);
          const entry: Recent = {
            id, host: t.host, port: t.port, username: t.username, auth: t.auth,
            privateKeyPath: t.privateKeyPath ?? null, startDir: t.startDir ?? null,
            lastUsed: Math.floor(Date.now() / 1000), uses: (prev?.uses ?? 0) + 1,
          };
          return storeRecents([entry, ...list.filter((r) => r.id !== id)].slice(0, 50));
        }
        case "recent_remove":
          return storeRecents(loadRecents().filter((r) => r.id !== a.id));
        case "recents_clear":
          storeRecents([]);
          return null;

        case "local_shells":
          return localShells(params.get("os"));
        case "local_open": {
          const { connId, shell, startDir, output, closed } = a;
          if (params.has("fail")) throw `Couldn't start ${shell}: no such file.`;
          localConns.add(connId);
          outputs.set(connId, (b) => output.onmessage?.(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
          closers.set(connId, (reason) => closed.onmessage?.(reason));
          ((window as any).__localOpens ??= []).push({ shell, startDir });
          setTimeout(() => send(connId, LOCAL_PROMPT), 60);
          return null;
        }
        case "ssh_open_shell": {
          const { sourceId, connId, output, closed } = a;
          // `?maxshells=N` stands in for a server's limit on shells per connection.
          const root = shared.get(sourceId) ?? sourceId;
          const used = 1 + [...shared.values()].filter((r) => r === root).length;
          if (!outputs.has(sourceId) || used >= Number(params.get("maxshells") ?? 9)) throw "The server refused another shell.";
          shared.set(connId, root);
          outputs.set(connId, (b) => output.onmessage?.(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
          closers.set(connId, (reason) => closed.onmessage?.(reason));
          ((window as any).__shared ??= []).push({ connId, startDir: a.startDir });
          setTimeout(() => send(connId, PROMPT), 60);
          return null;
        }
        case "terminal_folder":
          return folders.get(a.connId) ?? null;
        case "plugin:clipboard-manager|write_text":
          (window as any).__clipboard = a.text;
          return null;
        case "plugin:clipboard-manager|read_text":
          return (window as any).__clipboard ?? "";
        case "link_open":
          ((window as any).__links ??= []).push(a.url);
          return null;
        case "terminal_close":
          shared.delete(a.connId);
          return null;
        case "ssh_connect": {
          const { req, output, closed } = a;
          ((window as any).__connects ??= []).push(req.connId);
          ((window as any).__startDirs ??= []).push(req.target.startDir ?? null);
          shared.delete(req.connId);
          if (params.has("hostkey")) {
            const accepted = new Promise<boolean>((resolve) => (hostKeyAnswer = resolve));
            void emit("hostkey://prompt", { requestId: "demo", host: req.target.host, port: req.target.port, algorithm: "ssh-ed25519", fingerprint: "SHA256:rJ7vjdihWIfBLFL+5HfhcyH75AwmPPbdx0D1Mmem8wA", ...(params.get("hostkey") === "changed" ? { changedFrom: "SHA256:Qm3xk0P0aqzWn4v8cR2eYhT1oLd5uJbNfG7sXyZ9AaE" } : {}) });
            if (!(await accepted)) return { ok: false, code: "host-key-rejected", message: "The server's host key wasn't trusted, so the connection was cancelled." };
          } else {
            await new Promise((r) => setTimeout(r, params.has("slow") ? 60_000 : 500));
          }
          // `?secret` asks for a password, like a session that hasn't one saved.
          if (params.has("secret") && !req.secrets?.password) return { ok: false, code: "secret-required", secret: "password", message: `Enter the password for ${req.target.username}@${req.target.host}.` };
          if (params.has("fail")) return { ok: false, code: "failed", message: `${req.target.host}:${req.target.port} refused the connection. Is an SSH server running on that port?` };
          outputs.set(req.connId, (b) => output.onmessage?.(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
          closers.set(req.connId, (reason) => closed.onmessage?.(reason));
          setTimeout(() => send(req.connId, `Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-45-generic x86_64)\r\n\r\n  System load:  0.12               Processes:             142\r\n  Memory usage: 38%                Users logged in:       2\r\n\r\nLast login: Tue Dec  8 09:41:22 2026 from 10.20.0.2\r\n${PROMPT}`), 80);
          return { ok: true };
        }
        case "terminal_write": {
          // Everything the UI typed or pasted, so browser tests can assert on it.
          ((window as any).__sshWrites ??= []).push(a.data);
          ((window as any).__writesTo ??= []).push([a.connId, a.data]);
          let line = lines.get(a.connId) ?? "";
          for (const ch of a.data as string) {
            if (ch === "\r") {
              send(a.connId, "\r\n");
              runCommand(a.connId, line.trim());
              send(a.connId, localConns.has(a.connId) ? LOCAL_PROMPT : PROMPT);
              line = "";
            } else if (ch === "\x7f") {
              if (line) { line = line.slice(0, -1); send(a.connId, "\b \b"); }
            } else if (ch >= " ") {
              line += ch;
              send(a.connId, ch);
            }
          }
          lines.set(a.connId, line);
          return null;
        }
        case "hostkey_respond":
          hostKeyAnswer?.(a.accept);
          return null;

        case "sftp_home":
          return HOME;
        case "sftp_list":
          return { path: a.path, entries: tree[a.path] ?? [] };
        case "sftp_download":
          for (const p of a.paths as string[]) fakeTransfer(a.connId, "download", p.split("/").pop()!, p.endsWith(".gz") ? 184_320_000 : 2_314);
          return null;
        case "sftp_upload":
          fakeTransfer(a.connId, "upload", "release-v1.4.0.zip", 52_428_800);
          return null;
        case "plugin:dialog|open":
          return "/home/user/.ssh/id_ed25519";
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );

  // Lets browser tests send output as if the server had.
  (window as any).__mockSend = send;
  // Ends a connection: `__mockClose(connId, "Connection lost.")`.
  (window as any).__mockClose = (connId: string, reason: string | null) => closers.get(connId)?.(reason);

  (window as any).__TAURI_INTERNALS__.metadata = {
    currentWindow: { label: "main" },
    currentWebview: { windowLabel: "main", label: "main" },
  };
}
