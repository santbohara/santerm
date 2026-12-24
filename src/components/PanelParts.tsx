import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

/** The top line of a side panel: its name, and buttons on the right. */
export function PanelHead({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <header className="panel-head">
      <h2>{title}</h2>
      <span className="panel-sub">{sub}</span>
      {children}
    </header>
  );
}

interface GroupHeadProps {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  /** A small button at the end of the line. */
  action?: ReactNode;
}

/** The heading of a list that can be folded away. */
export function GroupHead({ title, collapsed, onToggle, action }: GroupHeadProps) {
  return (
    <div className="group-head">
      <button aria-expanded={!collapsed} onClick={onToggle}>
        <span className="group-title">{title}</span>
        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
      </button>
      {action}
    </div>
  );
}
