import { useMemo, useState } from "react";
import { CornerDownLeft, Pencil, Play, Plus, Search, SquareChevronRight, Trash2 } from "lucide-react";
import { deleteSnippet, sendSnippet } from "../lib/snippets";
import { useStore } from "../lib/store";
import type { Snippet } from "../lib/types";
import { useContextMenu } from "./ContextMenu";
import { PanelHead } from "./PanelParts";

const edit = (snippet?: Snippet) => useStore.setState({ snippetEditor: { snippet } });

export function SnippetsPanel() {
  const snippets = useStore((s) => s.snippets);
  const [query, setQuery] = useState("");
  const menu = useContextMenu();

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snippets
      .filter((s) => `${s.name}\n${s.command}`.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [snippets, query]);

  return (
    <div className="panel">
      <PanelHead title="Snippets">
        <button className="icon-btn" title="New snippet" aria-label="New snippet" onClick={() => edit()}>
          <Plus size={16} />
        </button>
      </PanelHead>
      {snippets.length > 0 && (
        <div className="search">
          <Search size={14} />
          <input placeholder="Search snippets" aria-label="Search snippets" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      <div className="panel-scroll">
        {snippets.length === 0 && (
          <div className="empty">
            <SquareChevronRight size={28} />
            <p>Keep commands you use often, and send them to the terminal with one click.</p>
            <button className="btn primary" onClick={() => edit()}>
              New snippet
            </button>
          </div>
        )}
        {snippets.length > 0 && shown.length === 0 && (
          <div className="empty">
            <p>Nothing matches “{query}”.</p>
          </div>
        )}
        {shown.map((s) => (
          <div
            key={s.id}
            className="session snippet"
            role="button"
            tabIndex={0}
            title={s.run ? "Click to run" : "Click to type it, without Enter"}
            onClick={() => void sendSnippet(s)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                void sendSnippet(s);
              }
            }}
            onContextMenu={(e) =>
              menu.open(e, [
                { label: s.run ? "Run" : "Type", icon: <Play size={14} />, onClick: () => void sendSnippet(s) },
                { separator: true },
                { label: "Edit…", icon: <Pencil size={14} />, onClick: () => edit(s) },
                { label: "Delete…", icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteSnippet(s) },
              ])
            }
          >
            <span className="session-text">
              <span className="session-name">{s.name}</span>
              <span className="session-host mono">{s.command}</span>
            </span>
            {s.run && <CornerDownLeft size={13} className="snippet-run" aria-label="Runs right away" />}
            <span className="session-actions">
              <button
                className="icon-btn"
                title="Edit"
                aria-label={`Edit ${s.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  edit(s);
                }}
              >
                <Pencil size={14} />
              </button>
            </span>
          </div>
        ))}
      </div>
      {menu.element}
    </div>
  );
}
