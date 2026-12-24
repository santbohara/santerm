// Keeps the keyboard in the terminal. Clicking a tab, a panel button or empty
// space would otherwise leave it nowhere, and the next keys typed would be lost.

import { useStore } from "./store";
import { focusTerminal } from "./terminals";
import { isOpen } from "./vault";

/** Places that use the keyboard themselves: text boxes, and the file list with its arrow keys. */
const KEEPS_KEYBOARD = "input:not([type='checkbox']), textarea, select, .file-list";

/** Moving around with Tab. A focused button is then where the user wants to be. */
let tabbing = false;

/** Gives the keyboard back to the current terminal, unless something else is using it. */
export function restoreFocus() {
  // Later, so clicks have been handled and closing dialogs are gone.
  setTimeout(() => {
    const { activeTabId, newTab, vault } = useStore.getState();
    if (!activeTabId || newTab === "active" || !isOpen(vault)) return;
    if (document.querySelector(".modal, .menu, .tab-list")) return;
    const el = document.activeElement;
    if (el && el !== document.body && !el.classList.contains("xterm-helper-textarea")) {
      if (tabbing || el.closest(KEEPS_KEYBOARD)) return;
    }
    focusTerminal(activeTabId);
  });
}

export function keepTerminalFocused(): () => void {
  const onMouseDown = () => void (tabbing = false);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || e.ctrlKey || !(e.target instanceof Element)) return;
    // Tab in a terminal goes to the shell, and in a dialog only moves inside it.
    if (!e.target.closest(".modal, .xterm")) tabbing = true;
  };
  window.addEventListener("mousedown", onMouseDown, true);
  window.addEventListener("mouseup", restoreFocus, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("focus", restoreFocus);
  return () => {
    window.removeEventListener("mousedown", onMouseDown, true);
    window.removeEventListener("mouseup", restoreFocus, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("focus", restoreFocus);
  };
}
