// The recent-connections list: servers connected to before but never saved.

import { useMemo } from "react";
import { api } from "./api";
import { confirmAction, toast } from "./dialogs";
import { errorText, recentId } from "./format";
import { useStore } from "./store";
import type { Recent } from "./types";

/** Recent connections that aren't already saved or open in a tab. */
export function useVisibleRecents(): Recent[] {
  const recents = useStore((s) => s.recents);
  const sessions = useStore((s) => s.sessions);
  const tabs = useStore((s) => s.tabs);
  return useMemo(() => {
    const hidden = new Set([
      ...sessions.map((s) => recentId(s.username, s.host, s.port)),
      ...tabs.map((t) => recentId(t.target.username, t.target.host, t.target.port)),
    ]);
    return recents.filter((r) => !hidden.has(r.id));
  }, [recents, sessions, tabs]);
}

export async function forgetRecent(id: string) {
  try {
    useStore.setState({ recents: await api.recents.remove(id) });
  } catch (e) {
    toast("error", `Couldn't remove it from recent. ${errorText(e)}`);
  }
}

export async function clearRecents() {
  const ok = await confirmAction({
    title: "Clear recent connections?",
    message: "They're only removed from this list. Saved sessions and the servers aren't affected.",
    confirmLabel: "Clear",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.recents.clear();
    useStore.setState({ recents: [] });
  } catch (e) {
    toast("error", `Couldn't clear the list. ${errorText(e)}`);
  }
}

/** Opens the save dialog for a recent connection. */
export const saveRecent = (recent: Recent) => useStore.setState({ sessionEditor: { recent } });
