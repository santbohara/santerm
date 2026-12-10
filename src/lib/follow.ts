// "Follow terminal folder": the file browser goes wherever the shell `cd`s to.
//
// Shells report their folder with OSC 7 at each prompt. Many already do (fish,
// shells set up for VTE or iTerm2). For bash and zsh that don't, SanTerm adds a
// small prompt hook to that shell session the first time it's needed.

import { api } from "./api";
import { isWindows } from "./platform";
import { loadDir } from "./explorer";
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

function knownFolder(id: string): string | undefined {
  const tab = getTab(id);
  const r = reported.get(id);
  return tab && r && r.generation === tab.generation ? r.path : undefined;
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

/** Once the shell is idle at its prompt, makes it report its folder, unless it already does. */
function ensureHook(id: string) {
  const tab = getTab(id);
  if (!tab || tab.status !== "connected") return;
  // On this computer the shell is known: only bash, zsh and sh-like shells take the hook.
  const local = tab.target.shell;
  if (local && (isWindows || !/\/(ba|z|k|da)?sh$/.test(local))) return;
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
    void api.terminal.write(id, hookCommand(term.buffer.active.cursorX, term.cols)).catch(() => {});
  };
  setTimeout(check, 250);
}

/**
 * One line for bash, zsh and POSIX sh. It starts with a space to stay out of
 * history, and its last step erases the prompt line it was typed on, so the
 * screen looks as it did. `x` is where the cursor is on the prompt line.
 */
function hookCommand(x: number, cols: number): string {
  const body = (up: number) =>
    " __santerm_cwd(){ printf '\\033]7;file://%s\\007' \"$PWD\";};" +
    'if [ -n "$ZSH_VERSION" ];then eval \'precmd_functions+=(__santerm_cwd)\';' +
    'else PROMPT_COMMAND="__santerm_cwd;${PROMPT_COMMAND}";fi;' +
    `printf '\\033[${up}A\\r\\033[J'`;
  // The echo takes as many rows as it wraps onto; the count's own digits change the length.
  let up = 1;
  for (let i = 0; i < 3; i++) up = Math.max(1, Math.ceil((x + body(up).length) / Math.max(1, cols)));
  return body(up) + "\r";
}
