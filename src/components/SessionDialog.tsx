import { useState, type FormEvent } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "lucide-react";
import { api } from "../lib/api";
import { openSession } from "../lib/connections";
import { errorText, recentId } from "../lib/format";
import { getTab, patchTab, useStore } from "../lib/store";
import type { AuthMethod, SessionSecrets, SessionView } from "../lib/types";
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
      color: tab.color,
    });

  const [name, setName] = useState(base?.name ?? "");
  const [host, setHost] = useState(base?.host ?? "");
  const [port, setPort] = useState(String(base?.port ?? 22));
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

  async function save(connect: boolean) {
    const portNumber = Number(port);
    if (!host.trim()) return setError("Enter a host name or IP address.");
    if (!username.trim()) return setError("Enter a username.");
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return setError("Port must be a number between 1 and 65535.");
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
      const saved = await api.sessions.save({
        id: existing?.id,
        name,
        host,
        port: portNumber,
        username,
        auth,
        privateKeyPath: auth === "key" ? keyPath || undefined : undefined,
        startDir: startDir || undefined,
        folder: folder || undefined,
        color: color || undefined,
        secrets,
      });
      useStore.setState((s) => ({
        sessions: s.sessions.some((x) => x.id === saved.id)
          ? s.sessions.map((x) => (x.id === saved.id ? saved : x))
          : [...s.sessions, saved],
        sessionEditor: null,
      }));
      // It's a saved session now, so it no longer belongs in the recent list.
      if (!existing) {
        void api.recents
          .remove(recentId(username.trim(), host.trim(), portNumber))
          .then((recents) => useStore.setState({ recents }))
          .catch(() => {});
      }
      // The open tab now belongs to the saved session.
      if (tab) patchTab(tab.id, { title: saved.name, color: saved.color, target: { ...tab.target, profileId: saved.id } });
      else if (connect) openSession(saved);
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
                Save and connect
              </button>
            </>
          )}
        </>
      }
    >
      <form id="session-form" className="stack" onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} placeholder={host || "My server"} onChange={(e) => setName(e.target.value)} />
        </label>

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

        <div className="row">
          <label className="field grow">
            <span>Start in folder</span>
            <input className="input" value={startDir} spellCheck={false} placeholder="Home folder" onChange={(e) => setStartDir(e.target.value)} />
          </label>
          <label className="field grow">
            <span>Group</span>
            <input className="input" value={folder} placeholder="None" onChange={(e) => setFolder(e.target.value)} />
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
