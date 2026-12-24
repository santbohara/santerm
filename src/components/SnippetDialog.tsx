import { useState, type FormEvent } from "react";
import { errorText, uid } from "../lib/format";
import { saveSnippet } from "../lib/snippets";
import { useStore } from "../lib/store";
import { Modal } from "./Modal";

export function SnippetDialog() {
  const existing = useStore((s) => s.snippetEditor)!.snippet;
  const [name, setName] = useState(existing?.name ?? "");
  const [command, setCommand] = useState(existing?.command ?? "");
  const [run, setRun] = useState(existing?.run ?? true);
  const [error, setError] = useState<string | null>(null);

  const close = () => useStore.setState({ snippetEditor: null });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!command.trim()) return setError("Enter a command.");
    try {
      const firstLine = command.trim().split("\n")[0].slice(0, 60);
      await saveSnippet({ id: existing?.id ?? uid(), name: name.trim() || firstLine, command, run });
      close();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Modal
      title={existing ? "Edit snippet" : "New snippet"}
      onClose={close}
      form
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
          <button className="btn primary" type="submit" form="snippet-form">
            Save
          </button>
        </>
      }
    >
      <form id="snippet-form" className="stack" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>Name</span>
          <input className="input" data-autofocus value={name} placeholder="Restart web server" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Command</span>
          <textarea
            className="input mono snippet-command"
            rows={4}
            spellCheck={false}
            value={command}
            placeholder="sudo systemctl restart nginx"
            onChange={(e) => setCommand(e.target.value)}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={run} onChange={(e) => setRun(e.target.checked)} />
          Press Enter after it, so it runs right away
        </label>
      </form>
    </Modal>
  );
}
