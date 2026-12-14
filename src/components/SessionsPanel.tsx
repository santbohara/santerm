import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Copy, Loader2, Pencil, Play, Plug, Plus, RotateCw, Save, Search, Server, SquareTerminal, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import {
  activateTab,
  closeGroup,
  focusedPane,
  hasEnded,
  openRecent,
  openSession,
  openShell,
  reconnectGroup,
  reconnectTab,
  splitTab,
} from "../lib/connections";
import { confirmAction, toast } from "../lib/dialogs";
import { errorText, timeAgo } from "../lib/format";
import { shellName, targetLabel } from "../lib/local";
import { clearRecents, forgetRecent, saveRecent, useVisibleRecents } from "../lib/recents";
import { units, unitStatus } from "../lib/split";
import { useStore, type Tab } from "../lib/store";
import { focusTerminal } from "../lib/terminals";
import type { LocalShell, Recent, SessionView } from "../lib/types";
import { useContextMenu } from "./ContextMenu";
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
    useStore.setState((s) => ({ sessions: s.sessions.filter((x) => x.id !== session.id) }));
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

const saveTab = (tab: Tab) => useStore.setState({ sessionEditor: { tabId: tab.id } });

/** The shells installed on this computer. */
function ThisComputer({ shells }: { shells: LocalShell[] }) {
  const [collapsed, setCollapsed] = useState(false);
  const menu = useContextMenu();
  const saveShell = (shell: LocalShell) => useStore.setState({ sessionEditor: { shell: shell.id } });

  return (
    <section aria-label="This computer">
      <button className="group-head" aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)}>
        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        This computer
        <span className="count">{shells.length}</span>
      </button>
      {!collapsed &&
        shells.map((s) => (
          <div
            key={s.id}
            className="session"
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

/** Sessions that are open right now, with a Save button for the ones that aren't saved yet. */
function OpenSessions({ open }: { open: Tab[][] }) {
  const activeTabId = useStore((s) => s.activeTabId);
  const menu = useContextMenu();

  return (
    <section aria-label="Open sessions">
      <div className="section-label">
        Open now <span className="count">{open.length}</span>
      </div>
      {open.map((panes) => {
        const tab = panes[0];
        const split = panes.length > 1;
        const saved = Boolean(tab.target.profileId);
        const status = unitStatus(panes);
        const ended = panes.some(hasEnded);
        const select = () => activateTab(focusedPane(panes));
        const label = targetLabel(tab.target);
        return (
          <div
            key={tab.group}
            className={`session open${panes.some((t) => t.id === activeTabId) ? " on" : ""}`}
            role="button"
            tabIndex={0}
            title={saved ? undefined : "Not saved yet"}
            onClick={select}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                select();
              }
            }}
            onContextMenu={(e) =>
              menu.open(e, [
                { label: "Switch to tab", onClick: select },
                { label: "Save session…", icon: <Save size={14} />, disabled: saved, onClick: () => saveTab(tab) },
                { separator: true },
                ...splitItems((n) => splitTab(focusedPane(panes), n), panes.length, status === "connecting"),
                { separator: true },
                {
                  label: split ? "Reconnect all" : "Reconnect",
                  icon: <RotateCw size={14} />,
                  disabled: !ended,
                  onClick: () => (split ? reconnectGroup(tab.group) : reconnectTab(tab.id)),
                },
                { label: "Close", icon: <X size={14} />, onClick: () => closeGroup(tab.group) },
              ])
            }
          >
            <span className="open-status">
              {status === "connecting" ? (
                <Loader2 size={11} className="spin" aria-label="Connecting" />
              ) : (
                <span className={`status-dot ${status}`} aria-label={status} />
              )}
            </span>
            <span className="session-text">
              <span className="session-name">{tab.title}</span>
              <span className="session-host">
                {/* A quick-connect tab is titled by its address, so say what it is instead of repeating it. */}
                {!saved && tab.title === label ? "Not saved" : label}
              </span>
            </span>
            {split && (
              <span className="pane-count" title={`${panes.length} panes`}>
                {panes.length}
              </span>
            )}
            <span className="session-actions always">
              {!saved && (
                <button
                  className="icon-btn"
                  title="Save this session"
                  aria-label={`Save ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    saveTab(tab);
                  }}
                >
                  <Save size={14} />
                </button>
              )}
              <button
                className="icon-btn"
                title="Close tab"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeGroup(tab.group);
                }}
              >
                <X size={14} />
              </button>
            </span>
          </div>
        );
      })}
      {menu.element}
    </section>
  );
}

const MAX_RECENT_SHOWN = 8;

/** Servers connected to before but never saved. Kept across restarts. */
function RecentSessions({ items }: { items: Recent[] }) {
  const [showAll, setShowAll] = useState(false);
  const menu = useContextMenu();
  const shown = showAll ? items : items.slice(0, MAX_RECENT_SHOWN);

  return (
    <section aria-label="Recent connections">
      <div className="section-label">
        Recent <span className="count">{items.length}</span>
        <button className="link-btn" onClick={() => void clearRecents()}>
          Clear
        </button>
      </div>
      {shown.map((r) => (
        <div
          key={r.id}
          className="session recent"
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
          <span className="session-actions always">
            <button className="icon-btn" title="Save this session" aria-label={`Save ${r.id}`} onClick={() => saveRecent(r)}>
              <Save size={14} />
            </button>
            <button className="icon-btn" title="Connect" aria-label={`Connect to ${r.id}`} onClick={() => openRecent(r)}>
              <Plug size={14} />
            </button>
            <button className="icon-btn reveal" title="Remove from recent" aria-label={`Remove ${r.id} from recent`} onClick={() => void forgetRecent(r.id)}>
              <X size={14} />
            </button>
          </span>
        </div>
      ))}
      {items.length > MAX_RECENT_SHOWN && (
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
  const tabs = useStore((s) => s.tabs);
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

  const openTabs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return units(tabs).filter(
      ([t]) => !q || [t.title, t.target.host, t.target.username].some((v) => v.toLowerCase().includes(q)),
    );
  }, [tabs, query]);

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
      <div className="panel-head">
        <h2>Sessions</h2>
        <button className="icon-btn" title="New session" aria-label="New session" onClick={() => edit()}>
          <Plus size={16} />
        </button>
      </div>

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
            if (e.key === "Escape") leaveSearch();
          }}
        />
      </div>

      <div className="panel-scroll">
        {shellItems.length > 0 && <ThisComputer shells={shellItems} />}
        {openTabs.length > 0 && <OpenSessions open={openTabs} />}
        {recentItems.length > 0 && <RecentSessions items={recentItems} />}
        {(shellItems.length > 0 || openTabs.length > 0 || recentItems.length > 0) && groups.length > 0 && (
          <div className="section-label">
            Saved <span className="count">{sessions.length}</span>
          </div>
        )}
        {query.trim() && groups.length + shellItems.length + openTabs.length + recentItems.length === 0 ? (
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
            </div>
          )
        ) : (
          groups.map(({ folder, items }) => (
            <section key={folder}>
              {folder && (
                <button
                  className="group-head"
                  aria-expanded={!collapsed[folder]}
                  onClick={() => setCollapsed((c) => ({ ...c, [folder]: !c[folder] }))}
                >
                  {collapsed[folder] ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  {folder}
                  <span className="count">{items.length}</span>
                </button>
              )}
              {!collapsed[folder] &&
                items.map((s) => (
                  <div
                    key={s.id}
                    className="session"
                    role="button"
                    tabIndex={0}
                    onDoubleClick={() => openSession(s)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") openSession(s);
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
