import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { restoreFocus } from "../lib/focus";

export interface MenuItem {
  label?: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

interface OpenMenu {
  x: number;
  y: number;
  items: MenuItem[];
}

/** `open(event, items)` for right-clicks, `openAt(x, y, items)` for buttons. */
export function useContextMenu() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const close = useCallback(() => setMenu(null), []);

  const open = useCallback((e: MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);
  const openAt = useCallback((x: number, y: number, items: MenuItem[]) => setMenu({ x, y, items }), []);

  const element = menu ? <Menu {...menu} onClose={close} /> : null;
  return { open, openAt, element };
}

function Menu({ x, y, items, onClose }: OpenMenu & { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // The menu takes focus while open; give it back when it closes, unless something
  // else (a dialog, a search box) has claimed it in the meantime.
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => {
      const now = document.activeElement;
      const lost = !now || now === document.body || ref.current?.contains(now);
      if (lost && previous?.isConnected) previous.focus();
      restoreFocus();
    };
  }, []);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const down = (e: globalThis.MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault(); // or the terminal gets it too, once it has the focus again
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  // Menus built from optional groups can leave separators with nothing between them.
  const shown = items.filter((item, i) => !item.separator || (i > 0 && i < items.length - 1 && !items[i - 1].separator));

  return (
    <div className="menu" role="menu" ref={ref} tabIndex={-1} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {shown.map((item, i) =>
        item.separator ? (
          <div className="menu-sep" role="separator" key={i} />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={`menu-item${item.danger ? " danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick?.();
            }}
          >
            <span className="menu-icon">{item.icon}</span>
            <span className="menu-label">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}
