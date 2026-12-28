// What opens at startup: the last tabs, which are remembered in the encrypted
// vault, or else the default session.

import { api } from "./api";
import { activateTab, currentTarget, openConnection, openSession, openShell } from "./connections";
import { localShellsLoaded } from "./local";
import { units } from "./split";
import { useStore } from "./store";
import type { SavedTab } from "./types";
import { isOpen } from "./vault";

const SAVE_AFTER_MS = 500;

function openTabs(): SavedTab[] {
  const { tabs, activeTabId, settings } = useStore.getState();
  if (!settings.reopenTabs) return [];
  return units(tabs).map((panes) => {
    const { title, target, color, palette } = panes[0];
    return { title, target, color, palette, panes: panes.length, active: panes.some((t) => t.id === activeTabId) };
  });
}

/** Stays on the New tab page if the session or shell chosen in Settings is gone. */
function openDefault() {
  const { settings, sessions, localShells } = useStore.getState();
  const session = sessions.find((s) => s.id === settings.defaultSession);
  if (session) return openSession(session);
  const shell = localShells.find((s) => s.id === settings.defaultSession);
  if (shell) openShell(shell);
}

async function openAtStartup() {
  const { reopenTabs, defaultSession } = useStore.getState().settings;
  if (!reopenTabs && !defaultSession) return;
  const saved = reopenTabs
    ? await api.tabs.list().catch((e) => {
        console.error("couldn't read the last tabs", e);
        return [];
      })
    : [];
  await localShellsLoaded; // terminals on Windows need to know its version
  // The user was quicker and has started something already.
  if (useStore.getState().tabs.length > 0) return;
  if (saved.length === 0) return openDefault();

  let active: string | undefined;
  for (const tab of saved) {
    const { target, session } = currentTarget(tab.target);
    const id = openConnection(target, tab.title, session?.color ?? tab.color, tab.panes, [], {
      palette: session ? session.palette : tab.palette,
      background: !tab.active,
    });
    if (tab.active || !active) active = id;
  }
  if (active) activateTab(active);
}

/** Starts once the saved sessions have loaded. */
export function rememberTabs(): () => void {
  let state: "waiting" | "opening" | "saving" = "waiting";
  let timer: ReturnType<typeof setTimeout> | undefined;

  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // While locked nothing can be saved. Unlocking brings us back here.
      if (isOpen(useStore.getState().vault)) void api.tabs.save(openTabs()).catch(() => {});
    }, SAVE_AFTER_MS);
  };
  const check = () => {
    if (state !== "waiting" || !useStore.getState().loaded) return;
    state = "opening";
    void openAtStartup()
      .catch((e) => console.error("couldn't open the startup tabs", e))
      .finally(() => {
        state = "saving";
        save();
      });
  };

  check();
  const stop = useStore.subscribe((s, before) => {
    check();
    if (state !== "saving") return;
    if (
      s.tabs !== before.tabs ||
      s.activeTabId !== before.activeTabId ||
      s.vault !== before.vault ||
      s.settings.reopenTabs !== before.settings.reopenTabs
    ) {
      save();
    }
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
