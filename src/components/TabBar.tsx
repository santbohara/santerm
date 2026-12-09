import { useEffect, useRef } from "react";
import { Loader2, LockKeyhole, Plus, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { activateTab, closeTab, openConnection, reconnectTab } from "../lib/connections";
import { targetLabel } from "../lib/local";
import { isMac } from "../lib/platform";
import { useStore, type Tab } from "../lib/store";
import { lockNow } from "../lib/vault";
import { useContextMenu } from "./ContextMenu";
import { ThemeSwitch } from "./ThemeSwitch";
import { WindowControls } from "./WindowControls";

function StatusMark({ status }: { status: Tab["status"] }) {
  if (status === "connecting") return <Loader2 size={13} className="spin" aria-label="Connecting" />;
  return <span className={`status-dot ${status}`} aria-label={status} />;
}

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const vault = useStore((s) => s.vault);
  const menu = useContextMenu();
  const strip = useRef<HTMLDivElement>(null);

  // Keep the active tab in view when there are more tabs than room.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  return (
    // The bar doubles as the window's title bar: empty space drags the window
    // and double-click maximises it (Tauri only reacts when the click lands on
    // the element carrying the attribute, so tabs and buttons stay clickable).
    <div className={`tabbar${isMac ? " mac" : ""}`} data-tauri-drag-region>
      <div className="tabs" role="tablist" ref={strip}>
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeTabId}
            tabIndex={0}
            className="tab"
            style={tab.color ? { ["--tab-color" as string]: tab.color } : undefined}
            title={targetLabel(tab.target)}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) closeTab(tab.id);
            }}
            onClick={() => activateTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") activateTab(tab.id);
            }}
            onContextMenu={(e) =>
              menu.open(e, [
                {
                  label: "Reconnect",
                  disabled: tab.status === "connecting" || tab.status === "connected",
                  onClick: () => reconnectTab(tab.id),
                },
                {
                  label: "Duplicate",
                  onClick: () => openConnection(tab.target, tab.title, tab.color),
                },
                { separator: true },
                { label: "Close", onClick: () => closeTab(tab.id) },
                {
                  label: "Close other tabs",
                  disabled: tabs.length < 2,
                  onClick: () => tabs.filter((t) => t.id !== tab.id).forEach((t) => closeTab(t.id)),
                },
              ])
            }
          >
            <StatusMark status={tab.status} />
            <span className="tab-title">{tab.title}</span>
            <button
              className="tab-close"
              aria-label={`Close ${tab.title}`}
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="icon-btn tab-add"
        title="New session"
        aria-label="New session"
        onClick={() => useStore.setState({ sessionEditor: {} })}
      >
        <Plus size={16} />
      </button>
      <div className="drag-fill" data-tauri-drag-region />
      {vault?.mode === "password" && vault.state === "ready" && (
        <button className="icon-btn tab-tool" title="Lock SanTerm" aria-label="Lock SanTerm" onClick={() => void lockNow()}>
          <LockKeyhole size={16} />
        </button>
      )}
      <button
        className={`icon-btn tab-tool${vault?.state === "memory" ? " warn" : ""}`}
        title={vault?.state === "memory" ? "Nothing is being saved. Click to protect your data." : "Security"}
        aria-label="Security"
        onClick={() => useStore.setState({ securityOpen: true })}
      >
        {vault?.state === "memory" ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
      </button>
      <ThemeSwitch />
      {!isMac && <WindowControls />}
      {menu.element}
    </div>
  );
}
