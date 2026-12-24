import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, Maximize2, Minimize2, X } from "lucide-react";
import { askCloseTab } from "../lib/closing";
import { activateTab, hasEnded, reconnectGroup, reconnectTab, stopRetrying } from "../lib/connections";
import { toast } from "../lib/dialogs";
import { errorText } from "../lib/format";
import { api } from "../lib/api";
import { shellName } from "../lib/local";
import { isMac } from "../lib/platform";
import { gridFor, toggleBroadcast, toggleZoom, units } from "../lib/split";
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
  programWantsMouse,
  refit,
  selectAll,
  terminalText,
} from "../lib/terminals";
import { paletteStyle } from "../lib/theme";
import { useContextMenu } from "./ContextMenu";

export function TerminalStack() {
  const tabs = useStore((s) => s.tabs);
  return (
    <div className="term-stack">
      {units(tabs).map((panes) => (
        <TerminalUnit key={panes[0].group} panes={panes} />
      ))}
    </div>
  );
}

/** One tab: a single terminal, or a grid of panes. */
function TerminalUnit({ panes }: { panes: Tab[] }) {
  const group = panes[0].group;
  const activeTabId = useStore((s) => s.activeTabId);
  const state = useStore((s) => s.splits[group]);
  const split = panes.length > 1;
  const visible = panes.some((t) => t.id === activeTabId);
  const zoomed = split ? state?.zoomed : undefined;
  const [cols, rows] = gridFor(panes.length);
  // With an odd number of panes the last one takes the leftover room.
  const lastSpan = cols * rows - panes.length + 1;

  return (
    <div
      className={`term-unit${visible ? " active" : ""}${split ? " split" : ""}${split && state?.broadcast ? " broadcasting" : ""}`}
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
    >
      {panes.map((tab, i) => (
        <TerminalPane
          key={tab.id}
          tab={tab}
          number={split ? i + 1 : undefined}
          visible={visible && (!zoomed || zoomed === tab.id)}
          focused={tab.id === activeTabId}
          zoomed={zoomed === tab.id}
          span={i === panes.length - 1 ? lastSpan : 1}
        />
      ))}
    </div>
  );
}

async function saveOutput(tab: Tab) {
  const time = new Date().toLocaleString("sv").replace(/:/g, ".");
  const name = `${tab.title.replace(/[^\p{L}\p{N}@._ -]/gu, "-")} ${time}.txt`;
  try {
    if (await api.terminal.saveText(name, terminalText(tab.id))) toast("success", "Output saved.");
  } catch (e) {
    toast("error", `Couldn't save the output. ${errorText(e)}`);
  }
}

interface PaneProps {
  tab: Tab;
  /** Set for a pane of a split tab. */
  number?: number;
  visible: boolean;
  focused: boolean;
  zoomed: boolean;
  span: number;
}

function TerminalPane({ tab, number, visible, focused, zoomed, span }: PaneProps) {
  const pane = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const menu = useContextMenu();
  const searching = useStore((s) => s.searchOpenFor === tab.id);
  const broadcast = useStore((s) => Boolean(s.splits[tab.group]?.broadcast));
  const endedPanes = useStore((s) => s.tabs.filter((t) => t.group === tab.group && hasEnded(t)).length);
  const theme = useStore((s) => s.theme);
  const split = number !== undefined;

  useLayoutEffect(() => {
    attachTerminal(tab.id, mount.current!);
  }, [tab.id]);

  useEffect(() => {
    const observer = new ResizeObserver(() => refit(tab.id));
    observer.observe(mount.current!);
    return () => observer.disconnect();
  }, [tab.id]);

  useEffect(() => {
    if (visible) refit(tab.id);
  }, [visible, split, tab.id]);

  useEffect(() => {
    // Leave the keyboard alone if it's already in this pane, say in its search box.
    if (visible && focused && !pane.current!.contains(document.activeElement)) focusTerminal(tab.id);
  }, [visible, focused, split, tab.id]);

  /** A click anywhere in a pane makes it the current one. */
  function claim() {
    if (!focused) activateTab(tab.id, false);
  }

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
      className={`term-pane${visible ? " visible" : ""}${focused ? " focused" : ""}${zoomed ? " zoomed" : ""}`}
      // A session with its own palette: everything in its pane matches that, not the window.
      style={{ ...(tab.palette && paletteStyle(tab.palette, theme)), ...(span > 1 && { gridColumn: `span ${span}` }) }}
      ref={pane}
      onMouseDownCapture={claim}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement;
        // The find box keeps the system's own menu.
        if (target.closest("input")) return;
        // The menu hands focus back to whatever had it, so make that this terminal.
        focusTerminal(tab.id);
        // Right-click pastes, unless set to open the menu. Shift+right-click and the menu key always open it.
        const pastes = useStore.getState().settings.rightClick === "paste";
        if (pastes && e.button === 2 && !e.shiftKey && tab.status === "connected" && target.closest(".term-mount")) {
          e.preventDefault();
          // A program that asked for the mouse has been sent the click already.
          if (!programWantsMouse(tab.id)) void pasteInto(tab.id);
          return;
        }
        menu.open(e, [
          { label: "Copy", hint: copyHint, disabled: !hasSelection(tab.id), onClick: () => void copySelection(tab.id) },
          { label: "Paste", hint: pasteHint, onClick: () => void pasteInto(tab.id) },
          { separator: true },
          { label: "Select all", onClick: () => selectAll(tab.id) },
          { label: "Find…", hint: isMac ? "⌘F" : "Ctrl+Shift+F", onClick: () => useStore.setState({ searchOpenFor: tab.id }) },
          { label: "Save output…", onClick: () => void saveOutput(tab) },
          { label: "Clear", onClick: () => clearTerminal(tab.id) },
          ...(split
            ? [
                { separator: true },
                { label: zoomed ? "Show all panes" : "Enlarge pane", onClick: () => toggleZoom(tab.group, tab.id) },
                {
                  label: broadcast ? "Stop typing in all panes" : "Type in all panes",
                  onClick: () => {
                    toggleBroadcast(tab.group);
                    focusTerminal(tab.id);
                  },
                },
                { label: "Reconnect all", disabled: endedPanes === 0, onClick: () => reconnectGroup(tab.group) },
                { label: "Close pane", onClick: () => void askCloseTab(tab.id) },
              ]
            : []),
        ]);
      }}
    >
      {split && (
        <header
          className="pane-head"
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest("button")) toggleZoom(tab.group, tab.id);
          }}
        >
          {tab.status === "connecting" ? <Loader2 size={11} className="spin" /> : <span className={`status-dot ${tab.status}`} />}
          <span className="pane-title">
            {tab.title} <span className="pane-number">{number}</span>
          </span>
          <button
            className="icon-btn"
            title={zoomed ? "Show all panes" : "Enlarge pane"}
            aria-label={zoomed ? "Show all panes" : `Enlarge pane ${number}`}
            onClick={() => toggleZoom(tab.group, tab.id)}
          >
            {zoomed ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button className="icon-btn" title="Close pane" aria-label={`Close pane ${number}`} onClick={() => void askCloseTab(tab.id)}>
            <X size={13} />
          </button>
        </header>
      )}
      <div className="pane-body">
        <div className="term-mount" ref={mount} />

        {searching && <SearchBar id={tab.id} />}

        {tab.status === "connecting" && !tab.retry && (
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

        {(tab.status === "closed" || (tab.status === "connecting" && tab.retry)) && (
          <div className="banner" role="status">
            <span>{tab.status === "connecting" ? "Connection lost. Reconnecting…" : (tab.message ?? "Session ended.")}</span>
            <div className="row">
              {tab.retry && (
                <button className="btn small" onClick={() => stopRetrying(tab.group)}>
                  Stop trying
                </button>
              )}
              {tab.status === "closed" && (
                <button className="btn small primary" onClick={() => reconnectTab(tab.id)}>
                  {tab.retry ? "Try now" : <>Reconnect <kbd>R</kbd></>}
                </button>
              )}
              <button className="btn small" onClick={() => void askCloseTab(tab.id)}>
                Close {!tab.retry && <kbd>Enter</kbd>}
              </button>
            </div>
          </div>
        )}
      </div>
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
    <div
      className="searchbar"
      role="search"
      // Its buttons leave the keyboard in the box, so Enter finds the next match.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
      }}
    >
      <input
        autoFocus
        aria-label="Find in terminal"
        placeholder="Find"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") find(e.shiftKey);
          else if (e.key === "Escape") {
            e.preventDefault(); // or the terminal gets it too
            close();
          }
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
