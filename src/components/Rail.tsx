import type { ReactNode } from "react";
import { Folder, Keyboard, LockKeyhole, Moon, Server, Settings, ShieldAlert, SquareChevronRight, Sun } from "lucide-react";
import { choosePanel, setTheme, useStore, type Panel } from "../lib/store";
import { lockNow } from "../lib/vault";

export function Rail() {
  const vault = useStore((s) => s.vault);
  const dark = useStore((s) => s.theme === "dark");

  return (
    <nav className="rail" aria-label="Sidebar">
      <PanelButton id="sessions" label="Sessions">
        <Server size={18} />
      </PanelButton>
      <PanelButton id="files" label="Files">
        <Folder size={18} />
      </PanelButton>
      <PanelButton id="snippets" label="Snippets">
        <SquareChevronRight size={18} />
      </PanelButton>

      <div className="rail-spacer" />

      {vault?.mode === "password" && vault.state === "ready" && (
        <button className="rail-btn" title="Lock SanTerm" aria-label="Lock SanTerm" onClick={() => void lockNow()}>
          <LockKeyhole size={18} />
        </button>
      )}
      {vault?.state === "memory" && (
        <button
          className="rail-btn warn"
          title="Nothing is being saved. Click to protect your data."
          aria-label="Nothing is being saved"
          onClick={() => useStore.setState({ panel: "settings", settingsPage: "security", sidebarOpen: true })}
        >
          <ShieldAlert size={18} />
        </button>
      )}
      <button
        className="rail-btn"
        title={dark ? "Switch to light mode" : "Switch to dark mode"}
        aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
        onClick={() => setTheme(dark ? "light" : "dark")}
      >
        {dark ? <Sun size={18} /> : <Moon size={18} />}
      </button>
      <PanelButton id="shortcuts" label="Shortcuts">
        <Keyboard size={18} />
      </PanelButton>
      <PanelButton id="settings" label="Settings">
        <Settings size={18} />
      </PanelButton>
    </nav>
  );
}

function PanelButton({ id, label, children }: { id: Panel; label: string; children: ReactNode }) {
  const on = useStore((s) => s.sidebarOpen && s.panel === id);
  return (
    <button className={`rail-btn${on ? " on" : ""}`} title={label} aria-label={label} aria-pressed={on} onClick={() => choosePanel(id)}>
      {children}
    </button>
  );
}
