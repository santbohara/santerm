// Opening, splitting, switching, reconnecting and closing session tabs.

import { api } from "./api";
import { askSecret } from "./dialogs";
import { loadDir } from "./explorer";
import { currentFolder, followAfterConnect } from "./follow";
import { errorText, uid } from "./format";
import { localTarget } from "./local";
import { fitSidebar, panesOf, setFocused, stopBroadcasts, units } from "./split";
import { getTab, newExplorer, patchTab, useStore, type Tab } from "./store";
import {
  createTerminal,
  disposeTerminal,
  focusTerminal,
  getTerminal,
  terminalSize,
} from "./terminals";
import type { ConnectResult, ConnectTarget, LocalShell, Recent, SessionView, SessionSecrets } from "./types";

export function targetFromSession(s: SessionView): ConnectTarget {
  if (s.shell) return localTarget(s.shell, s.startDir, s.id);
  return {
    profileId: s.id,
    host: s.host,
    port: s.port,
    username: s.username,
    auth: s.auth,
    privateKeyPath: s.privateKeyPath,
    startDir: s.startDir,
  };
}

/** A new pane and its terminal, not yet connected. */
function newPane(group: string, target: ConnectTarget, title: string, color?: string, id = uid()): Tab {
  const { theme, windowsBuild } = useStore.getState();
  createTerminal(id, theme, target.shell ? windowsBuild : undefined);
  return { id, group, title, target, color, status: "connecting", cols: 80, rows: 24, generation: 0 };
}

const explorersFor = (panes: Tab[]) => Object.fromEntries(panes.map((p) => [p.id, newExplorer()]));

/**
 * Opens a new tab, split into `count` panes if more than one, and starts
 * connecting. `folders` says where each pane starts, if not the target's folder.
 */
export function openConnection(
  target: ConnectTarget,
  title: string,
  color?: string,
  count = 1,
  folders: (string | undefined)[] = [],
): string {
  const group = uid();
  const panes = Array.from({ length: count }, (_, i) => ({
    ...newPane(group, target, title, color, i === 0 ? group : uid()),
    openIn: folders[i],
  }));
  stopBroadcasts();
  useStore.setState((s) => ({
    tabs: [...s.tabs, ...panes],
    activeTabId: group,
    // Opened from the New tab page: the connection takes its place.
    newTab: s.newTab === "active" ? "closed" : s.newTab,
    explorers: { ...s.explorers, ...explorersFor(panes) },
    splits: count > 1 ? { ...s.splits, [group]: { focused: group, broadcast: false } } : s.splits,
    // A shell on this computer starts with the sessions list; Files is a click away.
    panel: target.shell ? "sessions" : s.panel,
  }));
  fitSidebar();
  void connectGroup(panes.map((p) => p.id));
  return group;
}

/** Another tab like this one, each pane in the folder its original is in now. */
export async function duplicateTab(group: string) {
  const panes = panesOf(useStore.getState().tabs, group);
  if (panes.length === 0) return;
  const { target, title, color } = panes[0];
  const folders = await Promise.all(panes.map((p) => currentFolder(p.id)));
  openConnection(target, title, color, panes.length, folders);
}

/** The target to connect a pane with. `tab.target` itself stays as it was, for saving. */
const startingAt = (tab: Tab): ConnectTarget => ({ ...tab.target, startDir: tab.openIn ?? tab.target.startDir });

export function openSession(session: SessionView, count = session.split ?? 1) {
  openConnection(targetFromSession(session), session.name, session.color, count);
}

export function openShell(shell: LocalShell, count = 1) {
  openConnection(localTarget(shell.id), shell.name, undefined, count);
}

/** Reconnects to a server from the recent list. It asks for the password again. */
export function openRecent(r: Recent, count = 1) {
  openConnection(
    {
      host: r.host,
      port: r.port,
      username: r.username,
      auth: r.auth,
      privateKeyPath: r.privateKeyPath ?? undefined,
      startDir: r.startDir ?? undefined,
    },
    `${r.username}@${r.host}`,
    undefined,
    count,
  );
}

/** Splits an open tab into `count` panes, keeping what is already running. */
export function splitTab(id: string, count: number) {
  const tab = getTab(id);
  if (!tab || tab.status === "connecting") return;
  const existing = panesOf(useStore.getState().tabs, tab.group);
  if (count <= existing.length) return;
  const added = Array.from({ length: count - existing.length }, () =>
    newPane(tab.group, tab.target, tab.title, tab.color),
  );
  useStore.setState((s) => {
    const after = s.tabs.findIndex((t) => t.id === existing[existing.length - 1].id) + 1;
    return {
      tabs: [...s.tabs.slice(0, after), ...added, ...s.tabs.slice(after)],
      explorers: { ...s.explorers, ...explorersFor(added) },
      splits: { ...s.splits, [tab.group]: { focused: id, broadcast: false } },
    };
  });
  activateTab(id);
  fitSidebar();

  const ids = added.map((p) => p.id);
  if (tab.target.shell) void connectGroup(ids);
  else if (tab.status === "connected") void shareWith(ids, id);
  else {
    announce(id);
    void connectGroup([id, ...ids]);
  }
}

/** Remembers a server we just connected to, unless it's already a saved session. */
function rememberRecent(target: ConnectTarget) {
  if (target.profileId || target.shell) return;
  api.recents
    .add(target)
    .then((recents) => useStore.setState({ recents }))
    .catch(() => {
      /* the history is a convenience; never let it get in the way of a connection */
    });
}

/** What it took to sign in, so a further connection needn't ask again. */
interface SignedIn {
  secrets?: SessionSecrets;
}

/** Connects the panes of one tab, signing in once where the server allows it. */
async function connectGroup(ids: string[]): Promise<void> {
  const [lead, ...rest] = ids.filter((id) => getTab(id));
  if (!lead) return;
  if (getTab(lead)!.target.shell) {
    for (const id of [lead, ...rest]) void connectTab(id);
    return;
  }
  rest.forEach((id) => patchTab(id, { status: "connecting", message: undefined }));
  const signedIn = await connectTab(lead);
  // The first pane was closed while connecting: let the next one lead.
  if (!getTab(lead)) return connectGroup(rest);
  if (!signedIn) return copyOutcome(lead, rest);
  await shareWith(rest, lead, signedIn.secrets);
}

/**
 * Opens shells for `ids` on the connection `source` has. A server that limits
 * shells per connection refuses some; those sign in on their own, one at a time.
 */
async function shareWith(ids: string[], source: string, secrets?: SessionSecrets) {
  const shared = await Promise.all(ids.map((id) => shareConnection(id, source)));
  const left = ids.filter((_, i) => !shared[i]);
  for (const [i, id] of left.entries()) {
    if (!getTab(id)) continue;
    // A refused or cancelled sign-in would only repeat for the others.
    if (!(await connectTab(id, secrets)) && getTab(id)) return copyOutcome(id, left.slice(i + 1));
  }
}

function copyOutcome(from: string, to: string[]) {
  const source = getTab(from);
  if (source) to.forEach((id) => patchTab(id, { status: source.status, message: source.message }));
}

/** False if the server wouldn't open another shell on that connection. */
async function shareConnection(id: string, sourceId: string): Promise<boolean> {
  const tab = getTab(id);
  if (!tab) return true;
  const generation = tab.generation + 1;
  patchTab(id, { status: "connecting", message: undefined, generation });
  const { cols, rows } = terminalSize(id);
  try {
    await api.ssh.openShell(
      { sourceId, connId: id, startDir: startingAt(tab).startDir, cols, rows },
      (bytes) => getTerminal(id)?.write(bytes),
      (reason) => handleClosed(id, generation, reason),
    );
  } catch {
    return false;
  }
  if (!getTab(id)) void api.terminal.close(id);
  else if (started(id, generation)) {
    void loadDir(id);
    followAfterConnect(id);
  }
  return true;
}

/** Connects one pane on its own. Resolves to null if it didn't connect. */
async function connectTab(id: string, known?: SessionSecrets): Promise<SignedIn | null> {
  const tab = getTab(id);
  if (!tab) return null;
  const generation = tab.generation + 1;
  patchTab(id, { status: "connecting", message: undefined, generation });
  if (tab.target.shell) {
    await openLocal(id, generation, startingAt(tab));
    return null;
  }

  let secrets = known;
  let remember = false;

  for (let attempt = 0; attempt < 5; attempt++) {
    const { cols, rows } = terminalSize(id);
    let result: ConnectResult;
    try {
      result = await api.ssh.connect(
        { connId: id, target: startingAt(tab), secrets, remember, cols, rows },
        (bytes) => getTerminal(id)?.write(bytes),
        (reason) => handleClosed(id, generation, reason),
      );
    } catch (e) {
      if (getTab(id)) patchTab(id, { status: "error", message: errorText(e) });
      return null;
    }

    if (!getTab(id)) {
      // The tab was closed while we were connecting.
      if (result.ok) void api.terminal.close(id);
      return null;
    }

    if (result.ok) {
      rememberRecent(tab.target);
      if (!started(id, generation)) return null;
      // Leave the sidebar alone if the user has moved to a tab without files.
      if (!hasNoFiles(getTab(useStore.getState().activeTabId ?? ""))) {
        useStore.setState((s) => (s.sidebarHiddenForSplit ? { panel: "files" } : { panel: "files", sidebarOpen: true }));
      }
      void loadDir(id);
      followAfterConnect(id);
      return { secrets };
    }

    if (result.code === "secret-required" && result.secret) {
      const answer = await askSecret({
        title: result.secret === "password" ? "Password required" : "Key passphrase required",
        message: result.message,
        kind: result.secret,
        rememberable: Boolean(tab.target.profileId),
      });
      if (!getTab(id)) return null;
      if (!answer) {
        patchTab(id, { status: "closed", message: "Connection cancelled." });
        return null;
      }
      secrets = result.secret === "password" ? { password: answer.value } : { passphrase: answer.value };
      remember = answer.remember;
      continue;
    }

    patchTab(id, { status: "error", message: result.message });
    return null;
  }
  patchTab(id, { status: "error", message: "Too many failed attempts." });
  return null;
}

async function openLocal(id: string, generation: number, target: ConnectTarget) {
  const { cols, rows } = terminalSize(id);
  try {
    await api.local.open(
      { connId: id, shell: target.shell!, startDir: target.startDir, cols, rows },
      (bytes) => getTerminal(id)?.write(bytes),
      (reason) => handleClosed(id, generation, reason),
    );
  } catch (e) {
    if (getTab(id)) patchTab(id, { status: "error", message: errorText(e) });
    return;
  }
  if (!getTab(id)) void api.terminal.close(id);
  else if (started(id, generation)) {
    void loadDir(id);
    followAfterConnect(id);
  }
}

/** Marks a new shell as live. False if it has already ended or been replaced. */
function started(id: string, generation: number): boolean {
  const tab = getTab(id);
  if (!tab || tab.generation !== generation || tab.status !== "connecting") return false;
  patchTab(id, { status: "connected", message: undefined });
  // The window may have been resized while the shell was starting.
  const size = terminalSize(id);
  void api.terminal.resize(id, size.cols, size.rows).catch(() => {});
  if (useStore.getState().activeTabId === id) focusTerminal(id);
  return true;
}

function handleClosed(id: string, generation: number, reason?: string) {
  const tab = getTab(id);
  if (!tab || tab.generation !== generation) return;
  patchTab(id, { status: "closed", message: reason });
  const term = getTerminal(id);
  if (term) {
    term.write(
      reason
        ? `\r\n\x1b[31m[${reason}]\x1b[0m\r\n`
        : "\r\n\x1b[2m[Session ended]\x1b[0m\r\n",
    );
  }
}

const announce = (id: string) => getTerminal(id)?.write("\r\n\x1b[2m[Reconnecting…]\x1b[0m\r\n");

/** A live pane of the same tab whose connection can be shared. */
function liveSibling(tab: Tab): string | undefined {
  if (tab.target.shell) return undefined;
  return panesOf(useStore.getState().tabs, tab.group).find((t) => t.id !== tab.id && t.status === "connected")?.id;
}

export function reconnectTab(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  announce(id);
  const source = liveSibling(tab);
  if (source) void shareWith([id], source);
  else void connectTab(id);
}

export const hasEnded = (t: Tab) => t.status === "closed" || t.status === "error";

/** Reconnects every ended pane of a split tab. */
export function reconnectGroup(group: string) {
  const ended = panesOf(useStore.getState().tabs, group).filter(hasEnded);
  if (ended.length === 0) return;
  ended.forEach((t) => announce(t.id));
  const ids = ended.map((t) => t.id);
  const source = liveSibling(ended[0]);
  if (source) void shareWith(ids, source);
  else void connectGroup(ids);
}

/** Ended tabs have no files, so the sidebar shows the sessions instead. */
function hasNoFiles(tab: Tab | undefined): boolean {
  return Boolean(tab && hasEnded(tab));
}

/** Makes a pane the current one. `focus: false` leaves the keyboard where the click put it. */
export function activateTab(id: string, focus = true) {
  const state = useStore.getState();
  const tab = getTab(id);
  if (!tab) return;
  const previous = state.tabs.find((t) => t.id === state.activeTabId);
  const showSessions = state.panel === "files" && hasNoFiles(tab);
  const newTab = state.newTab === "active" ? "background" : state.newTab;
  useStore.setState(showSessions ? { activeTabId: id, panel: "sessions", newTab } : { activeTabId: id, newTab });
  setFocused(tab.group, id);
  if (previous?.group !== tab.group) {
    stopBroadcasts(tab.group);
    fitSidebar();
  }
  if (focus) requestAnimationFrame(() => focusTerminal(id));
}

/** The pane to show when moving to a tab. */
export function focusedPane(unit: Tab[]): string {
  const focused = useStore.getState().splits[unit[0].group]?.focused;
  return unit.some((t) => t.id === focused) ? focused! : unit[0].id;
}

function activeUnit(): [Tab[][], number] {
  const { tabs, activeTabId } = useStore.getState();
  const list = units(tabs);
  return [list, list.findIndex((unit) => unit.some((t) => t.id === activeTabId))];
}

export function cycleTab(step: 1 | -1) {
  const [list, i] = activeUnit();
  if (list.length < 2) return;
  activateTab(focusedPane(list[(i + step + list.length) % list.length]));
}

export function gotoTab(index: number) {
  const unit = activeUnit()[0][index];
  if (unit) activateTab(focusedPane(unit));
}

/** Closes one pane (a whole tab, if it isn't split). */
export function closeTab(id: string) {
  const { tabs, activeTabId, newTab } = useStore.getState();
  const tab = getTab(id);
  if (!tab) return;
  const panes = panesOf(tabs, tab.group);

  // Where to go if this was current: the next pane, else the next tab.
  let next = activeTabId;
  if (activeTabId === id) {
    if (panes.length > 1) {
      const i = panes.findIndex((t) => t.id === id);
      next = (panes[i + 1] ?? panes[i - 1]).id;
    } else {
      const list = units(tabs);
      const i = list.findIndex((unit) => unit[0].group === tab.group);
      const unit = list[i + 1] ?? list[i - 1];
      next = unit ? focusedPane(unit) : null;
    }
  }

  void api.terminal.close(id).catch(() => {});
  disposeTerminal(id);
  useStore.setState((s) => {
    const { [id]: _removed, ...explorers } = s.explorers;
    const splits = { ...s.splits };
    const split = splits[tab.group];
    // One pane left is an ordinary tab again.
    if (panes.length <= 2) delete splits[tab.group];
    else if (split?.zoomed === id) splits[tab.group] = { ...split, zoomed: undefined };
    return {
      tabs: s.tabs.filter((t) => t.id !== id),
      explorers,
      splits,
      activeTabId: next,
      searchOpenFor: s.searchOpenFor === id ? null : s.searchOpenFor,
    };
  });
  if (next) activateTab(next, newTab !== "active");
  // Closing a terminal behind the New tab page leaves the page on screen. With no
  // terminals left, the dashboard is the whole window and needs no tab.
  const left = useStore.getState().tabs.length;
  useStore.setState({ newTab: left === 0 ? "closed" : newTab });
  fitSidebar();
}

/** The + button and Ctrl+Shift+T: the dashboard in a tab of its own. */
export function openNewTab() {
  const { tabs } = useStore.getState();
  // With no terminals open the dashboard already fills the window.
  if (tabs.length === 0) return useStore.setState({ sessionEditor: {} });
  stopBroadcasts();
  useStore.setState({ newTab: "active", searchOpenFor: null });
}

export function closeNewTab() {
  const { newTab, activeTabId } = useStore.getState();
  useStore.setState({ newTab: "closed" });
  if (newTab === "active" && activeTabId) activateTab(activeTabId);
}

/** Closes a tab with all its panes. */
export function closeGroup(group: string) {
  // From the end, so the current pane doesn't hop through each one.
  panesOf(useStore.getState().tabs, group)
    .reverse()
    .forEach((t) => closeTab(t.id));
}
