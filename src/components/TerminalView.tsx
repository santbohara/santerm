import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { closeTab, reconnectTab } from "../lib/connections";
import { shellName } from "../lib/local";
import { isMac } from "../lib/platform";
import { useStore, type Tab } from "../lib/store";
import {
  attachTerminal,
  clearSearch,
  clearTerminal,
  copySelection,
  findInTerminal,
  focusTerminal,
  fontSizeStore,
  hasSelection,
  pasteInto,
  refit,
  selectAll,
} from "../lib/terminals";
import { useContextMenu } from "./ContextMenu";

export function TerminalStack() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  return (
    <div className="term-stack">
      {tabs.map((tab) => (
        <TerminalPane key={tab.id} tab={tab} active={tab.id === activeTabId} />
      ))}
    </div>
  );
}

function TerminalPane({ tab, active }: { tab: Tab; active: boolean }) {
  const pane = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const menu = useContextMenu();
  const searching = useStore((s) => s.searchOpenFor === tab.id);

  useLayoutEffect(() => {
    attachTerminal(tab.id, mount.current!);
  }, [tab.id]);

  useEffect(() => {
    const observer = new ResizeObserver(() => refit(tab.id));
    observer.observe(mount.current!);
    return () => observer.disconnect();
  }, [tab.id]);

  useEffect(() => {
    if (!active) return;
    refit(tab.id);
    focusTerminal(tab.id);
  }, [active, tab.id]);

  // Ctrl/Cmd + scroll wheel zooms the text. Needs a non-passive listener.
  useEffect(() => {
    const el = pane.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      fontSizeStore.zoom(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const copyHint = isMac ? "⌘C" : "Ctrl+Shift+C";
  const pasteHint = isMac ? "⌘V" : "Ctrl+Shift+V";

  return (
    <div
      className={`term-pane${active ? " active" : ""}`}
      ref={pane}
      onContextMenu={(e) =>
        menu.open(e, [
          { label: "Copy", hint: copyHint, disabled: !hasSelection(tab.id), onClick: () => void copySelection(tab.id) },
          { label: "Paste", hint: pasteHint, onClick: () => void pasteInto(tab.id) },
          { separator: true },
          { label: "Select all", onClick: () => selectAll(tab.id) },
          { label: "Find…", hint: isMac ? "⌘F" : "Ctrl+Shift+F", onClick: () => useStore.setState({ searchOpenFor: tab.id }) },
          { label: "Clear", onClick: () => clearTerminal(tab.id) },
        ])
      }
    >
      <div className="term-mount" ref={mount} />

      {searching && <SearchBar id={tab.id} />}

      {tab.status === "connecting" && (
        <div className="pane-state">
          <Loader2 size={22} className="spin" />
          {tab.target.shell ? (
            <p>
              Starting <strong>{shellName(tab.target.shell)}</strong>…
            </p>
          ) : (
            <p>
              Connecting to <strong>{tab.target.username}@{tab.target.host}</strong>…
            </p>
          )}
        </div>
      )}

      {tab.status === "error" && (
        <div className="pane-state">
          <AlertTriangle size={24} className="warn-ico" />
          <h3>{tab.target.shell ? "Couldn't start the terminal" : "Couldn't connect"}</h3>
          <p className="muted">{tab.message}</p>
          <div className="row center">
            <button className="btn primary" onClick={() => reconnectTab(tab.id)}>
              Try again
            </button>
            {tab.target.profileId && (
              <button
                className="btn"
                onClick={() => {
                  const session = useStore.getState().sessions.find((s) => s.id === tab.target.profileId);
                  if (session) useStore.setState({ sessionEditor: { session } });
                }}
              >
                Edit session
              </button>
            )}
          </div>
          <p className="key-hint">
            Press <kbd>R</kbd> to try again, <kbd>Enter</kbd> to close this tab.
          </p>
        </div>
      )}

      {tab.status === "closed" && (
        <div className="banner" role="status">
          <span>{tab.message ?? "Session ended."}</span>
          <div className="row">
            <button className="btn small primary" onClick={() => reconnectTab(tab.id)}>
              Reconnect <kbd>R</kbd>
            </button>
            <button className="btn small" onClick={() => closeTab(tab.id)}>
              Close <kbd>Enter</kbd>
            </button>
          </div>
        </div>
      )}
      {menu.element}
    </div>
  );
}

function SearchBar({ id }: { id: string }) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);

  const find = (backwards = false) => findInTerminal(id, query, { caseSensitive, regex }, backwards);
  const close = () => {
    clearSearch(id);
    useStore.setState({ searchOpenFor: null });
    focusTerminal(id);
  };

  useEffect(() => {
    find(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, caseSensitive, regex]);

  return (
    <div className="searchbar" role="search">
      <input
        autoFocus
        aria-label="Find in terminal"
        placeholder="Find"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") find(e.shiftKey);
          else if (e.key === "Escape") close();
        }}
      />
      <button
        className={`icon-btn text${caseSensitive ? " on" : ""}`}
        title="Match case"
        aria-label="Match case"
        aria-pressed={caseSensitive}
        onClick={() => setCaseSensitive((v) => !v)}
      >
        Aa
      </button>
      <button
        className={`icon-btn text mono${regex ? " on" : ""}`}
        title="Regular expression"
        aria-label="Regular expression"
        aria-pressed={regex}
        onClick={() => setRegex((v) => !v)}
      >
        .*
      </button>
      <button className="icon-btn" title="Previous match" aria-label="Previous match" onClick={() => find(true)}>
        <ChevronUp size={16} />
      </button>
      <button className="icon-btn" title="Next match" aria-label="Next match" onClick={() => find(false)}>
        <ChevronDown size={16} />
      </button>
      <button className="icon-btn" title="Close" aria-label="Close search" onClick={close}>
        <X size={15} />
      </button>
    </div>
  );
}
