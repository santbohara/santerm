import { Folder, Server } from "lucide-react";
import { useStore, type Panel } from "../lib/store";

const PANELS: { id: Panel; label: string; icon: typeof Server }[] = [
  { id: "sessions", label: "Sessions", icon: Server },
  { id: "files", label: "Files", icon: Folder },
];

export function Rail() {
  const panel = useStore((s) => s.panel);
  const open = useStore((s) => s.sidebarOpen);
  // The dot means "there are files to browse", which is only true for SSH tabs.
  const hasConnected = useStore((s) => s.tabs.some((t) => t.status === "connected" && !t.target.shell));

  const choose = (id: Panel) => {
    // Clicking the open panel's icon collapses the sidebar.
    const next = id === panel && open ? { sidebarOpen: false } : { panel: id, sidebarOpen: true };
    // Choosing for yourself overrides the sidebar hiding for a crowded split.
    useStore.setState({ ...next, sidebarHiddenForSplit: false });
  };

  return (
    <nav className="rail" aria-label="Sidebar">
      {PANELS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          className={`rail-btn${open && panel === id ? " on" : ""}`}
          title={label}
          aria-label={label}
          aria-pressed={open && panel === id}
          onClick={() => choose(id)}
        >
          <Icon size={19} />
          {id === "files" && hasConnected && <span className="rail-dot" />}
        </button>
      ))}
    </nav>
  );
}
