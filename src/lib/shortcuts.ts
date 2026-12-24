import { isMac } from "./platform";
import type { Settings } from "./settings";
import type { Panel } from "./store";

export type AppAction =
  | { type: "next-tab" }
  | { type: "prev-tab" }
  | { type: "goto-tab"; index: number }
  | { type: "new-session" }
  | { type: "close-tab" }
  | { type: "search" }
  | { type: "toggle-sidebar" }
  | { type: "toggle-panel"; panel: Panel }
  | { type: "search-sessions" }
  | { type: "tab-list" }
  | { type: "reopen-tab" }
  | { type: "move-tab"; step: -1 | 1 }
  | { type: "zoom"; delta: -1 | 0 | 1 };

/**
 * Maps a key event to an app-level action, or null if it belongs to the
 * terminal. On Windows and Linux app shortcuts use Ctrl+Shift so they don't
 * collide with shell keys (Ctrl+W, ...); on macOS they use Cmd.
 *
 * Ctrl+B and Ctrl+S, for the two panels, and Ctrl+, for the settings are the
 * exceptions. tmux, vim and nano may need those keys, so pass `fullScreen` when the key is headed for a terminal
 * running such a program, and it keeps them.
 */
export function appShortcut(e: KeyboardEvent, fullScreen = false): AppAction | null {
  const key = e.key;

  if (e.ctrlKey && key === "Tab") return { type: e.shiftKey ? "prev-tab" : "next-tab" };

  const command = isMac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && !e.altKey && !e.metaKey;
  if (command) {
    const letter = key.toLowerCase();
    if (letter === "s" && e.shiftKey) return { type: "search-sessions" };
    // Without Shift, shells use these to jump a word at a time.
    if (e.shiftKey && key === "ArrowLeft") return { type: "move-tab", step: -1 };
    if (e.shiftKey && key === "ArrowRight") return { type: "move-tab", step: 1 };
    if (letter === (isMac ? "t" : "z") && e.shiftKey) return { type: "reopen-tab" };
    if (letter === "a" && e.shiftKey) return { type: "tab-list" };
    if (letter === "," && !e.shiftKey && (isMac || !fullScreen)) return { type: "toggle-panel", panel: "settings" };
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

interface ShortcutGroup {
  title: string;
  items: { action: string; keys: string[] }[];
}

/** What the Shortcuts panel lists. Keep it in step with `appShortcut` above. */
export const shortcutHelp = ({ copyOnSelect, rightClick }: Settings): ShortcutGroup[] => [
  {
    title: "Tabs",
    items: [
      { action: "New tab", keys: [combo("Ctrl+Shift+T", "⌘T")] },
      { action: "Close tab or pane", keys: [combo("Ctrl+Shift+W", "⌘W")] },
      { action: "Reopen closed tab", keys: [combo("Ctrl+Shift+Z", "⌘⇧T")] },
      { action: "Rename tab", keys: ["Double-click"] },
      { action: "Next tab", keys: ["Ctrl+Tab"] },
      { action: "Previous tab", keys: ["Ctrl+Shift+Tab"] },
      ...(isMac ? [{ action: "Go to tab", keys: ["⌘1 – ⌘9"] }] : []),
      { action: "Move tab left", keys: [combo("Ctrl+Shift+←", "⌘⇧←")] },
      { action: "Move tab right", keys: [combo("Ctrl+Shift+→", "⌘⇧→")] },
      { action: "List open tabs", keys: [combo("Ctrl+Shift+A", "⌘⇧A")] },
    ],
  },
  {
    title: "Sidebar",
    items: [
      { action: "Sessions", keys: [combo("Ctrl+S", "⌘S")] },
      { action: "Files", keys: [combo("Ctrl+B", "⌘B")] },
      { action: "Settings", keys: [combo("Ctrl+,", "⌘,")] },
      { action: "Search sessions", keys: [combo("Ctrl+Shift+S", "⌘⇧S")] },
      { action: "Show or hide", keys: [combo("Ctrl+Shift+B", "⌘⇧B")] },
    ],
  },
  {
    title: "Terminal",
    items: [
      { action: "Copy", keys: [...(copyOnSelect ? ["Select text"] : []), combo("Ctrl+Shift+C", "⌘C")] },
      { action: "Paste", keys: [...(rightClick === "paste" ? ["Right-click"] : []), combo("Ctrl+Shift+V", "⌘V")] },
      { action: "Menu", keys: [rightClick === "paste" ? "Shift+Right-click" : "Right-click"] },
      { action: "Find", keys: [combo("Ctrl+Shift+F", "⌘F")] },
      { action: "Delete a word", keys: [combo("Ctrl+Backspace", "⌥⌫")] },
      { action: "Bigger text", keys: [combo("Ctrl+=", "⌘=")] },
      { action: "Smaller text", keys: [combo("Ctrl+-", "⌘-")] },
      { action: "Normal text size", keys: [combo("Ctrl+0", "⌘0")] },
    ],
  },
  {
    title: "Ended session",
    items: [
      { action: "Reconnect", keys: ["R"] },
      { action: "Close", keys: ["Enter"] },
    ],
  },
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
