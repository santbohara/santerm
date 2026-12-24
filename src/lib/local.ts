// Terminals on this computer.

import { api } from "./api";
import { isWindows } from "./platform";
import { useStore } from "./store";
import type { ConnectTarget, LocalShell } from "./types";

/** Settled once the shells (and the Windows version) are known. */
export let localShellsLoaded: Promise<void> = Promise.resolve();

export function loadLocalShells() {
  localShellsLoaded = api.local
    .shells()
    .then(({ shells, windowsBuild }) => useStore.setState({ localShells: shells, windowsBuild }))
    .catch((e) => console.error("couldn't list local shells", e));
}

/** A local target has a shell and no server. */
export const localTarget = (shell: string, startDir?: string, profileId?: string): ConnectTarget => ({
  shell,
  startDir,
  profileId,
  host: "",
  port: 0,
  username: "",
  auth: "password",
});

/** A Windows shell, whose files are on drive letters. WSL's are Linux paths. */
export const onWindowsDrives = (shell?: string) => isWindows && Boolean(shell) && !shell!.startsWith("wsl:");

/** The Files panel's `/C:/Users/me` as Windows writes it, `C:\Users\me`. */
export function windowsPath(path: string): string {
  const m = /^\/([A-Za-z]:)(\/.*)?$/.exec(path);
  return m ? m[1] + (m[2] || "/").replace(/\//g, "\\") : path;
}

/** What to call a shell, even one that is no longer installed. */
export function shellName(id: string, shells: LocalShell[] = useStore.getState().localShells): string {
  const found = shells.find((s) => s.id === id);
  if (found) return found.name;
  return id.replace(/^(wsl|shell):/, "").split("/").pop() || id;
}

/** `user@host` for a server, or the shell and folder for this computer. */
export function targetLabel(t: { shell?: string; startDir?: string; username: string; host: string; port: number }): string {
  if (t.shell) {
    const name = shellName(t.shell);
    return t.startDir ? `${name} in ${t.startDir}` : `${name} on this computer`;
  }
  return `${t.username}@${t.host}${t.port !== 22 ? `:${t.port}` : ""}`;
}
