import { api } from "./api";
import { toast } from "./dialogs";
import { errorText } from "./format";
import { stopBroadcasts } from "./split";
import { useStore } from "./store";
import type { VaultInfo } from "./types";

/** Sessions and passwords can be read and saved (open, or kept in memory only). */
export const isOpen = (v: VaultInfo | null): boolean => v?.state === "ready" || v?.state === "memory";

async function loadData() {
  const [sessions, recents, snippets] = await Promise.all([
    api.sessions.list().catch((e) => {
      toast("error", `Couldn't load your saved sessions. ${errorText(e)}`);
      return [];
    }),
    api.recents.list().catch(() => []),
    api.snippets.list().catch(() => []),
  ]);
  useStore.setState({ sessions, recents, snippets, loaded: true });
}

/**
 * Takes the backend's answer about the vault. Saved data is fetched only while
 * it is open, and dropped from memory the moment it isn't.
 */
export function applyVault(info: VaultInfo) {
  const wasOpen = isOpen(useStore.getState().vault);
  useStore.setState({ vault: info });
  if (isOpen(info)) {
    if (!wasOpen) void loadData();
    return;
  }
  stopBroadcasts();
  const s = useStore.getState();
  s.secretPrompt?.resolve(null);
  s.confirm?.resolve(false);
  s.textPrompt?.resolve(null);
  useStore.setState({
    sessions: [],
    recents: [],
    snippets: [],
    closedTabs: [],
    sessionEditor: null,
    snippetEditor: null,
    importOpen: false,
    secretPrompt: null,
    confirm: null,
    textPrompt: null,
    tabListOpen: false,
    searchOpenFor: null,
  });
}

/** Asks the backend about the vault, again and again while it is still opening. */
export function initVault(): () => void {
  let stopped = false;
  const ask = () =>
    api.vault
      .status()
      .then((info) => {
        if (stopped) return;
        applyVault(info);
        if (info.state === "opening") setTimeout(ask, 400);
      })
      .catch((e) => toast("error", `Couldn't check your saved data. ${errorText(e)}`));
  ask();
  return () => {
    stopped = true;
  };
}

export async function lockNow() {
  try {
    applyVault(await api.vault.lock());
  } catch (e) {
    toast("error", errorText(e));
  }
}
