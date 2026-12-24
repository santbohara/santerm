// Marks tabs in the background that have printed something or rung the bell.

import { getTab, patchTab, useStore } from "./store";
import { onTerminalActivity } from "./terminals";

/** After leaving a tab or connecting, output is only the shell or program settling. */
const SETTLE_MS = 1500;
const ignoreUntil = new Map<string, number>();

const settle = (group: string) => ignoreUntil.set(group, Date.now() + SETTLE_MS);

function onScreen(group: string): boolean {
  const { newTab, activeTabId } = useStore.getState();
  return newTab !== "active" && getTab(activeTabId ?? "")?.group === group;
}

export function watchActivity(): () => void {
  const stopTerminals = onTerminalActivity((id, kind) => {
    const tab = getTab(id);
    if (!tab || tab.activity === "bell" || tab.activity === kind || onScreen(tab.group)) return;
    if (kind === "output") {
      if (!useStore.getState().settings.markActivity || tab.status !== "connected") return;
      if (Date.now() < (ignoreUntil.get(tab.group) ?? 0)) return;
    }
    patchTab(id, { activity: kind });
  });

  const stopStore = useStore.subscribe((s, before) => {
    if (s.tabs !== before.tabs) {
      for (const t of s.tabs) {
        if (t.status === "connected" && before.tabs.find((b) => b.id === t.id)?.status !== "connected") settle(t.group);
      }
      for (const group of ignoreUntil.keys()) if (!s.tabs.some((t) => t.group === group)) ignoreUntil.delete(group);
    }
    if (s.activeTabId === before.activeTabId && s.newTab === before.newTab) return;
    const left = before.tabs.find((t) => t.id === before.activeTabId)?.group;
    if (left) settle(left);
    // Seen now.
    const group = getTab(s.activeTabId ?? "")?.group;
    if (group && onScreen(group) && s.tabs.some((t) => t.group === group && t.activity)) {
      useStore.setState((now) => ({ tabs: now.tabs.map((t) => (t.group === group ? { ...t, activity: undefined } : t)) }));
    }
  });
  return () => {
    stopTerminals();
    stopStore();
  };
}
