import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

// The window has no native frame on Windows and Linux, so the tab row carries
// the minimise / maximise / close buttons. macOS keeps its own traffic lights.

const ignore = () => {};

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const sync = () =>
      void win
        .isMaximized()
        .then((m) => !cancelled && setMaximized(Boolean(m)))
        .catch(ignore);
    sync();
    void win
      .onResized(sync)
      .then((fn) => (cancelled ? fn() : (unlisten = fn)))
      .catch(ignore);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const win = () => getCurrentWindow();

  return (
    <div className="win-controls">
      <button className="win-btn" aria-label="Minimize" title="Minimize" onClick={() => void win().minimize().catch(ignore)}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1 5h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none" />
        </svg>
      </button>
      <button
        className="win-btn"
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => void win().toggleMaximize().catch(ignore)}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M3 3V1.6C3 1.3 3.3 1 3.6 1h4.8c.3 0 .6.3.6.6v4.8c0 .3-.3.6-.6.6H7M1.6 3h4.8c.3 0 .6.3.6.6v4.8c0 .3-.3.6-.6.6H1.6c-.3 0-.6-.3-.6-.6V3.6c0-.3.3-.6.6-.6z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" fill="none" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1" y="1" width="8" height="8" rx="1.3" stroke="currentColor" strokeWidth="1.2" fill="none" />
          </svg>
        )}
      </button>
      <button className="win-btn close" aria-label="Close window" title="Close" onClick={() => void win().close().catch(ignore)}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none" />
        </svg>
      </button>
    </div>
  );
}
