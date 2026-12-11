// File-explorer actions. Each one works on a tab's connection (tabId doubles
// as the backend connection id).

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api } from "./api";
import { confirmAction, promptText, toast } from "./dialogs";
import { dirname, errorText, joinPath } from "./format";
import { onWindowsDrives, windowsPath } from "./local";
import { getTab, patchExplorer, useStore, type SortKey } from "./store";
import type { FileEntry, TransferEvent } from "./types";

const loadSeq: Record<string, number> = {};

/** Loads a folder (the home folder when `path` is omitted and none is open). */
export async function loadDir(tabId: string, path?: string, opts: { keepSelection?: boolean } = {}) {
  const tab = getTab(tabId);
  if (!tab || tab.status !== "connected") return;
  const seq = (loadSeq[tabId] = (loadSeq[tabId] ?? 0) + 1);
  patchExplorer(tabId, { loading: true, error: undefined });
  try {
    const target = path ?? useStore.getState().explorers[tabId]?.cwd ?? "";
    const listing = await api.sftp.list(tabId, target || (await api.sftp.home(tabId)));
    if (seq !== loadSeq[tabId]) return; // a newer navigation superseded this one
    const keep = new Set(opts.keepSelection ? useStore.getState().explorers[tabId]?.selection : []);
    patchExplorer(tabId, {
      cwd: listing.path,
      entries: listing.entries,
      loading: false,
      selection: listing.entries.map((e) => e.path).filter((p) => keep.has(p)),
    });
  } catch (e) {
    if (seq !== loadSeq[tabId]) return;
    patchExplorer(tabId, { loading: false, error: errorText(e) });
  }
}

export const refresh = (tabId: string) => loadDir(tabId, undefined, { keepSelection: true });

export function goUp(tabId: string) {
  const cwd = useStore.getState().explorers[tabId]?.cwd;
  if (cwd && cwd !== "/") void loadDir(tabId, dirname(cwd));
}

export async function goHome(tabId: string) {
  try {
    void loadDir(tabId, await api.sftp.home(tabId));
  } catch (e) {
    toast("error", errorText(e));
  }
}

export const setSelection = (tabId: string, selection: string[]) => patchExplorer(tabId, { selection });

export function toggleHidden(tabId: string) {
  const ex = useStore.getState().explorers[tabId];
  if (ex) patchExplorer(tabId, { showHidden: !ex.showHidden });
}

export function setSort(tabId: string, key: SortKey) {
  const ex = useStore.getState().explorers[tabId];
  if (!ex) return;
  patchExplorer(tabId, {
    sortKey: key,
    sortDir: ex.sortKey === key && ex.sortDir === "asc" ? "desc" : "asc",
  });
}

/** Entries as shown: hidden files filtered, folders first, then sorted. */
export function visibleEntries(entries: FileEntry[], showHidden: boolean, key: SortKey, dir: "asc" | "desc") {
  const sign = dir === "asc" ? 1 : -1;
  return entries
    .filter((e) => showHidden || !(e.hidden || e.name.startsWith(".")))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let order = 0;
      if (key === "size") order = a.size - b.size;
      else if (key === "modified") order = (a.modified ?? 0) - (b.modified ?? 0);
      if (order === 0) order = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      return order * sign;
    });
}

export async function createFolder(tabId: string) {
  const cwd = useStore.getState().explorers[tabId]?.cwd;
  if (!cwd) return;
  const name = (await promptText({ title: "New folder", label: "Folder name", confirmLabel: "Create" }))?.trim();
  if (!name) return;
  if (name.includes("/")) return toast("error", "A folder name can't contain “/”.");
  try {
    await api.sftp.mkdir(tabId, joinPath(cwd, name));
    await refresh(tabId);
  } catch (e) {
    toast("error", `Couldn't create the folder. ${errorText(e)}`);
  }
}

export async function renameEntry(tabId: string, entry: FileEntry) {
  const name = (
    await promptText({ title: "Rename", label: "New name", initial: entry.name, confirmLabel: "Rename" })
  )?.trim();
  if (!name || name === entry.name) return;
  if (name.includes("/")) return toast("error", "A name can't contain “/”.");
  try {
    await api.sftp.rename(tabId, entry.path, joinPath(dirname(entry.path), name));
    await refresh(tabId);
  } catch (e) {
    toast("error", `Couldn't rename “${entry.name}”. ${errorText(e)}`);
  }
}

export async function deleteEntries(tabId: string, entries: FileEntry[]) {
  if (entries.length === 0) return;
  const one = entries.length === 1;
  const ok = await confirmAction({
    title: one ? `Delete “${entries[0].name}”?` : `Delete ${entries.length} items?`,
    message: `${
      entries.some((e) => e.isDir) ? "Folders are deleted with everything inside them. " : ""
    }This is permanent and can't be undone.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  for (const entry of entries) {
    try {
      await api.sftp.remove(tabId, entry.path);
    } catch (e) {
      toast("error", `Couldn't delete “${entry.name}”. ${errorText(e)}`);
      break;
    }
  }
  await refresh(tabId);
}

export async function downloadEntries(tabId: string, entries: FileEntry[]) {
  if (entries.length === 0) return;
  try {
    await api.sftp.download(tabId, entries.map((e) => e.path));
  } catch (e) {
    toast("error", `Couldn't start the download. ${errorText(e)}`);
  }
}

export async function uploadHere(tabId: string, folder = false) {
  const cwd = useStore.getState().explorers[tabId]?.cwd;
  if (!cwd) return;
  try {
    await api.sftp.upload(tabId, cwd, undefined, folder);
  } catch (e) {
    toast("error", `Couldn't start the upload. ${errorText(e)}`);
  }
}

export async function uploadPaths(tabId: string, paths: string[]) {
  const cwd = useStore.getState().explorers[tabId]?.cwd;
  if (!cwd || paths.length === 0) return;
  try {
    await api.sftp.upload(tabId, cwd, paths);
  } catch (e) {
    toast("error", `Couldn't start the upload. ${errorText(e)}`);
  }
}

/** Types `cd <path>` into the session's shell. */
export function openInTerminal(tabId: string, path: string) {
  // The path is typed into the shell, so control characters in a name could run commands.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(path)) {
    toast("error", "That folder's name contains control characters, so it can't be opened in the terminal.");
    return;
  }
  const cd = cdCommand(getTab(tabId)?.target.shell, path);
  if (!cd) return toast("error", "Command Prompt can't open a folder with “%” in its name.");
  const send = (data: string) => api.terminal.write(tabId, data);
  // Escape has to arrive on its own, or Windows reads it as Alt plus the next key.
  const typed =
    cd.clear === "\x1b"
      ? send(cd.clear)
          .then(() => new Promise((done) => setTimeout(done, 100)))
          .then(() => send(cd.line))
      : send(cd.clear + cd.line);
  void typed.catch(() => {});
}

/** What to type to go to `path`: first `clear` anything half-typed, then `line`. */
function cdCommand(shell: string | undefined, path: string): { clear: string; line: string } | null {
  const posix = (p: string) => `cd -- '${p.replace(/'/g, "'\\''")}'`;
  if (!onWindowsDrives(shell)) return { clear: "\x15", line: `${posix(path)}\n` };

  const native = windowsPath(path);
  if (shell === "git-bash") return { clear: "\x15", line: `${posix(native.replace(/\\/g, "/"))}\r` };
  // cmd expands %NAME% even inside quotes.
  if (shell === "cmd") return native.includes("%") ? null : { clear: "\x1b", line: `cd /d "${native}"\r` };
  // PowerShell also ends a quoted string at a curly quote.
  const quoted = native.replace(/['\u2018-\u201b]/g, "$&$&");
  return { clear: "\x1b", line: `Set-Location -LiteralPath '${quoted}'\r` };
}

export function copyPath(path: string) {
  void writeText(path)
    .then(() => toast("success", "Path copied."))
    .catch(() => toast("error", "Couldn't copy to the clipboard."));
}

// Transfers

export function handleTransfer(t: TransferEvent) {
  useStore.setState((s) => {
    const exists = s.transfers.some((x) => x.id === t.id);
    const transfers = exists ? s.transfers.map((x) => (x.id === t.id ? t : x)) : [...s.transfers, t];
    return { transfers: transfers.slice(-30) };
  });

  if (t.state === "running") return;
  if (t.state === "error") toast("error", `${t.direction === "upload" ? "Upload" : "Download"} of “${t.name}” failed. ${t.error ?? ""}`);
  if (t.state === "done" && t.direction === "upload") void refresh(t.connId);
  if (t.state !== "error") setTimeout(() => clearTransfer(t.id), 8000);
}

export function clearTransfer(id: string) {
  useStore.setState((s) => ({ transfers: s.transfers.filter((t) => t.id !== id) }));
}

export const cancelTransfer = (id: string) => void api.sftp.cancel(id).catch(() => {});
