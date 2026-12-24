// Opening, splitting, switching, reconnecting and closing session tabs.

import { api } from "./api";
import { askSecret, promptText } from "./dialogs";
import { loadDir } from "./explorer";
import { currentFolder, followAfterConnect, knownFolder } from "./follow";
import { errorText, uid } from "./format";
import { localTarget } from "./local";
import { restoreFocus } from "./focus";
import { fitSidebar, panesOf, setFocused, stopBroadcasts, units } from "./split";
import { getTab, newExplorer, patchTab, useStore, type Tab } from "./store";
import {
  createTerminal,
  disposeTerminal,
  focusTerminal,
  getTerminal,
  terminalSize,
} from "./terminals";
import { isOpen } from "./vault";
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

/** The target as its saved session is now, which may have changed since or been deleted. */
export function currentTarget(target: ConnectTarget): { target: ConnectTarget; session?: SessionView } {
  const session = useStore.getState().sessions.find((s) => s.id === target.profileId);
  return { session, target: session ? targetFromSession(session) : { ...target, profileId: undefined } };
}

/** A new pane and its terminal, not yet connected. */
function newPane(group: string, target: ConnectTarget, title: string, color?: string, palette?: string, id = uid()): Tab {
  const { theme, windowsBuild } = useStore.getState();
  createTerminal(id, theme, target.shell ? windowsBuild : undefined, palette);
  return { id, group, title, target, color, palette, status: "connecting", cols: 80, rows: 24, generation: 0 };
}

const explorersFor = (panes: Tab[]) => Object.fromEntries(panes.map((p) => [p.id, newExplorer()]));

interface OpenOptions {
  /** Colours of its own. */
  palette?: string;
  /** Leaves the tab on screen and the sidebar as they are. */
  background?: boolean;
}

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
  { palette, background = false }: OpenOptions = {},
): string {
  const group = uid();
  const panes = Array.from({ length: count }, (_, i) => ({
    ...newPane(group, target, title, color, palette, i === 0 ? group : uid()),
    openIn: folders[i],
  }));
  if (!background) stopBroadcasts();
  useStore.setState((s) => ({
    tabs: [...s.tabs, ...panes],
    activeTabId: background ? (s.activeTabId ?? group) : group,
    // Opened from the New tab page: the connection takes its place.
    newTab: s.newTab === "active" && !background ? "closed" : s.newTab,
    explorers: { ...s.explorers, ...explorersFor(panes) },
    splits: count > 1 ? { ...s.splits, [group]: { focused: group, broadcast: false } } : s.splits,
    // A shell on this computer starts with the sessions list; Files is a click away.
    panel: target.shell && !background ? "sessions" : s.panel,
  }));
  fitSidebar();
  void connectGroup(panes.map((p) => p.id), { background });
  return group;
}

/** Another tab like this one, each pane in the folder its original is in now. */
export async function duplicateTab(group: string) {
  const panes = panesOf(useStore.getState().tabs, group);
  if (panes.length === 0) return;
  const { target, title, color, palette } = panes[0];
  const folders = await Promise.all(panes.map((p) => currentFolder(p.id)));
  openConnection(target, title, color, panes.length, folders, { palette });
}

/** The target to connect a pane with. `tab.target` itself stays as it was, for saving. */
const startingAt = (tab: Tab): ConnectTarget => ({ ...tab.target, startDir: tab.openIn ?? tab.target.startDir });

export function openSession(session: SessionView, count = session.split ?? 1) {
  openConnection(targetFromSession(session), session.name, session.color, count, [], { palette: session.palette });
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
    newPane(tab.group, tab.target, tab.title, tab.color, tab.palette),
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

interface How extends SignedIn {
  /** SanTerm is reconnecting by itself: ask nothing and keep the output in view. */
  retry?: boolean;
  /** Don't open the Files panel for it. */
  background?: boolean;
}

/** Connects the panes of one tab, signing in once where the server allows it. */
async function connectGroup(ids: string[], how: How = {}): Promise<void> {
  const [lead, ...rest] = ids.filter((id) => getTab(id));
  if (!lead) return;
  if (getTab(lead)!.target.shell) {
    for (const id of [lead, ...rest]) void connectTab(id, how);
    return;
  }
  rest.forEach((id) => patchTab(id, { status: "connecting", message: undefined }));
  const signedIn = await connectTab(lead, how);
  // The first pane was closed while connecting: let the next one lead.
  if (!getTab(lead)) return connectGroup(rest, how);
  if (!signedIn) return copyOutcome(lead, rest);
  await shareWith(rest, lead, { ...how, ...signedIn });
}

/**
 * Opens shells for `ids` on the connection `source` has. A server that limits
 * shells per connection refuses some; those sign in on their own, one at a time.
 */
async function shareWith(ids: string[], source: string, how: How = {}) {
  const shared = await Promise.all(ids.map((id) => shareConnection(id, source)));
  const left = ids.filter((_, i) => !shared[i]);
  for (const [i, id] of left.entries()) {
    if (!getTab(id)) continue;
    // A refused or cancelled sign-in would only repeat for the others.
    if (!(await connectTab(id, how)) && getTab(id)) return copyOutcome(id, left.slice(i + 1));
  }
}

function copyOutcome(from: string, to: string[]) {
  const source = getTab(from);
  if (source) to.forEach((id) => patchTab(id, { status: source.status, message: source.message, retry: source.retry }));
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
async function connectTab(id: string, how: How = {}): Promise<SignedIn | null> {
  const tab = getTab(id);
  if (!tab) return null;
  const generation = tab.generation + 1;
  patchTab(id, { status: "connecting", message: undefined, generation });
  if (tab.target.shell) {
    await openLocal(id, generation, startingAt(tab));
    return null;
  }

  /** `again` marks a failure that trying later may fix. */
  const fail = (message: string, again: boolean) => {
    if (!getTab(id)) return;
    // "Stop trying" may have been pressed meanwhile, which cleared `retry`.
    const goOn = again && getTab(id)!.retry;
    if (how.retry) patchTab(id, { status: "closed", message: `${CONNECTION_LOST} ${message}`, retry: goOn || undefined });
    else patchTab(id, { status: "error", message });
  };

  let secrets = how.secrets;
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
      fail(errorText(e), true);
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
      const quiet = how.retry || how.background;
      if (!quiet && !hasNoFiles(getTab(useStore.getState().activeTabId ?? ""))) {
        useStore.setState((s) => (s.sidebarHiddenForSplit ? { panel: "files" } : { panel: "files", sidebarOpen: true }));
      }
      void loadDir(id);
      followAfterConnect(id);
      return { secrets };
    }

    if (result.code === "secret-required" && result.secret) {
      if (how.retry) {
        fail("Reconnect to sign in again.", false);
        return null;
      }
      const answer = await askSecret({
        title: result.secret === "password" ? "Password required" : "Key passphrase required",
        message: result.message,
        kind: result.secret,
        rememberable: Boolean(tab.target.profileId),
        wanted: () => Boolean(getTab(id)),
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

    fail(result.message, result.code === "failed");
    return null;
  }
  fail("Too many failed attempts.", false);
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
  patchTab(id, { status: "connected", message: undefined, retry: undefined });
  connectedAt.set(id, Date.now());
  // The window may have been resized while the shell was starting.
  const size = terminalSize(id);
  void api.terminal.resize(id, size.cols, size.rows).catch(() => {});
  const { activeTabId, newTab } = useStore.getState();
  if (activeTabId === id && newTab !== "active") restoreFocus();
  return true;
}

function handleClosed(id: string, generation: number, reason?: string) {
  const tab = getTab(id);
  if (!tab || tab.generation !== generation) return;
  const lost = reason === CONNECTION_LOST && !tab.target.shell && useStore.getState().settings.autoReconnect;
  patchTab(id, { status: "closed", message: reason, retry: lost || undefined });
  const term = getTerminal(id);
  if (term) {
    term.write(
      reason
        ? `\r\n\x1b[31m[${reason}]\x1b[0m\r\n`
        : "\r\n\x1b[2m[Session ended]\x1b[0m\r\n",
    );
  }
  if (!lost) return;
  // A connection that held for a while starts the waiting times over.
  const retry = retries.get(tab.group);
  if (retry && Date.now() - (connectedAt.get(id) ?? 0) > STABLE_MS) retry.tries = 0;
  retryLater(tab.group);
}

// Getting a dropped connection back

/** The reason the backend gives for a connection that dropped (`LOST` in ssh.rs). */
const CONNECTION_LOST = "Connection lost.";
/** Seconds to wait before each try. The last one repeats. */
const RETRY_AFTER = [2, 5, 10, 20, 30];
const MAX_TRIES = 20;
const STABLE_MS = 60_000;

/** By group: the panes of a tab come back together. */
const retries = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>();
const connectedAt = new Map<string, number>();

const waitingPanes = (group: string) =>
  panesOf(useStore.getState().tabs, group).filter((t) => t.retry && t.status === "closed");

function retryLater(group: string) {
  const retry = retries.get(group) ?? { tries: 0 };
  retries.set(group, retry);
  if (retry.tries >= MAX_TRIES) return stopRetrying(group, `${CONNECTION_LOST} The server couldn't be reached again.`);
  const seconds = RETRY_AFTER[Math.min(retry.tries, RETRY_AFTER.length - 1)];
  waitingPanes(group).forEach((t) => patchTab(t.id, { message: `${CONNECTION_LOST} Trying again in ${seconds} seconds…` }));
  retry.timer ??= setTimeout(() => void retryNow(group), seconds * 1000);
}

async function retryNow(group: string) {
  const retry = retries.get(group);
  if (!retry) return;
  retry.timer = undefined;
  const { vault, settings } = useStore.getState();
  if (!settings.autoReconnect) return stopRetrying(group);
  const panes = waitingPanes(group);
  if (panes.length === 0) return;
  // The backend makes no connections while the saved data is locked, so just wait.
  if (isOpen(vault)) {
    retry.tries += 1;
    const ids = panes.map((t) => t.id);
    const source = liveSibling(panes[0]);
    await (source ? shareWith(ids, source, { retry: true }) : connectGroup(ids, { retry: true }));
  }
  if (waitingPanes(group).length > 0) retryLater(group);
}

/** Doesn't wait for the next try. */
function retryAtOnce(group: string) {
  clearTimeout(retries.get(group)?.timer);
  if (!retries.has(group)) retries.set(group, { tries: 0 });
  void retryNow(group);
}

/** Leaves the tab disconnected. */
export function stopRetrying(group: string, message = CONNECTION_LOST) {
  clearTimeout(retries.get(group)?.timer);
  retries.delete(group);
  panesOf(useStore.getState().tabs, group)
    .filter((t) => t.retry)
    .forEach((t) => patchTab(t.id, { retry: undefined, ...(t.status === "closed" ? { message } : {}) }));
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
  // A failure then goes on to the next try, instead of ending them.
  if (tab.retry) return retryAtOnce(tab.group);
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
  stopRetrying(group);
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

/** Moves the current tab one place left or right, with all its panes. */
export function moveTab(step: -1 | 1) {
  const [list, i] = activeUnit();
  const to = i + step;
  if (i < 0 || !list[to] || useStore.getState().newTab === "active") return;
  [list[i], list[to]] = [list[to], list[i]];
  useStore.setState({ tabs: list.flat() });
}

/** Puts a tab, with all its panes, at a position in the bar. */
export function placeTab(group: string, index: number) {
  const list = units(useStore.getState().tabs);
  const from = list.findIndex((unit) => unit[0].group === group);
  if (from < 0 || from === index) return;
  list.splice(index, 0, ...list.splice(from, 1));
  useStore.setState({ tabs: list.flat() });
}

/** Only the tab is renamed, not the session it came from. */
export async function renameTab(group: string) {
  const tab = panesOf(useStore.getState().tabs, group)[0];
  if (!tab) return;
  const title = await promptText({ title: "Rename tab", label: "Name", initial: tab.title, confirmLabel: "Rename" });
  if (title) panesOf(useStore.getState().tabs, group).forEach((t) => patchTab(t.id, { title: title.trim() }));
}

const MAX_CLOSED = 10;

function rememberClosed(panes: Tab[]) {
  const { target, title, color, palette } = panes[0];
  const closed = { target, title, color, palette, folders: panes.map((p) => knownFolder(p.id) ?? p.openIn) };
  useStore.setState((s) => ({ closedTabs: [closed, ...s.closedTabs].slice(0, MAX_CLOSED) }));
}

/** Closes one pane (a whole tab, if it isn't split). */
export function closeTab(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  const panes = panesOf(useStore.getState().tabs, tab.group);
  if (panes.length === 1) rememberClosed(panes);
  closePane(id);
}

function closePane(id: string) {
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
  connectedAt.delete(id);
  if (panes.length === 1) {
    clearTimeout(retries.get(tab.group)?.timer);
    retries.delete(tab.group);
  }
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
  const panes = panesOf(useStore.getState().tabs, group);
  if (panes.length === 0) return;
  rememberClosed(panes);
  panes.reverse().forEach((t) => closePane(t.id));
}
