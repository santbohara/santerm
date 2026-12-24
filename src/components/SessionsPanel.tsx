import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, FileInput, Pencil, Play, Plug, Plus, Save, Search, Server, SquareTerminal, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { openRecent, openSession, openShell } from "../lib/connections";
import { confirmAction, toast } from "../lib/dialogs";
import { errorText, timeAgo } from "../lib/format";
import { shellName, targetLabel } from "../lib/local";
import { clearRecents, forgetRecent, saveRecent, useVisibleRecents } from "../lib/recents";
import { useStore } from "../lib/store";
import { focusTerminal } from "../lib/terminals";
import type { LocalShell, Recent, SessionView } from "../lib/types";
import { useContextMenu } from "./ContextMenu";
import { GroupHead, PanelHead } from "./PanelParts";
import { splitItems } from "./splitMenu";

const edit = (session?: SessionView) => useStore.setState({ sessionEditor: { session } });

async function remove(session: SessionView) {
  const ok = await confirmAction({
    title: `Delete “${session.name}”?`,
    message: session.shell
      ? "The saved session is removed. Nothing on this computer is changed."
      : "The saved session and its stored password are removed. The server isn't affected.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.sessions.remove(session.id);
    // Its open tabs go on as ordinary connections, which can be saved again.
    useStore.setState((s) => ({
      sessions: s.sessions.filter((x) => x.id !== session.id),
      tabs: s.tabs.map((t) => (t.target.profileId === session.id ? { ...t, target: { ...t.target, profileId: undefined } } : t)),
    }));
  } catch (e) {
    toast("error", `Couldn't delete the session. ${errorText(e)}`);
  }
}

async function duplicate(session: SessionView) {
  try {
    const { id: _id, hasPassword: _p, hasPassphrase: _pp, ...rest } = session;
    const copy = await api.sessions.save({ ...rest, name: `${session.name} copy` });
    useStore.setState((s) => ({ sessions: [...s.sessions, copy] }));
  } catch (e) {
    toast("error", `Couldn't duplicate the session. ${errorText(e)}`);
  }
}

/** The shells installed on this computer. */
function ThisComputer({ shells }: { shells: LocalShell[] }) {
  const [collapsed, setCollapsed] = useState(false);
  const menu = useContextMenu();
  const saveShell = (shell: LocalShell) => useStore.setState({ sessionEditor: { shell: shell.id } });

  return (
    <section aria-label="This computer">
      <GroupHead title="This computer" collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      {!collapsed &&
        shells.map((s) => (
          <div
            key={s.id}
            className={`session${s.wsl ? "" : " one-line"}`}
            role="button"
            tabIndex={0}
            title="Double-click to open"
            onDoubleClick={() => openShell(s)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && e.key === "Enter") openShell(s);
            }}
            onContextMenu={(e) =>
              menu.open(e, [
                { label: "Open", icon: <Play size={14} />, onClick: () => openShell(s) },
                ...splitItems((n) => openShell(s, n)),
                { separator: true },
                { label: "Save as session…", icon: <Save size={14} />, onClick: () => saveShell(s) },
              ])
            }
          >
            <SquareTerminal size={15} className="shell-ico" />
            <span className="session-text">
              <span className="session-name">{s.name}</span>
              {s.wsl && <span className="session-host">Linux (WSL)</span>}
            </span>
            <span className="session-actions">
              <button className="icon-btn" title="Save as session" aria-label={`Save ${s.name} as a session`} onClick={() => saveShell(s)}>
                <Save size={14} />
              </button>
              <button className="icon-btn" title="Open" aria-label={`Open ${s.name}`} onClick={() => openShell(s)}>
                <Play size={14} />
              </button>
            </span>
          </div>
        ))}
      {menu.element}
    </section>
  );
}

const MAX_RECENT_SHOWN = 8;

/** Servers connected to before but never saved. Kept across restarts. */
function RecentSessions({ items }: { items: Recent[] }) {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const menu = useContextMenu();
  const shown = collapsed ? [] : showAll ? items : items.slice(0, MAX_RECENT_SHOWN);

  return (
    <section aria-label="Recent connections">
      <GroupHead
        title="Recent"
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        action={
          <button className="link-btn" onClick={() => void clearRecents()}>
            Clear
          </button>
        }
      />
      {shown.map((r) => (
        <div
          key={r.id}
          className="session"
          role="button"
          tabIndex={0}
          title="Double-click to connect"
          onDoubleClick={() => openRecent(r)}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && e.key === "Enter") openRecent(r);
          }}
          onContextMenu={(e) =>
            menu.open(e, [
              { label: "Connect", icon: <Plug size={14} />, onClick: () => openRecent(r) },
              ...splitItems((n) => openRecent(r, n)),
              { separator: true },
              { label: "Save session…", icon: <Save size={14} />, onClick: () => saveRecent(r) },
              { separator: true },
              { label: "Remove from recent", icon: <X size={14} />, onClick: () => void forgetRecent(r.id) },
            ])
          }
        >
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
          <span className="session-actions">
            <button className="icon-btn" title="Save this session" aria-label={`Save ${r.id}`} onClick={() => saveRecent(r)}>
              <Save size={14} />
            </button>
            <button className="icon-btn" title="Connect" aria-label={`Connect to ${r.id}`} onClick={() => openRecent(r)}>
              <Plug size={14} />
            </button>
            <button className="icon-btn" title="Remove from recent" aria-label={`Remove ${r.id} from recent`} onClick={() => void forgetRecent(r.id)}>
              <X size={14} />
            </button>
          </span>
        </div>
      ))}
      {!collapsed && items.length > MAX_RECENT_SHOWN && (
        <button className="link-btn more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
      {menu.element}
    </section>
  );
}

export function SessionsPanel() {
  const sessions = useStore((s) => s.sessions);
  const localShells = useStore((s) => s.localShells);
  const visibleRecents = useVisibleRecents();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const menu = useContextMenu();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchRequested = useStore((s) => s.sessionSearch);

  // Ctrl+Shift+S, which may have only just opened this panel.
  useEffect(() => {
    if (!searchRequested) return;
    searchInput.current?.focus();
    searchInput.current?.select();
    useStore.setState({ sessionSearch: false });
  }, [searchRequested]);

  /** Escape clears the search and goes back to the terminal. */
  function leaveSearch() {
    setQuery("");
    const { activeTabId, newTab } = useStore.getState();
    if (activeTabId && newTab !== "active") focusTerminal(activeTabId);
  }

  const shellItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return localShells.filter((s) => !q || s.name.toLowerCase().includes(q));
  }, [localShells, query]);

  const recentItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleRecents.filter((r) => !q || [r.host, r.username].some((v) => v.toLowerCase().includes(q)));
  }, [visibleRecents, query]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = sessions.filter((s) =>
      !q
        ? true
        : [s.name, s.host, s.username, s.folder ?? "", s.shell ? shellName(s.shell) : ""].some((v) =>
            v.toLowerCase().includes(q),
          ),
    );
    const byFolder = new Map<string, SessionView[]>();
    for (const s of matches) {
      const key = s.folder ?? "";
      byFolder.set(key, [...(byFolder.get(key) ?? []), s]);
    }
    return [...byFolder.entries()]
      .sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)))
      .map(([folder, items]) => ({ folder, items: items.sort((x, y) => x.name.localeCompare(y.name)) }));
  }, [sessions, query]);

  return (
    <div className="panel">
      <PanelHead title="Sessions">
        <button
          className="icon-btn"
          title="Import from SSH config"
          aria-label="Import from SSH config"
          onClick={() => useStore.setState({ importOpen: true })}
        >
          <FileInput size={15} />
        </button>
        <button className="icon-btn" title="New session" aria-label="New session" onClick={() => edit()}>
          <Plus size={16} />
        </button>
      </PanelHead>

      {/* Always here: it must not vanish when nothing matches what's typed in it. */}
      <div className="search">
        <Search size={14} />
        <input
          ref={searchInput}
          placeholder="Search sessions"
          aria-label="Search sessions"
          value={query}
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault(); // or the terminal gets it too
            leaveSearch();
          }}
        />
      </div>

      <div className="panel-scroll">
        {shellItems.length > 0 && <ThisComputer shells={shellItems} />}
        {recentItems.length > 0 && <RecentSessions items={recentItems} />}
        {query.trim() && groups.length + shellItems.length + recentItems.length === 0 ? (
          <div className="empty">
            <p>Nothing matches “{query}”.</p>
          </div>
        ) : sessions.length === 0 ? (
          !query.trim() && (
            <div className="empty">
              <Server size={28} />
              <p>No saved sessions yet.</p>
              <button className="btn primary" onClick={() => edit()}>
                New session
              </button>
              <button className="link-btn" onClick={() => useStore.setState({ importOpen: true })}>
                Import from SSH config
              </button>
            </div>
          )
        ) : (
          groups.map(({ folder, items }) => (
            <section key={folder}>
              {/* Sessions without a group need a heading only next to other lists. */}
              {(folder || groups.length > 1 || shellItems.length > 0 || recentItems.length > 0) && (
                <GroupHead
                  title={folder || "Saved"}
                  collapsed={Boolean(collapsed[folder])}
                  onToggle={() => setCollapsed((c) => ({ ...c, [folder]: !c[folder] }))}
                />
              )}
              {!collapsed[folder] &&
                items.map((s) => (
                  <div
                    key={s.id}
                    className="session"
                    role="button"
                    tabIndex={0}
                    title="Double-click to connect"
                    onDoubleClick={() => openSession(s)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && e.key === "Enter") openSession(s);
                    }}
                    onContextMenu={(e) =>
                      menu.open(e, [
                        { label: "Connect", icon: <Plug size={14} />, onClick: () => openSession(s) },
                        ...(s.split ? [{ label: "Connect in one pane", onClick: () => openSession(s, 1) }] : []),
                        ...splitItems((n) => openSession(s, n)),
                        { separator: true },
                        { label: "Edit…", icon: <Pencil size={14} />, onClick: () => edit(s) },
                        { label: "Duplicate", icon: <Copy size={14} />, onClick: () => void duplicate(s) },
                        { separator: true },
                        { label: "Delete…", icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(s) },
                      ])
                    }
                  >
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
                    <span className="session-actions">
                      <button className="icon-btn" title="Edit" aria-label={`Edit ${s.name}`} onClick={() => edit(s)}>
                        <Pencil size={14} />
                      </button>
                      <button className="icon-btn" title="Connect" aria-label={`Connect to ${s.name}`} onClick={() => openSession(s)}>
                        <Plug size={14} />
                      </button>
                    </span>
                  </div>
                ))}
            </section>
          ))
        )}
      </div>
      {menu.element}
    </div>
  );
}
