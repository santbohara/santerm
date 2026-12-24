import { useState, type FormEvent } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "lucide-react";
import { api } from "../lib/api";
import { openSession } from "../lib/connections";
import { errorText, recentId } from "../lib/format";
import { shellName } from "../lib/local";
import { panesOf, SPLIT_SIZES } from "../lib/split";
import { getTab, patchTab, useStore } from "../lib/store";
import { setTerminalPalette } from "../lib/terminals";
import { PALETTES } from "../lib/theme";
import type { AuthMethod, SessionInput, SessionSecrets, SessionView } from "../lib/types";
import { Modal } from "./Modal";

export const SESSION_COLORS = ["#4cc9f0", "#5fcf8b", "#e5c07b", "#f59e6c", "#ef6a6a", "#c792ea", "#6aa8f7"];

const AUTH_OPTIONS: { value: AuthMethod; label: string }[] = [
  { value: "password", label: "Password" },
  { value: "key", label: "Private key" },
  { value: "agent", label: "SSH agent" },
];

export function SessionDialog() {
  const editor = useStore((s) => s.sessionEditor)!;
  const existing = editor.session;
  // Saving an open tab: start from what that tab is connected to. It's already
  // connected, so there's no "save and connect".
  const tab = editor.tabId ? getTab(editor.tabId) : undefined;
  const recent = editor.recent;
  const shells = useStore((s) => s.localShells);
  const base: Partial<SessionView> | undefined =
    existing ??
    (recent && {
      name: `${recent.username}@${recent.host}`,
      host: recent.host,
      port: recent.port,
      username: recent.username,
      auth: recent.auth,
      privateKeyPath: recent.privateKeyPath ?? undefined,
      startDir: recent.startDir ?? undefined,
    }) ??
    (tab && {
      name: tab.title,
      host: tab.target.host,
      port: tab.target.port,
      username: tab.target.username,
      auth: tab.target.auth,
      privateKeyPath: tab.target.privateKeyPath,
      startDir: tab.target.startDir,
      shell: tab.target.shell,
      color: tab.color,
      palette: tab.palette,
      split: panesOf(useStore.getState().tabs, tab.group).length,
    }) ??
    (editor.shell ? { name: shellName(editor.shell), shell: editor.shell } : undefined);

  // A new session can be either kind. A saved one or an open tab already is one.
  const [local, setLocal] = useState(Boolean(base?.shell));
  const choosable = !existing && !tab && !recent && shells.length > 0;
  const [shell, setShell] = useState(base?.shell ?? shells[0]?.id ?? "");
  const installed = shells.find((s) => s.id === shell);

  const [name, setName] = useState(base?.name ?? "");
  const [host, setHost] = useState(base?.host ?? "");
  const [port, setPort] = useState(String(base?.port || 22));
  const [username, setUsername] = useState(base?.username ?? "");
  const [auth, setAuth] = useState<AuthMethod>(base?.auth ?? "password");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [keyPath, setKeyPath] = useState(base?.privateKeyPath ?? "");
  const [passphrase, setPassphrase] = useState("");
  const [clearPassphrase, setClearPassphrase] = useState(false);
  const [startDir, setStartDir] = useState(base?.startDir ?? "");
  const [folder, setFolder] = useState(base?.folder ?? "");
  const [color, setColor] = useState(base?.color ?? "");
  const [palette, setPalette] = useState(base?.palette ?? "");
  const [panes, setPanes] = useState<number>(SPLIT_SIZES.find((n) => n === base?.split) ?? 1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => useStore.setState({ sessionEditor: null });

  async function browse() {
    try {
      const picked = await pickFile({ multiple: false, directory: false, title: "Choose a private key" });
      if (typeof picked === "string") setKeyPath(picked);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function browseFolder() {
    try {
      const picked = await pickFile({ multiple: false, directory: true, title: "Choose a start folder" });
      if (typeof picked === "string") setStartDir(picked);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function save(connect: boolean) {
    const portNumber = Number(port);
    if (!local) {
      if (!host.trim()) return setError("Enter a host name or IP address.");
      if (!username.trim()) return setError("Enter a username.");
      if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
        return setError("Port must be a number between 1 and 65535.");
      }
    } else if (!shell) {
      return setError("Choose a shell.");
    }

    const secrets: SessionSecrets = {};
    if (auth === "password") {
      if (clearPassword) secrets.password = "";
      else if (password) secrets.password = password;
    }
    if (auth === "key") {
      if (clearPassphrase) secrets.passphrase = "";
      else if (passphrase) secrets.passphrase = passphrase;
    }

    setBusy(true);
    setError(null);
    try {
      const shared = {
        id: existing?.id,
        startDir: startDir || undefined,
        folder: folder || undefined,
        color: color || undefined,
        palette: palette || undefined,
        split: panes > 1 ? panes : undefined,
      };
      const input: SessionInput = local
        ? { ...shared, name: name.trim() || shellName(shell), shell, host: "", port: 0, username: "", auth: "password" }
        : {
            ...shared,
            name,
            host,
            port: portNumber,
            username,
            auth,
            privateKeyPath: auth === "key" ? keyPath || undefined : undefined,
            secrets,
          };
      const saved = await api.sessions.save(input);
      useStore.setState((s) => ({
        sessions: s.sessions.some((x) => x.id === saved.id)
          ? s.sessions.map((x) => (x.id === saved.id ? saved : x))
          : [...s.sessions, saved],
        sessionEditor: null,
      }));
      // It's a saved session now, so it no longer belongs in the recent list.
      if (!existing && !local) {
        void api.recents
          .remove(recentId(username.trim(), host.trim(), portNumber))
          .then((recents) => useStore.setState({ recents }))
          .catch(() => {});
      }
      // The open tab, with all its panes, now belongs to the saved session.
      if (tab) {
        for (const pane of panesOf(useStore.getState().tabs, tab.group)) {
          patchTab(pane.id, { title: saved.name, color: saved.color, target: { ...pane.target, profileId: saved.id } });
        }
      } else if (connect) openSession(saved);
      for (const open of useStore.getState().tabs.filter((t) => t.target.profileId === saved.id)) {
        patchTab(open.id, { palette: saved.palette });
        setTerminalPalette(open.id, saved.palette);
      }
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(!tab);
  };

  return (
    <Modal
      title={existing ? "Edit session" : tab || recent ? "Save session" : "New session"}
      onClose={close}
      form
      width={500}
      footer={
        <>
          {error && (
            <span className="form-error" role="alert">
              {error}
            </span>
          )}
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          {tab ? (
            <button className="btn primary" type="submit" form="session-form" disabled={busy}>
              Save
            </button>
          ) : (
            <>
              <button className="btn" type="button" disabled={busy} onClick={() => void save(false)}>
                Save
              </button>
              <button className="btn primary" type="submit" form="session-form" disabled={busy}>
                {local ? "Save and open" : "Save and connect"}
              </button>
            </>
          )}
        </>
      }
    >
      <form id="session-form" className="stack" onSubmit={submit}>
        {choosable && (
          <div className="seg" role="radiogroup" aria-label="Session type">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                role="radio"
                aria-checked={local === value}
                className={local === value ? "on" : ""}
                onClick={() => {
                  setLocal(value);
                  setError(null);
                }}
              >
                {value ? "This computer" : "SSH server"}
              </button>
            ))}
          </div>
        )}

        <div className="row">
          <label className="field grow">
            <span>Name</span>
            <input
              className="input"
              data-autofocus={local || undefined}
              value={name}
              placeholder={local ? shellName(shell) : host || "My server"}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field grow">
            <span>Group</span>
            <input className="input" value={folder} placeholder="None" onChange={(e) => setFolder(e.target.value)} />
          </label>
        </div>

        {local ? (
          <>
            <label className="field">
              <span>Shell</span>
              <select className="input" value={shell} onChange={(e) => setShell(e.target.value)}>
                {!installed && shell && <option value={shell}>{shellName(shell)} (not installed)</option>}
                {shells.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.wsl ? `${s.name} (WSL)` : s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Start in folder</span>
              <div className="row tight">
                <input className="input grow" value={startDir} spellCheck={false} placeholder="Home folder" onChange={(e) => setStartDir(e.target.value)} />
                {/* A WSL folder is a Linux path, which the system picker can't give. */}
                {!installed?.wsl && (
                  <button className="btn" type="button" onClick={() => void browseFolder()}>
                    <FolderOpen size={15} /> Browse
                  </button>
                )}
              </div>
            </label>
          </>
        ) : (
          <>
          <div className="row">
            <label className="field grow">
              <span>Host</span>
              <input
                data-autofocus
                className="input"
                value={host}
                spellCheck={false}
                placeholder="example.com or 192.168.1.10"
                onChange={(e) => setHost(e.target.value)}
              />
            </label>
            <label className="field port">
              <span>Port</span>
              <input className="input" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
          </div>

          <label className="field">
            <span>Username</span>
            <input
              className="input"
              value={username}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>

          <div className="field">
            <span id="auth-label">Sign in with</span>
            <div className="seg" role="radiogroup" aria-labelledby="auth-label">
              {AUTH_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={auth === o.value}
                  className={auth === o.value ? "on" : ""}
                  onClick={() => setAuth(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          {auth === "password" && (
            <label className="field">
              <span>Password</span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={password}
                disabled={clearPassword}
                placeholder={
                  existing?.hasPassword && !clearPassword
                    ? "Saved in your keychain. Type to replace it."
                    : "Leave empty to be asked when you connect"
                }
                onChange={(e) => setPassword(e.target.value)}
              />
              {existing?.hasPassword && (
                <label className="check small">
                  <input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />
                  Remove the saved password
                </label>
              )}
            </label>
          )}

          {auth === "key" && (
            <>
              <label className="field">
                <span>Private key file</span>
                <div className="row tight">
                  <input
                    className="input grow"
                    value={keyPath}
                    spellCheck={false}
                    placeholder="Leave empty to use your keys in ~/.ssh"
                    onChange={(e) => setKeyPath(e.target.value)}
                  />
                  <button className="btn" type="button" onClick={() => void browse()}>
                    <FolderOpen size={15} /> Browse
                  </button>
                </div>
              </label>
              <label className="field">
                <span>Key passphrase</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={passphrase}
                  disabled={clearPassphrase}
                  placeholder={
                    existing?.hasPassphrase && !clearPassphrase
                      ? "Saved in your keychain. Type to replace it."
                      : "Only if the key is encrypted"
                  }
                  onChange={(e) => setPassphrase(e.target.value)}
                />
                {existing?.hasPassphrase && (
                  <label className="check small">
                    <input type="checkbox" checked={clearPassphrase} onChange={(e) => setClearPassphrase(e.target.checked)} />
                    Remove the saved passphrase
                  </label>
                )}
              </label>
            </>
          )}

          {auth === "agent" && <p className="muted small">SanTerm will use the keys loaded in your SSH agent.</p>}

          <label className="field">
            <span>Start in folder</span>
            <input className="input" value={startDir} spellCheck={false} placeholder="Home folder" onChange={(e) => setStartDir(e.target.value)} />
          </label>
          </>
        )}

        <div className="row">
          <div className="field grow">
            <span id="panes-label">Panes</span>
            <div className="seg" role="radiogroup" aria-labelledby="panes-label">
              {[1, ...SPLIT_SIZES].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={panes === n}
                  className={panes === n ? "on" : ""}
                  onClick={() => setPanes(n)}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <label className="field grow">
            <span>Terminal colors</span>
            <select className="input" value={palette} onChange={(e) => setPalette(e.target.value)}>
              <option value="">Same as in Settings</option>
              {PALETTES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field">
          <span id="color-label">Tab color</span>
          <div className="swatches" role="radiogroup" aria-labelledby="color-label">
            <button
              type="button"
              role="radio"
              aria-checked={color === ""}
              aria-label="No color"
              className={`swatch none${color === "" ? " on" : ""}`}
              onClick={() => setColor("")}
            />
            {SESSION_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={c}
                className={`swatch${color === c ? " on" : ""}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        </div>
      </form>
    </Modal>
  );
}
