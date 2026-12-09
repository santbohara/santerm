import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { dismissToast } from "../lib/dialogs";
import { useStore } from "../lib/store";

const icons = {
  error: <AlertCircle size={16} />,
  success: <CheckCircle2 size={16} />,
  info: <Info size={16} />,
};

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
          <span className="toast-icon">{icons[t.kind]}</span>
          <span className="toast-text">{t.text}</span>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
