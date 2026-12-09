// Opening, switching, reconnecting and closing session tabs.

import { api } from "./api";
import { askSecret } from "./dialogs";
import { loadDir } from "./explorer";
import { errorText, uid } from "./format";
import { localTarget } from "./local";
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

/** Opens a new tab and starts connecting. */
export function openConnection(target: ConnectTarget, title: string, color?: string): string {
  const id = uid();
  const { theme, windowsBuild } = useStore.getState();
  createTerminal(id, theme, target.shell ? windowsBuild : undefined);
  useStore.setState((s) => ({
    tabs: [
      ...s.tabs,
      { id, title, target, color, status: "connecting", cols: 80, rows: 24, generation: 0 },
    ],
    activeTabId: id,
    explorers: { ...s.explorers, [id]: newExplorer() },
    // There are no files to show for this computer.
    panel: target.shell ? "sessions" : s.panel,
  }));
  void connectTab(id);
  return id;
}

export function openSession(session: SessionView) {
  openConnection(targetFromSession(session), session.name, session.color);
}

export function openShell(shell: LocalShell) {
  openConnection(localTarget(shell.id), shell.name);
}

/** Reconnects to a server from the recent list. It asks for the password again. */
export function openRecent(r: Recent) {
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
  );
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

export async function connectTab(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  const generation = tab.generation + 1;
  patchTab(id, { status: "connecting", message: undefined, generation });
  if (tab.target.shell) return openLocal(id, generation, tab.target);

  let secrets: SessionSecrets | undefined;
  let remember = false;

  for (let attempt = 0; attempt < 5; attempt++) {
    const { cols, rows } = terminalSize(id);
    let result: ConnectResult;
    try {
      result = await api.ssh.connect(
        { connId: id, target: tab.target, secrets, remember, cols, rows },
        (bytes) => getTerminal(id)?.write(bytes),
        (reason) => handleClosed(id, generation, reason),
      );
    } catch (e) {
      if (getTab(id)) patchTab(id, { status: "error", message: errorText(e) });
      return;
    }

    if (!getTab(id)) {
      // The tab was closed while we were connecting.
      if (result.ok) void api.terminal.close(id);
      return;
    }

    if (result.ok) {
      rememberRecent(tab.target);
      if (!started(id, generation)) return;
      // Leave the sidebar alone if the user has moved to a tab without files.
      if (!hasNoFiles(getTab(useStore.getState().activeTabId ?? ""))) {
        useStore.setState({ panel: "files", sidebarOpen: true });
      }
      void loadDir(id);
      return;
    }

    if (result.code === "secret-required" && result.secret) {
      const answer = await askSecret({
        title: result.secret === "password" ? "Password required" : "Key passphrase required",
        message: result.message,
        kind: result.secret,
        rememberable: Boolean(tab.target.profileId),
      });
      if (!getTab(id)) return;
      if (!answer) {
        patchTab(id, { status: "closed", message: "Connection cancelled." });
        return;
      }
      secrets = result.secret === "password" ? { password: answer.value } : { passphrase: answer.value };
      remember = answer.remember;
      continue;
    }

    patchTab(id, { status: "error", message: result.message });
    return;
  }
  patchTab(id, { status: "error", message: "Too many failed attempts." });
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
  else started(id, generation);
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

export function reconnectTab(id: string) {
  const term = getTerminal(id);
  term?.write("\r\n\x1b[2m[Reconnecting…]\x1b[0m\r\n");
  void connectTab(id);
}

/** Ended and local tabs have no files, so the sidebar shows the sessions instead. */
function hasNoFiles(tab: Tab | undefined): boolean {
  return Boolean(tab && (tab.target.shell || tab.status === "closed" || tab.status === "error"));
}

export function activateTab(id: string) {
  const showSessions = useStore.getState().panel === "files" && hasNoFiles(getTab(id));
  useStore.setState(showSessions ? { activeTabId: id, panel: "sessions" } : { activeTabId: id });
  requestAnimationFrame(() => focusTerminal(id));
}

export function cycleTab(step: 1 | -1) {
  const { tabs, activeTabId } = useStore.getState();
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeTabId);
  activateTab(tabs[(i + step + tabs.length) % tabs.length].id);
}

export function gotoTab(index: number) {
  const tab = useStore.getState().tabs[index];
  if (tab) activateTab(tab.id);
}

export function closeTab(id: string) {
  void api.terminal.close(id).catch(() => {});
  disposeTerminal(id);
  useStore.setState((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    const { [id]: _removed, ...explorers } = s.explorers;
    const activeTabId =
      s.activeTabId === id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : s.activeTabId;
    return { tabs, explorers, activeTabId, searchOpenFor: s.searchOpenFor === id ? null : s.searchOpenFor };
  });
  const next = useStore.getState().activeTabId;
  if (next) activateTab(next);
}
