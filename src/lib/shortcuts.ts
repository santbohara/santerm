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

const combo = (windowsAndLinux: string, mac: string) => (isMac ? mac : windowsAndLinux);

/** What the New tab page lists. Keep it in step with `appShortcut` below and above. */
export const SHORTCUT_HELP: { action: string; keys: string[] }[] = [
  { action: "New tab", keys: [combo("Ctrl+Shift+T", "⌘T")] },
  { action: "Close tab or pane", keys: [combo("Ctrl+Shift+W", "⌘W")] },
  { action: "Next / previous tab", keys: ["Ctrl+Tab", "Ctrl+Shift+Tab"] },
  ...(isMac ? [{ action: "Go to tab", keys: ["⌘1 – ⌘9"] }] : []),
  { action: "Sessions panel", keys: [combo("Ctrl+S", "⌘S")] },
  { action: "Files panel", keys: [combo("Ctrl+B", "⌘B")] },
  { action: "Search sessions", keys: [combo("Ctrl+Shift+S", "⌘⇧S")] },
  { action: "Show or hide sidebar", keys: [combo("Ctrl+Shift+B", "⌘⇧B")] },
  { action: "Find in terminal", keys: [combo("Ctrl+Shift+F", "⌘F")] },
  { action: "Copy", keys: ["Select text", combo("Ctrl+Shift+C", "⌘C")] },
  { action: "Paste", keys: ["Right-click", combo("Ctrl+Shift+V", "⌘V")] },
  { action: "Terminal menu", keys: ["Shift+Right-click"] },
  { action: "Text bigger / smaller", keys: [combo("Ctrl+=", "⌘="), combo("Ctrl+-", "⌘-")] },
  { action: "Normal text size", keys: [combo("Ctrl+0", "⌘0")] },
  { action: "Reconnect an ended session", keys: ["R"] },
  { action: "Close an ended session", keys: ["Enter"] },
];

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
