import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Bell, ChevronDown, Loader2, RotateCcw, Search, X } from "lucide-react";
import { askCloseGroup, reopenClosed } from "../lib/closing";
import { activateTab, focusedPane } from "../lib/connections";
import { restoreFocus } from "../lib/focus";
import { targetLabel } from "../lib/local";
import { units, unitStatus } from "../lib/split";
import { useStore, type Tab, type TabStatus } from "../lib/store";

export function StatusMark({ status }: { status: TabStatus }) {
  if (status === "connecting") return <Loader2 size={13} className="spin" aria-label="Connecting" />;
  return <span className={`status-dot ${status}`} aria-label={status} />;
}

/** Something happened in a tab that isn't on screen. */
export function ActivityMark({ panes }: { panes: Tab[] }) {
  if (panes.some((t) => t.activity === "bell")) return <Bell size={12} className="activity-bell" aria-label="Bell" />;
  if (panes.some((t) => t.activity)) return <span className="activity-dot" role="img" aria-label="New output" title="New output" />;
  return null;
}

const close = () => useStore.setState({ tabListOpen: false });

/** The button at the top right that lists every open tab. */
export function TabList() {
  const hasTabs = useStore((s) => s.tabs.length > 0 || s.closedTabs.length > 0);
  const open = useStore((s) => s.tabListOpen) && hasTabs;
  const anchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!anchor.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("blur", close);
      restoreFocus();
    };
  }, [open]);

  // Closing the last tab closes the list, so it isn't open again with the next one.
  useEffect(() => {
    if (!hasTabs) close();
  }, [hasTabs]);

  if (!hasTabs) return null;
  return (
    <div className="tab-list-anchor" ref={anchor}>
      <button
        className={`icon-btn${open ? " on" : ""}`}
        title="Open tabs"
        aria-label="Open tabs"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => useStore.setState({ tabListOpen: !open })}
      >
        <ChevronDown size={16} />
      </button>
      {open && <Popup />}
    </div>
  );
}

function Popup() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const closed = useStore((s) => s.closedTabs);
  const onNewTab = useStore((s) => s.newTab === "active");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);

  const all = units(tabs);
  const isCurrent = (group: string) => !onNewTab && tabs.some((t) => t.group === group && t.id === activeTabId);
  const text = query.trim().toLowerCase();
  const shown = all.filter(([tab]) => `${tab.title} ${targetLabel(tab.target)}`.toLowerCase().includes(text));

  // Starts on the current tab, and on the best match while searching.
  const [picked, setPicked] = useState(() => Math.max(0, all.findIndex(([tab]) => isCurrent(tab.group))));
  const index = Math.min(picked, shown.length - 1);

  useEffect(() => {
    list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function choose(i: number) {
    if (!shown[i]) return;
    close();
    activateTab(focusedPane(shown[i]));
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      if (shown.length > 0) setPicked((index + step + shown.length) % shown.length);
    } else if (e.key === "Enter") {
      if (e.target instanceof HTMLButtonElement) return; // it has its own click
      choose(index);
    } else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
  }

  return (
    <div className="tab-list" onKeyDown={onKeyDown}>
      <div className="search">
        <Search size={14} />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="tab-list-items"
          aria-activedescendant={shown[index] && `tab-list-${shown[index][0].group}`}
          aria-label="Search open tabs"
          placeholder={all.length > 0 ? `Search ${all.length} open ${all.length === 1 ? "tab" : "tabs"}` : "No open tabs"}
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(0);
          }}
        />
      </div>
      {/* Clicks leave the keyboard in the search box. */}
      <div className="tab-list-items" id="tab-list-items" role="listbox" aria-label="Open tabs" ref={list} onMouseDown={(e) => e.preventDefault()}>
        {shown.map((panes, i) => {
          const tab = panes[0];
          const current = isCurrent(tab.group);
          return (
            <div
              key={tab.group}
              id={`tab-list-${tab.group}`}
              role="option"
              aria-selected={current}
              className={`tab-list-item${i === index ? " active" : ""}`}
              onMouseMove={() => setPicked(i)}
              onClick={() => choose(i)}
            >
              <span className="tab-list-mark">
                <StatusMark status={unitStatus(panes)} />
              </span>
              <span className="session-text">
                <span className="session-name">{tab.title}</span>
                <span className="session-host">{targetLabel(tab.target)}</span>
              </span>
              {panes.length > 1 && (
                <span className="pane-count" title={`${panes.length} panes`}>
                  {panes.length}
                </span>
              )}
              <ActivityMark panes={panes} />
              <button
                className="icon-btn"
                tabIndex={-1}
                title="Close tab"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void askCloseGroup(tab.group);
                }}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
        {shown.length === 0 && all.length > 0 && <p className="tab-list-empty">No open tab matches.</p>}
      </div>
      {!text && closed.length > 0 && (
        <div className="tab-list-closed" onMouseDown={(e) => e.preventDefault()}>
          <h3>Recently closed</h3>
          {closed.slice(0, 5).map((tab, i) => (
            <button
              key={i}
              className="tab-list-item"
              title={`Reopen ${tab.title}`}
              onClick={() => {
                close();
                reopenClosed(i);
              }}
            >
              <RotateCcw size={13} className="faint" />
              <span className="session-text">
                <span className="session-name">{tab.title}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
