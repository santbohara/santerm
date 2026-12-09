import { useState, type FormEvent } from "react";
import { Plug, Plus, SquareTerminal, X } from "lucide-react";
import { openConnection, openRecent, openSession, openShell } from "../lib/connections";
import { parseTarget, timeAgo } from "../lib/format";
import { targetLabel } from "../lib/local";
import { clearRecents, forgetRecent, useVisibleRecents } from "../lib/recents";
import { isMac } from "../lib/platform";
import { useStore } from "../lib/store";
import type { AuthMethod } from "../lib/types";

const AUTH: { value: AuthMethod; label: string }[] = [
  { value: "password", label: "Password" },
  { value: "key", label: "SSH key" },
  { value: "agent", label: "SSH agent" },
];

export function Welcome() {
  const sessions = useStore((s) => s.sessions);
  const recents = useVisibleRecents();
  const shells = useStore((s) => s.localShells);
  const [input, setInput] = useState("");
  const [auth, setAuth] = useState<AuthMethod>("password");
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseTarget(input);
    if (!parsed) return setError("Enter the server as user@host or user@host:port.");
    if (!parsed.username) return setError("Add a username before the host, like admin@" + parsed.host + ".");
    setError(null);
    openConnection(
      { host: parsed.host, port: parsed.port, username: parsed.username, auth },
      `${parsed.username}@${parsed.host}`,
    );
  }

  const newTab = isMac ? "⌘T" : "Ctrl+Shift+T";

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <h1>Connect to a server</h1>

        <form onSubmit={submit} className="quick" noValidate>
          <div className={`prompt${error ? " invalid" : ""}`}>
            <span className="prompt-glyph" aria-hidden>
              ❯ ssh
            </span>
            <input
              autoFocus
              aria-label="Server, as user@host"
              aria-invalid={Boolean(error)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              placeholder="user@host"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setError(null);
              }}
            />
            <button className="btn primary" type="submit">
              Connect
            </button>
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="seg small" role="radiogroup" aria-label="Sign in with">
            {AUTH.map((o) => (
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
        </form>

        {shells.length > 0 && (
          <section className="welcome-sessions">
            <header>
              <h2>This computer</h2>
            </header>
            <ul className="shell-list">
              {shells.map((s) => (
                <li key={s.id}>
                  <button className="session-card" onClick={() => openShell(s)}>
                    <SquareTerminal size={15} className="shell-ico" />
                    <span className="session-name">{s.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="welcome-sessions">
          <header>
            <h2>Saved sessions</h2>
            <button className="btn small" onClick={() => useStore.setState({ sessionEditor: {} })}>
              <Plus size={14} /> New session
            </button>
          </header>
          {sessions.length === 0 ? (
            <p className="muted">Save a server once and connect with a double-click next time.</p>
          ) : (
            <ul>
              {[...sessions]
                .sort((a, b) => a.name.localeCompare(b.name))
                .slice(0, 8)
                .map((s) => (
                  <li key={s.id}>
                    <button className="session-card" onClick={() => openSession(s)}>
                      <span className="dot" style={{ background: s.color ?? "var(--faint)" }} />
                      <span className="session-text">
                        <span className="session-name">{s.name}</span>
                        <span className="session-host">{targetLabel(s)}</span>
                      </span>
                      {s.split && (
                        <span className="pane-count" title={`Opens in ${s.split} panes`}>
                          {s.split}
                        </span>
                      )}
                      <Plug size={15} className="go" />
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </section>

        {recents.length > 0 && (
          <section className="welcome-sessions">
            <header>
              <h2>Recent connections</h2>
              <button className="link-btn" onClick={() => void clearRecents()}>
                Clear
              </button>
            </header>
            <ul>
              {recents.slice(0, 6).map((r) => (
                <li key={r.id} className="recent-item">
                  <button className="session-card" onClick={() => openRecent(r)}>
                    <span className="dot" style={{ background: "var(--faint)" }} />
                    <span className="session-text">
                      <span className="session-name">
                        {r.username}@{r.host}
                      </span>
                      <span className="session-host">
                        {r.port !== 22 && `port ${r.port} · `}
                        {timeAgo(r.lastUsed)}
                      </span>
                    </span>
                    <Plug size={15} className="go" />
                  </button>
                  <button
                    className="icon-btn forget"
                    title="Remove from recent"
                    aria-label={`Remove ${r.id} from recent`}
                    onClick={() => void forgetRecent(r.id)}
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="hint">
          <kbd>{newTab}</kbd> opens a new session. <kbd>Ctrl+Tab</kbd> switches between tabs.
        </p>
      </div>
    </div>
  );
}
