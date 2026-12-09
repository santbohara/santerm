import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Loader2, LockKeyhole, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { confirmAction } from "../lib/dialogs";
import { errorText } from "../lib/format";
import { isMac } from "../lib/platform";
import { useStore } from "../lib/store";
import { useFieldError } from "../lib/useFieldError";
import { applyVault } from "../lib/vault";
import logo from "../../branding/logo.svg";
import { WindowControls } from "./WindowControls";

export const MIN_PASSWORD = 10;

/** Length in characters, the way the backend counts it. */
export const passwordLength = (p: string) => Array.from(p).length;

/** Why `next` can't be used as a new master password, or null. */
export function passwordProblem(next: string, confirm: string): string | null {
  if (passwordLength(next) < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (next.trim() === "") return "A password can't be only spaces.";
  if (next !== confirm) return "The two passwords don't match.";
  return null;
}

/**
 * Covers the whole window until the saved data is open: asks for the master
 * password, helps choose one on first run, or explains what went wrong.
 * Nothing behind it can receive keys or pasted text while it is up.
 */
export function LockScreen() {
  const vault = useStore((s) => s.vault);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Take the keyboard from whatever is behind, but not from the field in here.
    const active = document.activeElement as HTMLElement | null;
    if (active && !root.current?.contains(active)) active.blur();
    const block = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest?.(".lockscreen, .modal")) return;
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    const events = ["keydown", "keypress", "keyup", "paste", "beforeinput"];
    events.forEach((t) => window.addEventListener(t, block, true));
    return () => events.forEach((t) => window.removeEventListener(t, block, true));
  }, []);

  return (
    <div className="lockscreen" ref={root} role="dialog" aria-modal="true" aria-label="Saved data">
      <div className={`tabbar${isMac ? " mac" : ""}`} data-tauri-drag-region>
        <div className="drag-fill" data-tauri-drag-region />
        {!isMac && <WindowControls />}
      </div>
      {/* A click on the background must not take the keyboard out of the field. */}
      <div
        className="lock-body"
        onMouseDown={(e) => {
          if (!(e.target as Element).closest("input, button")) e.preventDefault();
        }}
      >
        <div className="lock-stack">
          <img className="lock-logo" src={logo} alt="" width={64} height={64} draggable={false} />
          <div className="lock-card">
            {(vault === null || vault.state === "opening") && <Opening />}
            {vault?.state === "locked" && <Unlock />}
            {vault?.state === "setup" && <Setup why={vault.message} />}
            {vault?.state === "broken" && <Broken message={vault.message} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <>
      <div className="lock-icon">{icon}</div>
      <h1>{title}</h1>
      {children}
    </>
  );
}

function Opening() {
  return (
    <Card icon={<Loader2 size={26} className="spin" />} title="Opening SanTerm">
      <p className="muted">Opening your saved data…</p>
      <p className="faint small">If your system keychain asks to be unlocked, unlock it. SanTerm stops waiting after a few seconds.</p>
    </Card>
  );
}

function Unlock() {
  const [password, setPassword] = useState("");
  const { error, setError, field } = useFieldError();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError("");
    try {
      applyVault(await api.vault.unlock(password));
    } catch (err) {
      setError(errorText(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card icon={<LockKeyhole size={26} />} title="SanTerm is locked">
      <p className="muted">Enter your master password to open your saved sessions.</p>
      <form className="lock-form" onSubmit={submit}>
        <input
          ref={field}
          className="input"
          type="password"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          aria-label="Master password"
          placeholder="Master password"
          value={password}
          readOnly={busy}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p className="error-text small" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" type="submit" disabled={busy || !password}>
          {busy ? "Unlocking…" : "Unlock"}
        </button>
      </form>
    </Card>
  );
}

function Setup({ why }: { why?: string }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const { error, setError, field } = useFieldError();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(password, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      applyVault(await api.vault.setPassword(password));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  /** For when the keychain has been unlocked or started since SanTerm looked. */
  async function tryKeychain() {
    setBusy(true);
    setError("");
    try {
      applyVault(await api.vault.retry());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function skip() {
    const ok = await confirmAction({
      title: "Continue without saving?",
      message:
        "Nothing will be saved this time: no sessions, passwords or trusted servers. SanTerm will ask again the next time it starts.",
      confirmLabel: "Continue",
    });
    if (!ok) return;
    try {
      applyVault(await api.vault.skip());
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Card icon={<ShieldCheck size={26} />} title="Protect your saved sessions">
      <p className="muted">
        SanTerm encrypts everything it saves: sessions, passwords and trusted servers. Your system keychain isn't available here, so
        choose a master password. You'll enter it each time SanTerm starts.
      </p>
      {why && <p className="faint small">Keychain: {why}</p>}
      <form className="lock-form" onSubmit={submit}>
        <input
          ref={field}
          className="input"
          type="password"
          autoFocus
          autoComplete="new-password"
          aria-label="New master password"
          placeholder={`Master password (${MIN_PASSWORD}+ characters)`}
          value={password}
          readOnly={busy}
          onChange={(e) => setPassword(e.target.value)}
        />
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          aria-label="Repeat the master password"
          placeholder="Repeat the password"
          value={again}
          readOnly={busy}
          onChange={(e) => setAgain(e.target.value)}
        />
        {error && (
          <p className="error-text small" role="alert">
            {error}
          </p>
        )}
        <p className="faint small">There is no way to recover a forgotten password. Without it, the saved data can't be opened.</p>
        <button className="btn primary" type="submit" disabled={busy || !password}>
          {busy ? "Encrypting…" : "Create password"}
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void skip()}>
          Continue without saving
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void tryKeychain()}>
          Try the keychain again
        </button>
      </form>
    </Card>
  );
}

function Broken({ message }: { message?: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<Parameters<typeof applyVault>[0]>) => {
    setBusy(true);
    setError("");
    try {
      applyVault(await work());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  async function startFresh() {
    const ok = await confirmAction({
      title: "Start fresh?",
      message:
        "SanTerm will begin with an empty set of saved data. The old file isn't deleted: it stays in SanTerm's data folder with “unreadable” in its name, in case you can fix the cause later.",
      confirmLabel: "Start fresh",
      danger: true,
    });
    if (ok) void run(api.vault.reset);
  }

  return (
    <Card icon={<ShieldAlert size={26} />} title="Your saved data can't be opened">
      <p className="muted">{message ?? "The saved-data file couldn't be read."}</p>
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}
      <div className="lock-form">
        <button className="btn primary" disabled={busy} onClick={() => void run(api.vault.retry)}>
          Try again
        </button>
        <button className="btn" disabled={busy} onClick={() => void startFresh()}>
          Start fresh…
        </button>
        <button className="btn" disabled={busy} onClick={() => void run(api.vault.skip)}>
          Continue without saving
        </button>
      </div>
    </Card>
  );
}
