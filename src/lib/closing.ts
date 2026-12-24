// Closing tabs with a question first, and opening them again.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api";
import { closeGroup, closeTab, currentTarget, openConnection } from "./connections";
import { confirmAction } from "./dialogs";
import { panesOf, units } from "./split";
import { changeSettings, useStore, type Tab } from "./store";
import { isOpen } from "./vault";

/** Whether closing this pane would cut something off. */
async function inUse(pane: Tab): Promise<boolean> {
  if (pane.status !== "connected") return false;
  if (!pane.target.shell) return true;
  // A shell on this computer that is only waiting at its prompt has nothing to lose.
  return (await api.terminal.busy(pane.id).catch(() => null)) ?? true;
}

/** True if the panes may be closed: nothing is going on in them, or the user agreed. */
async function mayClose(panes: Tab[], what: string): Promise<boolean> {
  if (!useStore.getState().settings.confirmClose) return true;
  const busy = await Promise.all(panes.map(inUse));
  const used = panes.filter((_, i) => busy[i]);
  if (used.length === 0) return true;
  const servers = used.filter((p) => !p.target.shell).length;
  const one = used.length === 1;
  // The window can be closed from the lock screen, which mustn't show any names.
  const name = isOpen(useStore.getState().vault) ? `“${used[0].title}”` : "A terminal";
  return confirmAction({
    title: `Close ${what}?`,
    message: servers
      ? one
        ? `${name} is still connected. Anything running in it will stop.`
        : `${used.length} terminals are still in use. Anything running in them will stop.`
      : one
        ? `${name} is still running a program. It will stop.`
        : `Programs are still running in ${used.length} terminals. They will stop.`,
    confirmLabel: "Close",
    danger: true,
    dontAskAgain: () => changeSettings({ confirmClose: false }),
  });
}

/** Closes one pane, or the whole tab if it isn't split. */
export async function askCloseTab(id: string) {
  const { tabs } = useStore.getState();
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  if (await mayClose([tab], panesOf(tabs, tab.group).length > 1 ? "this pane" : "this tab")) closeTab(id);
}

export async function askCloseGroup(group: string) {
  if (await mayClose(panesOf(useStore.getState().tabs, group), "this tab")) closeGroup(group);
}

export async function askCloseOthers(group: string) {
  const others = useStore.getState().tabs.filter((t) => t.group !== group);
  if (await mayClose(others, "the other tabs")) units(others).forEach((u) => closeGroup(u[0].group));
}

/** Asks before the window closes, too. */
export function guardWindowClose(): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  void getCurrentWindow()
    .onCloseRequested(async (event) => {
      if (!(await mayClose(useStore.getState().tabs, "SanTerm"))) event.preventDefault();
    })
    .then((fn) => (stopped ? fn() : (unlisten = fn)))
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** Opens a closed tab again, the last one unless told otherwise. */
export function reopenClosed(index = 0) {
  const { closedTabs } = useStore.getState();
  const tab = closedTabs[index];
  if (!tab) return;
  useStore.setState({ closedTabs: closedTabs.filter((t) => t !== tab) });
  const { target, session } = currentTarget(tab.target);
  const { color, palette } = session ?? tab;
  openConnection(target, tab.title, color, tab.folders.length, tab.folders, { palette });
}
