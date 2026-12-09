// Split tabs: several terminals shown together as one tab.

import { useStore, type Tab, type TabStatus } from "./store";

export const SPLIT_SIZES = [2, 4, 6, 8] as const;
/** From this many panes the sidebar steps aside. */
const CROWDED = 6;

/** Columns and rows for a number of panes. */
export function gridFor(panes: number): [cols: number, rows: number] {
  if (panes <= 1) return [1, 1];
  if (panes === 2) return [2, 1];
  if (panes <= 4) return [2, 2];
  if (panes <= 6) return [3, 2];
  return [4, 2];
}

/** Tabs as the tab bar shows them: each split tab's panes together. */
export function units(tabs: Tab[]): Tab[][] {
  const out: Tab[][] = [];
  for (const tab of tabs) {
    const last = out[out.length - 1];
    if (last && last[0].group === tab.group) last.push(tab);
    else out.push([tab]);
  }
  return out;
}

export const panesOf = (tabs: Tab[], group: string) => tabs.filter((t) => t.group === group);

/** One status for a whole tab: the most alive of its panes. */
export function unitStatus(panes: Tab[]): TabStatus {
  const has = (status: TabStatus) => panes.some((t) => t.status === status);
  if (has("connecting")) return "connecting";
  if (has("connected")) return "connected";
  return has("error") ? "error" : "closed";
}

/** Hides the sidebar for a crowded split, and brings it back afterwards. */
export function fitSidebar() {
  const { tabs, activeTabId, sidebarOpen, sidebarHiddenForSplit } = useStore.getState();
  const group = tabs.find((t) => t.id === activeTabId)?.group;
  const crowded = group !== undefined && panesOf(tabs, group).length >= CROWDED;
  if (crowded && sidebarOpen) useStore.setState({ sidebarOpen: false, sidebarHiddenForSplit: true });
  else if (!crowded && sidebarHiddenForSplit) useStore.setState({ sidebarOpen: true, sidebarHiddenForSplit: false });
}

function patchSplit(group: string, patch: { zoomed?: string; broadcast?: boolean; focused?: string }) {
  useStore.setState((s) => {
    const split = s.splits[group];
    return split ? { splits: { ...s.splits, [group]: { ...split, ...patch } } } : s;
  });
}

export const setFocused = (group: string, focused: string) => patchSplit(group, { focused });

/** Enlarges a pane, or puts it back. Typing to hidden panes is never allowed. */
export function toggleZoom(group: string, paneId: string) {
  const zoomed = useStore.getState().splits[group]?.zoomed;
  patchSplit(group, zoomed === paneId ? { zoomed: undefined } : { zoomed: paneId, broadcast: false });
}

export function toggleBroadcast(group: string) {
  const split = useStore.getState().splits[group];
  if (split) patchSplit(group, { broadcast: !split.broadcast, zoomed: undefined });
}

/** Typing in all panes ends as soon as you leave the tab. */
export function stopBroadcasts(except?: string) {
  useStore.setState((s) => {
    const on = Object.keys(s.splits).filter((g) => g !== except && s.splits[g].broadcast);
    if (on.length === 0) return s;
    const splits = { ...s.splits };
    for (const g of on) splits[g] = { ...splits[g], broadcast: false };
    return { splits };
  });
}

/** The other panes that what is typed in `paneId` should also reach. */
export function broadcastTargets(paneId: string): string[] {
  const { tabs, splits } = useStore.getState();
  const source = tabs.find((t) => t.id === paneId);
  if (!source || source.status !== "connected" || !splits[source.group]?.broadcast) return [];
  return panesOf(tabs, source.group)
    .filter((t) => t.id !== paneId && t.status === "connected")
    .map((t) => t.id);
}
