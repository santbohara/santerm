import { useState, type FormEvent, type ReactNode } from "react";
import { LockKeyhole, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import { toast } from "../lib/dialogs";
import { errorText } from "../lib/format";
import { persist, useStore } from "../lib/store";
import { useFieldError } from "../lib/useFieldError";
import { applyVault, lockNow } from "../lib/vault";
import { MIN_PASSWORD, passwordProblem } from "./LockScreen";

const AUTO_LOCK_CHOICES = [0, 5, 15, 30, 60];

/** How the saved data is protected: a page of the Settings panel. */
export function SecurityPage() {
  const vault = useStore((s) => s.vault)!;
  const autoLock = useStore((s) => s.autoLockMinutes);
  const [open, setOpen] = useState<"change" | "remove" | null>(null);

  const password = vault.mode === "password";
  const memory = vault.state === "memory";

  return (
    <>
      {memory ? (
        <Status icon={<ShieldAlert size={18} />} warn title="Nothing is being saved">
          Sessions, passwords and trusted servers are kept in memory only and disappear when SanTerm closes. Choose a master password
          to start saving them, encrypted.
        </Status>
      ) : password ? (
        <Status icon={<LockKeyhole size={18} />} title="Protected by your master password">
          Everything SanTerm saves is encrypted, and the key is locked behind your password. Nothing on this computer can open it
          without the password, not even another program running as you.
        </Status>
      ) : (
        <Status icon={<ShieldCheck size={18} />} title="Protected by your system keychain">
          Everything SanTerm saves is encrypted, and the key is kept in your operating system's keychain. Someone who copies the files
          can't read them. Adding a master password also protects against anyone who can use your signed-in account.
        </Status>
      )}

      {!password && (
        <Section title="Add a master password" hint={`At least ${MIN_PASSWORD} characters. Three or four unrelated words work well.`}>
          <PasswordForm
            askCurrent={false}
            submitLabel="Add password"
            onSubmit={async (_current, next) => {
              applyVault(await api.vault.setPassword(next));
              toast("success", "Master password added. SanTerm will ask for it when it starts.");
            }}
          />
        </Section>
      )}

      {password && vault.state === "ready" && (
        <>
          <Section title="Lock" hint="Hides your saved sessions until the password is entered. Open sessions keep running.">
            <label className="setting">
              <span className="setting-text">When idle</span>
              <select
                className="input"
                aria-label="Lock when idle"
                value={autoLock}
                onChange={(e) => {
                  const minutes = Number(e.target.value);
                  persist("autoLock", minutes);
                  useStore.setState({ autoLockMinutes: minutes });
                }}
              >
                {AUTO_LOCK_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? "Never" : `After ${m} minutes`}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn small" onClick={() => void lockNow()}>
              Lock now
            </button>
          </Section>

          <Section title="Master password">
            <div className="row tight">
              <button className="btn small" aria-expanded={open === "change"} onClick={() => setOpen(open === "change" ? null : "change")}>
                Change…
              </button>
              <button className="btn small" aria-expanded={open === "remove"} onClick={() => setOpen(open === "remove" ? null : "remove")}>
                Remove…
              </button>
            </div>
            {open === "change" && (
              <>
                <p className="faint small">This also replaces the encryption key.</p>
                <PasswordForm
                  askCurrent
                  submitLabel="Change password"
                  onSubmit={async (current, next) => {
                    applyVault(await api.vault.setPassword(next, current));
                    toast("success", "Master password changed.");
                    setOpen(null);
                  }}
                />
              </>
            )}
            {open === "remove" && (
              <>
                <p className="faint small">
                  SanTerm will open without asking. Your data stays encrypted, with the key held by your system keychain
                  {vault.keychainAvailable ? "." : ", so the keychain must be running and unlocked."}
                </p>
                <CurrentPasswordForm
                  submitLabel="Remove password"
                  onSubmit={async (current) => {
                    applyVault(await api.vault.removePassword(current));
                    toast("success", "Master password removed. The system keychain protects your data now.");
                  }}
                />
              </>
            )}
          </Section>
        </>
      )}
    </>
  );
}

function Status({ icon, title, warn, children }: { icon: ReactNode; title: string; warn?: boolean; children: ReactNode }) {
  return (
    <div className={`sec-status${warn ? " warn" : ""}`}>
      <strong>
        {icon} {title}
      </strong>
      <p className="muted small">{children}</p>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="sec-section">
      <h3>{title}</h3>
      {hint && <p className="faint small">{hint}</p>}
      {children}
    </section>
  );
}

function PasswordForm({
  askCurrent,
  submitLabel,
  onSubmit,
}: {
  askCurrent: boolean;
  submitLabel: string;
  onSubmit: (current: string, next: string) => Promise<void>;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const { error, setError, field } = useFieldError();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (askCurrent && !current) return setError("Enter your current password.");
    const problem = passwordProblem(next, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      await onSubmit(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="sec-form" onSubmit={submit}>
      {askCurrent && (
        <input
          ref={field}
          className="input"
          type="password"
          autoComplete="current-password"
          aria-label="Current password"
          placeholder="Current password"
          value={current}
          readOnly={busy}
          onChange={(e) => setCurrent(e.target.value)}
        />
      )}
      <input
        ref={askCurrent ? undefined : field}
        className="input"
        type="password"
        autoComplete="new-password"
        aria-label="New password"
        placeholder="New password"
        value={next}
        readOnly={busy}
        onChange={(e) => setNext(e.target.value)}
      />
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        aria-label="Repeat the new password"
        placeholder="Repeat the new password"
        value={again}
        readOnly={busy}
        onChange={(e) => setAgain(e.target.value)}
      />
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}
      <button className="btn small primary" type="submit" disabled={busy || !next}>
        {busy ? "Working…" : submitLabel}
      </button>
    </form>
  );
}

function CurrentPasswordForm({ submitLabel, onSubmit }: { submitLabel: string; onSubmit: (current: string) => Promise<void> }) {
  const [current, setCurrent] = useState("");
  const { error, setError, field } = useFieldError();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!current) return setError("Enter your current password.");
    setBusy(true);
    setError("");
    try {
      await onSubmit(current);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form className="sec-form" onSubmit={submit}>
      <input
        ref={field}
        className="input"
        type="password"
        autoComplete="current-password"
        aria-label="Current password"
        placeholder="Current password"
        value={current}
        readOnly={busy}
        onChange={(e) => setCurrent(e.target.value)}
      />
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}
      <button className="btn small danger" type="submit" disabled={busy || !current}>
        {busy ? "Working…" : submitLabel}
      </button>
    </form>
  );
}
