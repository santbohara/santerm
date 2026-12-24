import { useEffect, useLayoutEffect, useState, type PointerEvent, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { Upload } from "lucide-react";
import { api } from "./lib/api";
import { closeNewTab, cycleTab, gotoTab, hasEnded, moveTab, openNewTab, reconnectTab } from "./lib/connections";
import { watchActivity } from "./lib/activity";
import { askCloseTab, guardWindowClose, reopenClosed } from "./lib/closing";
import { handleTransfer, uploadPaths } from "./lib/explorer";
import { keepTerminalFocused, restoreFocus } from "./lib/focus";
import { loadLocalShells } from "./lib/local";
import { rememberTabs } from "./lib/restore";
import { appShortcut, endedSessionAction } from "./lib/shortcuts";
import { choosePanel, patchTab, persist, systemTheme, useStore, type Panel } from "./lib/store";
import { applySettings, focusTerminal, fontSizeStore, onTerminalSize, runsFullScreen } from "./lib/terminals";
import { applyWindowColors } from "./lib/theme";
import { roundCorners } from "./lib/window";
import { initVault, isOpen, lockNow } from "./lib/vault";
import { Dialogs } from "./components/Dialogs";
import { FilesPanel } from "./components/FilesPanel";
import { ImportDialog } from "./components/ImportDialog";
import { LockScreen } from "./components/LockScreen";
import { Rail } from "./components/Rail";
import { SessionDialog } from "./components/SessionDialog";
import { SessionsPanel } from "./components/SessionsPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShortcutsPanel } from "./components/ShortcutsPanel";
import { SnippetDialog } from "./components/SnippetDialog";
import { SnippetsPanel } from "./components/SnippetsPanel";
import { StatusBar } from "./components/StatusBar";
import { TabBar } from "./components/TabBar";
import { TerminalStack } from "./components/TerminalView";
import { Toasts } from "./components/Toasts";
import { Welcome } from "./components/Welcome";

const PANELS: Record<Panel, ReactNode> = {
  sessions: <SessionsPanel />,
  files: <FilesPanel />,
  snippets: <SnippetsPanel />,
  shortcuts: <ShortcutsPanel />,
  settings: <SettingsPanel />,
};

export function App() {
  const hasTabs = useStore((s) => s.tabs.length > 0);
  const newTab = useStore((s) => s.newTab);
  const panel = useStore((s) => s.panel);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const sidebarWidth = useStore((s) => s.sidebarWidth);
  const theme = useStore((s) => s.theme);
  const settings = useStore((s) => s.settings);
  const editing = useStore((s) => s.sessionEditor !== null);
  const editingSnippet = useStore((s) => s.snippetEditor !== null);
  const importing = useStore((s) => s.importOpen);
  const vault = useStore((s) => s.vault);
  const autoLock = useStore((s) => s.autoLockMinutes);
  const open = isOpen(vault);
  const [dropping, setDropping] = useState(false);

  // Saved sessions and recent connections load once the vault is open (see lib/vault.ts).
  useEffect(() => initVault(), []);
  useEffect(() => loadLocalShells(), []);

  // Lock after a stretch of no keys or clicks, if the user asked for it.
  useEffect(() => {
    if (!autoLock || vault?.mode !== "password" || vault.state !== "ready") return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void lockNow(), autoLock * 60_000);
    };
    const events = ["pointerdown", "keydown", "wheel"];
    events.forEach((t) => window.addEventListener(t, arm, { capture: true, passive: true }));
    arm();
    return () => {
      clearTimeout(timer);
      events.forEach((t) => window.removeEventListener(t, arm, { capture: true }));
    };
  }, [autoLock, vault?.mode, vault?.state]);

  // Before the first paint, so the window never shows other colours.
  useLayoutEffect(() => applyWindowColors(settings.palette, theme), [settings.palette, theme]);
  useEffect(() => applySettings(settings, theme), [settings, theme]);

  useEffect(() => watchActivity(), []);
  useEffect(() => guardWindowClose(), []);
  useEffect(() => rememberTabs(), []);

  // Keep the keyboard in the terminal, also when a panel that had it goes away.
  useEffect(() => keepTerminalFocused(), []);
  useEffect(() => restoreFocus(), [panel, sidebarOpen, open]);

  useEffect(() => roundCorners(), []);

  // The window starts hidden so there is no blank flash. Show it now that it's drawn.
  useEffect(() => {
    void getCurrentWindow()
      .show()
      .catch(() => {});
  }, []);

  // Follow the system between light and dark, unless the user picked one.
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!query) return;
    const onChange = () => {
      if (useStore.getState().themeChoice === "system") useStore.setState({ theme: systemTheme() });
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Hiding it for a crowded split is temporary, so it isn't remembered.
  useEffect(() => {
    persist("sidebarOpen", sidebarOpen || useStore.getState().sidebarHiddenForSplit);
  }, [sidebarOpen]);

  // Events from the Rust side: host-key prompts, transfers, files dropped on the window.
  useEffect(() => {
    let cancelled = false;
    const subscriptions: UnlistenFn[] = [];

    // Each subscription is independent: one failing must not drop the others.
    const subscribe = (register: () => Promise<UnlistenFn>) => {
      void Promise.resolve()
        .then(register)
        .then((fn) => (cancelled ? fn() : subscriptions.push(fn)))
        .catch((e) => console.error("event subscription failed", e));
    };
    subscribe(() => api.ssh.onHostKeyPrompt((prompt) => useStore.setState((s) => ({ hostKeys: [...s.hostKeys, prompt] }))));
    subscribe(() => api.sftp.onTransfer(handleTransfer));
    subscribe(() =>
      getCurrentWebview().onDragDropEvent((event) => {
        const p = event.payload;
        const { tabs, activeTabId, newTab } = useStore.getState();
        const active = tabs.find((t) => t.id === activeTabId);
        const ready = newTab !== "active" && active?.status === "connected" && !active.target.shell;
        if (p.type === "enter" || p.type === "over") setDropping(Boolean(ready));
        else if (p.type === "leave") setDropping(false);
        else if (p.type === "drop") {
          setDropping(false);
          if (ready && active) void uploadPaths(active.id, p.paths);
        }
      }),
    );

    const stopSize = onTerminalSize((id, cols, rows) => patchTab(id, { cols, rows }));
    return () => {
      cancelled = true;
      subscriptions.forEach((fn) => fn());
      stopSize();
    };
  }, []);

  // App-wide keyboard shortcuts and our own context menus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector(".modal") || !isOpen(useStore.getState().vault)) return;
      const state = useStore.getState();

      // A finished or failed session: R reconnects, Enter closes the tab. While SanTerm
      // is getting the connection back, those keys were likely meant for the shell.
      const active = state.newTab === "active" ? undefined : state.tabs.find((t) => t.id === state.activeTabId);
      if (active && hasEnded(active) && !active.retry) {
        const ended = endedSessionAction(e);
        if (ended) {
          e.preventDefault();
          e.stopPropagation();
          return ended === "reconnect" ? reconnectTab(active.id) : void askCloseTab(active.id);
        }
      }

      const inTerminal = e.target instanceof HTMLElement && e.target.classList.contains("xterm-helper-textarea");
      const action = appShortcut(e, inTerminal && runsFullScreen(state.activeTabId));
      if (!action) return;
      // In a text box these keys select words and redo.
      if ((action.type === "move-tab" || action.type === "reopen-tab") && !inTerminal && (e.target as Element).closest?.("input, textarea")) return;
      e.preventDefault();
      e.stopPropagation();
      switch (action.type) {
        case "next-tab":
          return cycleTab(1);
        case "prev-tab":
          return cycleTab(-1);
        case "move-tab":
          return moveTab(action.step);
        case "goto-tab":
          return gotoTab(action.index);
        case "new-session":
          return openNewTab();
        case "close-tab":
          if (state.newTab === "active") return closeNewTab();
          return state.activeTabId ? void askCloseTab(state.activeTabId) : undefined;
        case "search":
          if (state.newTab === "active") return;
          return state.activeTabId ? useStore.setState({ searchOpenFor: state.activeTabId }) : undefined;
        case "toggle-sidebar":
          return useStore.setState({ sidebarOpen: !state.sidebarOpen, sidebarHiddenForSplit: false });
        case "toggle-panel": {
          const wasInSidebar = document.activeElement?.closest(".sidebar");
          choosePanel(action.panel);
          // The panel that had the keyboard is gone, so give it back to the terminal.
          if (wasInSidebar && state.activeTabId && state.newTab !== "active") focusTerminal(state.activeTabId);
          return;
        }
        case "search-sessions":
          return useStore.setState({
            panel: "sessions",
            sidebarOpen: true,
            sidebarHiddenForSplit: false,
            sessionSearch: true,
          });
        case "reopen-tab":
          return reopenClosed();
        case "tab-list":
          return useStore.setState({ tabListOpen: !state.tabListOpen });
        case "zoom":
          return fontSizeStore.zoom(action.delta);
      }
    };
    const onContextMenu = (e: globalThis.MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest("input, textarea")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  // Drag the sidebar edge to resize it.
  function startResize(e: PointerEvent<HTMLDivElement>) {
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    const move = (ev: globalThis.PointerEvent) => {
      const width = Math.min(700, Math.max(220, startWidth + ev.clientX - startX));
      useStore.setState({ sidebarWidth: width });
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      persist("sidebarWidth", useStore.getState().sidebarWidth);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  }

  return (
    <>
    {/* `inert` keeps focus and clicks out of the app while the vault is closed. */}
    <div className="app" inert={!open}>
      <TabBar />
      <div className="body">
        <Rail />
        {sidebarOpen && (
          <>
            <aside className="sidebar" style={{ width: sidebarWidth }}>
              {PANELS[panel]}
            </aside>
            <div className="resizer" role="separator" aria-orientation="vertical" onPointerDown={startResize} />
          </>
        )}
        <main className="main">
          {hasTabs ? <TerminalStack /> : <Welcome />}
          {/* Over the terminals, so they stay mounted and sized while it's up. */}
          {hasTabs && newTab === "active" && (
            <div className="new-tab-page">
              <Welcome />
            </div>
          )}
        </main>
      </div>
      <StatusBar />

      {editing && open && <SessionDialog />}
      {editingSnippet && open && <SnippetDialog />}
      {importing && open && <ImportDialog />}
      {dropping && (
        <div className="dropzone" aria-hidden>
          <Upload size={28} />
          <p>Drop to upload to the current folder</p>
        </div>
      )}
    </div>
    {!open && <LockScreen />}
    <Dialogs />
    <Toasts />
    </>
  );
}
