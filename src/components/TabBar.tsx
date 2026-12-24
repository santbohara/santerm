import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, Plus, X } from "lucide-react";
import { askCloseGroup, askCloseOthers, reopenClosed } from "../lib/closing";
import {
  activateTab,
  closeNewTab,
  duplicateTab,
  focusedPane,
  hasEnded,
  openNewTab,
  placeTab,
  reconnectGroup,
  reconnectTab,
  renameTab,
  splitTab,
} from "../lib/connections";
import { targetLabel } from "../lib/local";
import { isMac } from "../lib/platform";
import { units, unitStatus } from "../lib/split";
import { useStore } from "../lib/store";
import { paletteStyle } from "../lib/theme";
import { useContextMenu } from "./ContextMenu";
import { splitItems } from "./splitMenu";
import { ActivityMark, StatusMark, TabList } from "./TabList";
import { WindowControls } from "./WindowControls";

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const hasClosed = useStore((s) => s.closedTabs.length > 0);
  const newTab = useStore((s) => s.newTab);
  const theme = useStore((s) => s.theme);
  const menu = useContextMenu();
  const strip = useRef<HTMLDivElement>(null);

  // Tabs shrink to share the bar. Once they are as narrow as they go and still
  // don't fit, the strip scrolls and gets an arrow on each side.
  const [overflowing, setOverflowing] = useState(false);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(true);
  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const hidden = el.scrollWidth - el.clientWidth;
    setOverflowing(hidden > 1);
    setAtStart(el.scrollLeft <= 1);
    setAtEnd(el.scrollLeft >= hidden - 1);
  }, []);

  const showActive = useCallback(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  useLayoutEffect(measure, [measure, tabs, newTab, overflowing]);

  // Keep the active tab in view when there are more tabs than room.
  const order = units(tabs).map((u) => u[0].group).join();
  useEffect(showActive, [showActive, activeTabId, order, newTab, overflowing]);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      showActive();
      measure();
    });
    observer.observe(strip.current!);
    return () => observer.disconnect();
  }, [measure, showActive]);

  /** A mouse wheel only turns up and down, so turn that sideways. */
  function wheel(e: WheelEvent) {
    // With Shift held, the webview already scrolls sideways.
    if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) strip.current!.scrollLeft += e.deltaY;
  }

  // Drag a tab along the bar to move it. Done with pointer events, because the
  // window's own drag and drop is taken by file uploads.
  const [dragging, setDragging] = useState<string | null>(null);
  function startDrag(e: PointerEvent, group: string) {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const startX = e.clientX;
    let moving = false;
    const move = (ev: globalThis.PointerEvent) => {
      if (!moving && Math.abs(ev.clientX - startX) < 6) return;
      if (!moving) {
        moving = true;
        setDragging(group);
      }
      // Its place is after every other tab whose middle the pointer has passed.
      const others = [...strip.current!.querySelectorAll<HTMLElement>("[data-group]")].filter((el) => el.dataset.group !== group);
      const passed = others.filter((el) => {
        const box = el.getBoundingClientRect();
        return box.left + box.width / 2 < ev.clientX;
      });
      placeTab(group, passed.length);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragging(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  const page = (direction: -1 | 1) => strip.current!.scrollBy({ left: direction * strip.current!.clientWidth * 0.8 });

  return (
    // The bar doubles as the window's title bar: empty space drags the window
    // and double-click maximises it (Tauri only reacts when the click lands on
    // the element carrying the attribute, so tabs and buttons stay clickable).
    <div className={`tabbar${isMac ? " mac" : ""}`} data-tauri-drag-region>
      {overflowing && (
        <button className="icon-btn tab-scroll" title="Scroll tabs left" aria-label="Scroll tabs left" disabled={atStart} onClick={() => page(-1)}>
          <ChevronLeft size={16} />
        </button>
      )}
      <div className="tabs" role="tablist" ref={strip} onScroll={measure} onWheel={wheel}>
        {units(tabs).map((panes) => {
          const tab = panes[0];
          const split = panes.length > 1;
          const selected = newTab !== "active" && panes.some((t) => t.id === activeTabId);
          const status = unitStatus(panes);
          const ended = panes.some(hasEnded);
          const select = () => activateTab(focusedPane(panes));
          const close = () => void askCloseGroup(tab.group);
          return (
            <div
              key={tab.group}
              role="tab"
              aria-selected={selected}
              tabIndex={0}
              className={`tab${dragging === tab.group ? " dragging" : ""}`}
              data-group={tab.group}
              onPointerDown={(e) => startDrag(e, tab.group)}
              onDoubleClick={(e) => {
                if (!(e.target as Element).closest("button")) void renameTab(tab.group);
              }}
              // On screen, it takes the colours of its terminal.
              style={selected && tab.palette ? paletteStyle(tab.palette, theme) : undefined}
              title={targetLabel(tab.target)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) close();
              }}
              onClick={select}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) select();
              }}
              onContextMenu={(e) =>
                menu.open(e, [
                  split
                    ? { label: "Reconnect all", disabled: !ended, onClick: () => reconnectGroup(tab.group) }
                    : { label: "Reconnect", disabled: !ended, onClick: () => reconnectTab(tab.id) },
                  { label: "Rename…", onClick: () => void renameTab(tab.group) },
                  { label: "Duplicate", onClick: () => void duplicateTab(tab.group) },
                  {
                    label: "Save session…",
                    disabled: Boolean(tab.target.profileId),
                    onClick: () => useStore.setState({ sessionEditor: { tabId: tab.id } }),
                  },
                  { separator: true },
                  ...splitItems((n) => splitTab(focusedPane(panes), n), panes.length, status === "connecting"),
                  { separator: true },
                  { label: "Close", onClick: close },
                  {
                    label: "Close other tabs",
                    disabled: panes.length === tabs.length,
                    onClick: () => void askCloseOthers(tab.group),
                  },
                  { label: "Reopen closed tab", disabled: !hasClosed, onClick: () => reopenClosed() },
                ])
              }
            >
              {tab.color && <span className="tab-color" style={{ background: tab.color }} />}
              <StatusMark status={status} />
              <span className="tab-title">{tab.title}</span>
              <ActivityMark panes={panes} />
              {split && (
                <span className="pane-count" title={`${panes.length} panes`}>
                  {panes.length}
                </span>
              )}
              <button
                className="tab-close"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  close();
                }}
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
        {newTab !== "closed" && (
          <div
            role="tab"
            aria-selected={newTab === "active"}
            tabIndex={0}
            className="tab new-tab"
            title="New tab"
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) closeNewTab();
            }}
            onClick={openNewTab}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) openNewTab();
            }}
          >
            <LayoutGrid size={13} className="new-tab-icon" />
            <span className="tab-title">New tab</span>
            <button
              className="tab-close"
              aria-label="Close New tab"
              onClick={(e) => {
                e.stopPropagation();
                closeNewTab();
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>
      {overflowing && (
        <button className="icon-btn tab-scroll" title="Scroll tabs right" aria-label="Scroll tabs right" disabled={atEnd} onClick={() => page(1)}>
          <ChevronRight size={16} />
        </button>
      )}
      <button className="icon-btn tab-add" title="New tab" aria-label="New tab" onClick={openNewTab}>
        <Plus size={16} />
      </button>
      <div className="drag-fill" data-tauri-drag-region />
      <TabList />
      {!isMac && <WindowControls />}
      {menu.element}
    </div>
  );
}
