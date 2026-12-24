// "Follow terminal folder": the file browser goes wherever the shell `cd`s to.
//
// Shells report their folder with OSC 7 at each prompt. Many already do (fish,
// shells set up for VTE or iTerm2). For bash and zsh that don't, SanTerm adds a
// small prompt hook to that shell session the first time it's needed.

import type { Terminal } from "@xterm/xterm";
import { api } from "./api";
import { isWindows } from "./platform";
import { loadDir } from "./explorer";
import { onWindowsDrives } from "./local";
import { getTab, persist, useStore } from "./store";
import { getTerminal, onTerminalCwd, quietFor } from "./terminals";

/** The folder each pane's shell last reported, for the connection it was on. */
const reported = new Map<string, { generation: number; path: string }>();
/** Panes the hook was sent to, by connection generation. */
const hooked = new Map<string, number>();

onTerminalCwd((id, path) => {
  const tab = getTab(id);
  if (!tab) return;
  const prev = reported.get(id);
  const changed = !prev || prev.generation !== tab.generation || prev.path !== path;
  reported.set(id, { generation: tab.generation, path });
  // Only on a change, so browsing elsewhere by hand isn't undone at every prompt.
  if (changed && useStore.getState().followTerminal) void loadDir(id, path);
});

/** The folder a pane's shell last reported, if it reports them at all. */
export function knownFolder(id: string): string | undefined {
  const tab = getTab(id);
  const r = reported.get(id);
  return tab && r && r.generation === tab.generation ? r.path : undefined;
}

/** The folder a pane's shell is in, if it can be told without typing into it. */
export async function currentFolder(id: string): Promise<string | undefined> {
  const live = getTab(id)?.status === "connected";
  const path = knownFolder(id) ?? (live ? await api.terminal.folder(id).catch(() => null) : null);
  // Whatever a program printed could have "reported" a folder, so check it.
  // eslint-disable-next-line no-control-regex
  if (!path || /[\x00-\x1f\x7f-\x9f]/.test(path)) return undefined;
  // Git Bash reports C:\Users as "/C:/Users".
  return path.replace(/^\/(?=[A-Za-z]:)/, "");
}

export function setFollowTerminal(on: boolean) {
  persist("followTerminal", on);
  useStore.setState({ followTerminal: on });
  const id = useStore.getState().activeTabId;
  if (!on || !id) return;
  const path = knownFolder(id);
  if (path) void loadDir(id, path);
  else ensureHook(id);
}

/** Called when a pane connects (SSH or on this computer). */
export function followAfterConnect(id: string) {
  if (useStore.getState().followTerminal) ensureHook(id);
}

/** PowerShell and Command Prompt don't say which folder they're in. */
export const canFollow = (shell?: string) => !onWindowsDrives(shell) || shell === "git-bash";

/** On this computer the shell is known: only bash, zsh and sh-like shells take the hook. */
function takesHook(shell: string): boolean {
  if (isWindows) return shell === "git-bash" || shell.startsWith("wsl:");
  return /\/(ba|z|k|da)?sh$/.test(shell);
}

/** Once the shell is idle at its prompt, makes it report its folder, unless it already does. */
function ensureHook(id: string) {
  const tab = getTab(id);
  if (!tab || tab.status !== "connected") return;
  const local = tab.target.shell;
  if (local && !takesHook(local)) return;
  // Git Bash's $PWD is its own `/c/Users`; `pwd -W` gives the Windows folder.
  const folder = local === "git-bash" ? '"/$(pwd -W)"' : '"$PWD"';
  const generation = tab.generation;
  if (knownFolder(id) || hooked.get(id) === generation) return;
  hooked.set(id, generation);

  const started = Date.now();
  const check = () => {
    const t = getTab(id);
    if (!t || t.generation !== generation || t.status !== "connected" || knownFolder(id)) return;
    // Wait for the login banner and first prompt to finish (gives up after 15 s).
    if (quietFor(id) < 700) {
      if (Date.now() - started < 15_000) setTimeout(check, 250);
      return;
    }
    const term = getTerminal(id);
    // A full-screen program (an editor, a pager) has the keyboard: leave it alone.
    if (!term || term.buffer.active.type !== "normal") return;
    void api.terminal.write(id, hookCommand(term.buffer.active.cursorX, term.cols, folder, local === "git-bash" ? headerRows(term) : 0)).catch(() => {});
  };
  setTimeout(check, 250);
}

/**
 * Git Bash's prompt has a `user@host MINGW64 ~` line and a blank one above its
 * `$`. The shell prints them again after the hook, so they're erased with it.
 */
function headerRows(term: Terminal): number {
  const buffer = term.buffer.active;
  const row = buffer.baseY + buffer.cursorY;
  const text = (y: number) => buffer.getLine(y)?.translateToString(true) ?? "";
  if (!/@\S+ (MINGW|MSYS|UCRT|CLANG)/.test(text(row - 1))) return 0;
  return row >= 2 && text(row - 2) === "" ? 2 : 1;
}

/**
 * One line for bash, zsh and POSIX sh. It starts with a space to stay out of
 * history, and its last step erases the prompt line it was typed on, so the
 * screen looks as it did. `x` is where the cursor is on the prompt line, and
 * `above` how many more rows of the prompt to erase.
 */
function hookCommand(x: number, cols: number, folder: string, above: number): string {
  const body = (up: number) =>
    ` __santerm_cwd(){ printf '\\033]7;file://%s\\007' ${folder};};` +
    'if [ -n "$ZSH_VERSION" ];then eval \'precmd_functions+=(__santerm_cwd)\';' +
    'else PROMPT_COMMAND="__santerm_cwd;${PROMPT_COMMAND}";fi;' +
    `printf '\\033[${up}A\\r\\033[J'`;
  // The echo takes as many rows as it wraps onto; the count's own digits change the length.
  let up = 1;
  for (let i = 0; i < 3; i++) up = above + Math.max(1, Math.ceil((x + body(up).length) / Math.max(1, cols)));
  return body(up) + "\r";
}
