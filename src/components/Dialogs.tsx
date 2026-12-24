import { useState, type FormEvent } from "react";
import { ShieldAlert } from "lucide-react";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import { Modal } from "./Modal";

/** Renders whichever of the app's prompts is currently open. */
export function Dialogs() {
  const secret = useStore((s) => s.secretPrompt);
  const confirm = useStore((s) => s.confirm);
  const text = useStore((s) => s.textPrompt);
  const hostKey = useStore((s) => s.hostKeys[0]);
  return (
    <>
      {secret && <SecretDialog />}
      {confirm && <ConfirmDialog />}
      {text && <TextPromptDialog />}
      {hostKey && <HostKeyDialog />}
    </>
  );
}

function SecretDialog() {
  const prompt = useStore((s) => s.secretPrompt)!;
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(false);

  const finish = (answer: { value: string; remember: boolean } | null) => {
    useStore.setState({ secretPrompt: null });
    prompt.resolve(answer);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value) finish({ value, remember });
  };

  return (
    <Modal
      title={prompt.title}
      onClose={() => finish(null)}
      width={400}
      footer={
        <>
          <button className="btn" type="button" onClick={() => finish(null)}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="secret-form" disabled={!value}>
            Connect
          </button>
        </>
      }
    >
      <form id="secret-form" onSubmit={submit} className="stack">
        <p className="muted">{prompt.message}</p>
        <input
          data-autofocus
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={prompt.kind === "password" ? "Password" : "Passphrase"}
        />
        {prompt.rememberable && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember in the system keychain
          </label>
        )}
      </form>
    </Modal>
  );
}

function ConfirmDialog() {
  const prompt = useStore((s) => s.confirm)!;
  const [optOut, setOptOut] = useState(false);
  const finish = (ok: boolean) => {
    useStore.setState({ confirm: null });
    if (ok && optOut) prompt.dontAskAgain?.();
    prompt.resolve(ok);
  };
  return (
    <Modal
      title={prompt.title}
      onClose={() => finish(false)}
      width={420}
      footer={
        <>
          <button className="btn" onClick={() => finish(false)} data-autofocus={prompt.danger ? true : undefined}>
            Cancel
          </button>
          <button className={`btn ${prompt.danger ? "danger" : "primary"}`} onClick={() => finish(true)}>
            {prompt.confirmLabel}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted">{prompt.message}</p>
        {prompt.dontAskAgain && (
          <label className="check">
            <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} />
            Don't ask again
          </label>
        )}
      </div>
    </Modal>
  );
}

function TextPromptDialog() {
  const prompt = useStore((s) => s.textPrompt)!;
  const [value, setValue] = useState(prompt.initial);
  const finish = (v: string | null) => {
    useStore.setState({ textPrompt: null });
    prompt.resolve(v);
  };
  return (
    <Modal
      title={prompt.title}
      onClose={() => finish(null)}
      width={400}
      footer={
        <>
          <button className="btn" type="button" onClick={() => finish(null)}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="text-form" disabled={!value.trim()}>
            {prompt.confirmLabel}
          </button>
        </>
      }
    >
      <form
        id="text-form"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) finish(value);
        }}
      >
        <label className="field">
          <span>{prompt.label}</span>
          <input
            data-autofocus
            className="input"
            value={value}
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      </form>
    </Modal>
  );
}

function HostKeyDialog() {
  const prompt = useStore((s) => s.hostKeys[0])!;
  const changed = Boolean(prompt.changedFrom);

  const answer = (accept: boolean) => {
    void api.ssh.respondHostKey(prompt.requestId, accept);
    useStore.setState((s) => ({ hostKeys: s.hostKeys.filter((h) => h.requestId !== prompt.requestId) }));
  };

  return (
    <Modal
      title={changed ? "Host key has changed" : "Trust this server?"}
      onClose={() => answer(false)}
      width={500}
      footer={
        <>
          <button className="btn primary" onClick={() => answer(false)} data-autofocus={changed ? true : undefined}>
            Cancel
          </button>
          <button className={`btn ${changed ? "danger" : ""}`} onClick={() => answer(true)}>
            {changed ? "Trust new key" : "Trust and connect"}
          </button>
        </>
      }
    >
      <div className="stack">
        {changed ? (
          <div className="notice warn">
            <ShieldAlert size={18} />
            <p>
              The key for <strong>{prompt.host}</strong> is different from the one you trusted before. That can mean
              someone is intercepting the connection, or that the server was reinstalled. Continue only if you expect
              this.
            </p>
          </div>
        ) : (
          <p className="muted">
            SanTerm hasn't connected to <strong>{prompt.host}</strong>
            {prompt.port !== 22 && `:${prompt.port}`} before. Check that this fingerprint matches the one your server
            administrator gave you.
          </p>
        )}
        <dl className="kv">
          {changed && (
            <>
              <dt>Trusted before</dt>
              <dd className="mono">{prompt.changedFrom}</dd>
            </>
          )}
          <dt>{changed ? "Offered now" : "Fingerprint"}</dt>
          <dd className="mono">{prompt.fingerprint}</dd>
          <dt>Key type</dt>
          <dd>{prompt.algorithm}</dd>
        </dl>
      </div>
    </Modal>
  );
}
