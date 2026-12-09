import { useSyncExternalStore } from "react";
import { targetLabel } from "../lib/local";
import { useStore, type TabStatus } from "../lib/store";
import { fontSizeStore } from "../lib/terminals";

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
  const running = useStore((s) => s.transfers.filter((t) => t.state === "running").length);
  const fontSize = useSyncExternalStore(fontSizeStore.subscribe, fontSizeStore.get);

  return (
    <footer className="statusbar">
      <div className="status-left">
        {tab ? (
          <>
            <span className={`status-dot ${tab.status}`} />
            <span>{(tab.target.shell ? LOCAL_LABEL : LABEL)[tab.status]}</span>
            <span className="faint">{targetLabel(tab.target)}</span>
          </>
        ) : (
          <span className="faint">No session open</span>
        )}
      </div>
      <div className="status-right">
        {running > 0 && (
          <span>
            {running} {running === 1 ? "transfer" : "transfers"} running
          </span>
        )}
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
