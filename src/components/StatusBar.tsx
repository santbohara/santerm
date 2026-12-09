import { useSyncExternalStore } from "react";
import { Keyboard } from "lucide-react";
import { targetLabel } from "../lib/local";
import logo from "../../branding/logo.svg";
import { useStore, type TabStatus } from "../lib/store";
import { toggleBroadcast } from "../lib/split";
import { fontSizeStore, focusTerminal } from "../lib/terminals";

const LABEL: Record<TabStatus, string> = {
  connecting: "Connecting",
  connected: "Connected",
  closed: "Disconnected",
  error: "Failed",
};

const LOCAL_LABEL: Record<TabStatus, string> = {
  connecting: "Starting",
  connected: "Running",
  closed: "Ended",
  error: "Failed",
};

export function StatusBar() {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const split = useStore((s) => (tab ? s.splits[tab.group] : undefined));
  const running = useStore((s) => s.transfers.filter((t) => t.state === "running").length);
  const fontSize = useSyncExternalStore(fontSizeStore.subscribe, fontSizeStore.get);

  return (
    <footer className="statusbar">
      <div className="status-brand">
        <img src={logo} alt="" width={16} height={16} draggable={false} />
        SanTerm
      </div>
      <div className="status-right">
        {tab && split && (
          <button
            className={`status-btn broadcast${split.broadcast ? " on" : ""}`}
            aria-pressed={split.broadcast}
            title="Send what you type to every pane of this tab"
            onClick={() => {
              toggleBroadcast(tab.group);
              focusTerminal(tab.id);
            }}
          >
            <Keyboard size={13} />
            {split.broadcast ? "Typing in all panes" : "Type in all panes"}
          </button>
        )}
        {running > 0 && (
          <span>
            {running} {running === 1 ? "transfer" : "transfers"} running
          </span>
        )}
        <div className="status-conn">
          {tab ? (
            <>
              <span className={`status-dot ${tab.status}`} />
              <span>{(tab.target.shell ? LOCAL_LABEL : LABEL)[tab.status]}</span>
              <span className="status-target faint">{targetLabel(tab.target)}</span>
            </>
          ) : (
            <span className="faint">No session open</span>
          )}
        </div>
        {tab?.status === "connected" && (
          <span title="Terminal size">
            {tab.cols}×{tab.rows}
          </span>
        )}
        <button className="status-btn" title="Text size. Click to reset." onClick={() => fontSizeStore.zoom(0)}>
          {fontSize}px
        </button>
      </div>
    </footer>
  );
}
