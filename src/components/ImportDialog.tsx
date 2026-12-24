import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { toast } from "../lib/dialogs";
import { errorText, recentId } from "../lib/format";
import { targetLabel } from "../lib/local";
import { useStore } from "../lib/store";
import type { ConfigHost } from "../lib/types";
import { Modal } from "./Modal";

/** Choose servers from `~/.ssh/config` to save as sessions. */
export function ImportDialog() {
  const sessions = useStore((s) => s.sessions);
  const [hosts, setHosts] = useState<ConfigHost[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const saved = useMemo(() => new Set(sessions.map((s) => recentId(s.username, s.host, s.port))), [sessions]);
  const isSaved = (h: ConfigHost) => saved.has(recentId(h.username, h.host, h.port));

  useEffect(() => {
    api.sessions
      .fromSshConfig()
      .then((found) => {
        setHosts(found);
        setPicked(new Set(found.filter((h) => !h.needsProxy && !isSaved(h)).map((h) => h.name)));
      })
      .catch((e) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => useStore.setState({ importOpen: false });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const chosen = hosts!.filter((h) => picked.has(h.name));
    setBusy(true);
    let count = 0;
    try {
      for (const h of chosen) {
        const session = await api.sessions.save({
          name: h.name,
          host: h.host,
          port: h.port,
          username: h.username,
          auth: "key",
          privateKeyPath: h.privateKeyPath,
          folder: folder.trim() || undefined,
        });
        count += 1;
        useStore.setState((s) => ({ sessions: [...s.sessions, session] }));
      }
      close();
      toast("success", `Imported ${count} ${count === 1 ? "session" : "sessions"}.`);
    } catch (e) {
      // What was saved stays saved, so don't offer it again.
      setPicked(new Set(chosen.slice(count).map((h) => h.name)));
      setError(`${count > 0 ? `Imported ${count}, then stopped. ` : ""}${errorText(e)}`);
      setBusy(false);
    }
  }

  const toggle = (name: string) =>
    setPicked((before) => {
      const next = new Set(before);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  return (
    <Modal
      title="Import from SSH config"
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
          <button className="btn primary" type="submit" form="import-form" disabled={busy || picked.size === 0}>
            {picked.size > 0 ? `Import ${picked.size}` : "Import"}
          </button>
        </>
      }
    >
      <form id="import-form" className="stack" onSubmit={(e) => void submit(e)}>
        {hosts?.length === 0 ? (
          <p className="muted">
            No servers were found in <span className="mono">~/.ssh/config</span>.
          </p>
        ) : (
          <p className="muted">
            Servers in <span className="mono">~/.ssh/config</span>. They're copied, so later changes to that file don't show up here.
          </p>
        )}
        {hosts && hosts.length > 0 && (
          <>
            <div className="import-list">
              {hosts.map((h) => (
                <label key={h.name} className="import-item">
                  <input type="checkbox" checked={picked.has(h.name)} disabled={h.needsProxy} onChange={() => toggle(h.name)} />
                  <span className="session-text">
                    <span className="session-name">{h.name}</span>
                    <span className="session-host">{targetLabel(h)}</span>
                  </span>
                  {h.needsProxy ? (
                    <span className="faint small">Needs a jump host, not supported</span>
                  ) : (
                    isSaved(h) && <span className="faint small">Already saved</span>
                  )}
                </label>
              ))}
            </div>
            <label className="field">
              <span>Group</span>
              <input className="input" value={folder} placeholder="None" onChange={(e) => setFolder(e.target.value)} />
            </label>
          </>
        )}
      </form>
    </Modal>
  );
}
