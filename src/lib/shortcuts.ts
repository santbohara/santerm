import { isMac } from "./platform";

export type AppAction =
  | { type: "next-tab" }
  | { type: "prev-tab" }
  | { type: "goto-tab"; index: number }
  | { type: "new-session" }
  | { type: "close-tab" }
  | { type: "search" }
  | { type: "toggle-sidebar" }
  | { type: "toggle-panel"; panel: "sessions" | "files" }
  | { type: "search-sessions" }
  | { type: "zoom"; delta: -1 | 0 | 1 };

/**
 * Maps a key event to an app-level action, or null if it belongs to the
 * terminal. On Windows and Linux app shortcuts use Ctrl+Shift so they don't
 * collide with shell keys (Ctrl+W, ...); on macOS they use Cmd.
 *
 * Ctrl+B and Ctrl+S, for the two panels, are the exceptions. tmux, vim and nano
 * need those keys, so pass `fullScreen` when the key is headed for a terminal
 * running such a program, and it keeps them.
 */
export function appShortcut(e: KeyboardEvent, fullScreen = false): AppAction | null {
  const key = e.key;

  if (e.ctrlKey && key === "Tab") return { type: e.shiftKey ? "prev-tab" : "next-tab" };

  const command = isMac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && !e.altKey && !e.metaKey;
  if (command) {
    const letter = key.toLowerCase();
    if (letter === "s" && e.shiftKey) return { type: "search-sessions" };
    if (!e.shiftKey && (letter === "b" || letter === "s") && (isMac || !fullScreen)) {
      return { type: "toggle-panel", panel: letter === "b" ? "files" : "sessions" };
    }
  }

  const primary = isMac
    ? e.metaKey && !e.ctrlKey && !e.altKey
    : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  if (primary) {
    switch (key.toLowerCase()) {
      case "t":
        return { type: "new-session" };
      case "w":
        return { type: "close-tab" };
      case "f":
        return { type: "search" };
      case "b":
        return { type: "toggle-sidebar" };
    }
  }

  if (isMac && e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(key)) {
    return { type: "goto-tab", index: Number(key) - 1 };
  }

  const zoomMod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.altKey && !e.metaKey;
  if (zoomMod) {
    if (key === "=" || key === "+") return { type: "zoom", delta: 1 };
    if (key === "-") return { type: "zoom", delta: -1 };
    if (key === "0") return { type: "zoom", delta: 0 };
  }

  return null;
}

/**
 * Keys for a session that has ended or failed to connect: R reconnects and
 * Enter closes the tab. Returns null if a text field, button or list has focus.
 */
export type EndedAction = "reconnect" | "close";

export function endedSessionAction(e: KeyboardEvent): EndedAction | null {
  // Key repeat would otherwise close a whole row of tabs.
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return null;

  const el = e.target instanceof HTMLElement ? e.target : null;
  const inTerminal = el?.classList.contains("xterm-helper-textarea");
  if (el && el !== document.body && !inTerminal) {
    const inPane = el.closest(".term-pane") !== null;
    if (!inPane || el.closest("button, input, select, textarea, [role='button']")) return null;
  }

  if (e.key === "Enter" && !e.shiftKey) return "close";
  if (e.key.toLowerCase() === "r") return "reconnect";
  return null;
}
