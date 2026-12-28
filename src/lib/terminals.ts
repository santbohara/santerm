// xterm.js instances live here, outside React, so a terminal keeps its
// scrollback (and keeps receiving output) while its tab is in the background.

import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type ITerminalOptions } from "@xterm/xterm";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api } from "./api";
import { confirmAction, toast } from "./dialogs";
import { errorText } from "./format";
import { isMac, isWindows } from "./platform";
import { isTerminalReply } from "./replies";
import { appShortcut } from "./shortcuts";
import type { Settings } from "./settings";
import { broadcastTargets } from "./split";
import { useStore } from "./store";
import { searchDecorations, terminalTheme, type Theme } from "./theme";

interface Entry {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  host: HTMLDivElement;
  opened: boolean;
  /** Colours of its own instead of the ones in Settings. */
  palette?: string;
  /** When output last arrived, to tell when the shell has gone quiet. */
  lastOutput: number;
  lastResize: number;
}

const entries = new Map<string, Entry>();

/** Set while a paste is being handed to each pane, so it isn't copied twice. */
let pasting = false;

// Each system's own terminal font, so text looks as it does in Command Prompt,
// in Terminal on a Mac, or in a Linux terminal.
const FONT_FAMILY = isWindows
  ? '"Cascadia Mono", Consolas, monospace' // Windows 10 may only have Consolas
  : isMac
    ? "ui-monospace, Menlo, monospace"
    : "monospace";

/** True if this computer has the font (as far as the webview lets us see). */
export function hasFont(name: string): boolean {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return true;
  const width = (family: string) => {
    ctx.font = `40px ${family}`;
    return ctx.measureText("mmmiiiWW00@#").width;
  };
  // A missing font measures the same as whatever stands in for it.
  return ["monospace", "serif", "sans-serif"].some((f) => width(`${quoted(name)}, ${f}`) !== width(f));
}

const quoted = (name: string) => `"${name.replace(/["\\]/g, "")}"`;

/** The terminal options that come from the Settings panel. */
function optionsFrom(settings: Settings, theme: Theme, palette = settings.palette): ITerminalOptions {
  return {
    theme: terminalTheme(palette, theme),
    // Most palettes were made for dark screens; their yellows vanish on white.
    minimumContrastRatio: theme === "light" ? 3 : 1,
    fontFamily: settings.fontFamily ? `${quoted(settings.fontFamily)}, ${FONT_FAMILY}` : FONT_FAMILY,
    lineHeight: settings.lineHeight,
    cursorStyle: settings.cursorShape,
    cursorBlink: settings.cursorBlink,
    scrollOnUserInput: settings.scrollOnType,
    scrollback: settings.scrollback,
  };
}

/** Brings every open terminal in line with the settings and the theme. */
export function applySettings(settings: Settings, theme: Theme) {
  for (const e of entries.values()) {
    e.term.options = optionsFrom(settings, theme, e.palette);
    fitSoon(e);
  }
}

export function setTerminalPalette(id: string, palette?: string) {
  const e = entries.get(id);
  if (!e) return;
  e.palette = palette;
  const { settings, theme } = useStore.getState();
  e.term.options = optionsFrom(settings, theme, palette);
}

// Font size (shared by every terminal)

const MIN_FONT = 9;
const MAX_FONT = 28;
const DEFAULT_FONT = isWindows ? 16 : 13; // Command Prompt's is 12 pt, or 16px
let fontSize = readNumber("santerm.fontSize", DEFAULT_FONT);
const fontListeners = new Set<() => void>();

function readNumber(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n >= MIN_FONT && n <= MAX_FONT ? n : fallback;
  } catch {
    return fallback;
  }
}

export const fontSizeStore = {
  get: () => fontSize,
  subscribe(cb: () => void) {
    fontListeners.add(cb);
    return () => fontListeners.delete(cb);
  },
  set(next: number) {
    fontSize = Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(next)));
    try {
      localStorage.setItem("santerm.fontSize", String(fontSize));
    } catch {
      /* storage can be unavailable; the size just won't persist */
    }
    for (const e of entries.values()) {
      e.term.options.fontSize = fontSize;
      fitSoon(e);
    }
    fontListeners.forEach((l) => l());
  },
  zoom(delta: -1 | 0 | 1) {
    this.set(delta === 0 ? DEFAULT_FONT : fontSize + delta);
  },
};

// Size changes (for the status bar)

type SizeListener = (id: string, cols: number, rows: number) => void;
const sizeListeners = new Set<SizeListener>();
export function onTerminalSize(cb: SizeListener) {
  sizeListeners.add(cb);
  return () => sizeListeners.delete(cb);
}

// New output and bells (for tabs in the background)

type ActivityListener = (id: string, kind: "output" | "bell") => void;
const activityListeners = new Set<ActivityListener>();
export function onTerminalActivity(cb: ActivityListener) {
  activityListeners.add(cb);
  return () => activityListeners.delete(cb);
}
/** Programs redraw when their size changes, which isn't news. */
const REDRAW_MS = 1000;

// Folder reports (OSC 7)

type CwdListener = (id: string, path: string) => void;
const cwdListeners = new Set<CwdListener>();
export function onTerminalCwd(cb: CwdListener) {
  cwdListeners.add(cb);
  return () => cwdListeners.delete(cb);
}

function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/[^\x00-\x1f]*)$/.exec(data);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/** Milliseconds since the terminal last printed anything. */
export function quietFor(id: string): number {
  const e = entries.get(id);
  return e ? Date.now() - e.lastOutput : 0;
}

// Lifecycle

/** `conptyBuild` is the Windows build number, for shells on this computer. */
export function createTerminal(id: string, theme: Theme, conptyBuild?: number, palette?: string): Terminal {
  const term = new Terminal({
    ...optionsFrom(useStore.getState().settings, theme, palette),
    fontSize,
    cursorWidth: 2,
    allowProposedApi: true,
    macOptionIsMeta: isMac,
    // Right-click pastes. Selecting the word under it would copy over the clipboard first.
    rightClickSelectsWord: false,
    ...(conptyBuild ? { windowsPty: { backend: "conpty" as const, buildNumber: conptyBuild } } : {}),
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(
    new WebLinksAddon((_event, uri) => {
      if (/^https?:\/\//i.test(uri)) void api.links.open(uri).catch((e) => toast("error", errorText(e)));
    }),
  );

  const host = document.createElement("div");
  host.className = "term-host";
  const entry: Entry = { term, fit, search, host, opened: false, palette, lastOutput: Date.now(), lastResize: 0 };
  entries.set(id, entry);

  // Selecting text with the mouse copies it, unless that is turned off.
  host.addEventListener(
    "mousedown",
    (e) => {
      if (!useStore.getState().settings.copyOnSelect) return;
      if (e.button !== 0 || (e.target as Element).closest(".scrollbar")) return;
      // On window, so it runs after xterm has finished the selection.
      const copy = () => {
        // A stray drag over blank cells mustn't wipe what was copied before.
        if (term.getSelection().trim()) void copySelection(id);
      };
      window.addEventListener("mouseup", copy, { once: true });
    },
    true,
  );
  term.onData((data) => {
    void api.terminal.write(id, data).catch(() => {});
    if (pasting || isTerminalReply(data)) return;
    for (const other of broadcastTargets(id)) void api.terminal.write(other, data).catch(() => {});
  });
  // Pastes the browser performs itself (Shift+Insert, middle click, the Edit
  // menu) go through the same checks as ours.
  host.addEventListener(
    "paste",
    (e) => {
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void guardedPaste(id, text);
    },
    true,
  );
  term.onWriteParsed(() => {
    entry.lastOutput = Date.now();
    if (entry.lastOutput - entry.lastResize > REDRAW_MS) activityListeners.forEach((l) => l(id, "output"));
  });
  term.onBell(() => activityListeners.forEach((l) => l(id, "bell")));
  // OSC 7: the shell reports its folder (file://host/path) at each prompt.
  term.parser.registerOscHandler(7, (data) => {
    const path = parseOsc7(data);
    if (path) cwdListeners.forEach((l) => l(id, path));
    return true;
  });
  term.onResize(({ cols, rows }) => {
    entry.lastResize = Date.now();
    void api.terminal.resize(id, cols, rows).catch(() => {});
    sizeListeners.forEach((l) => l(id, cols, rows));
  });

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // App shortcuts are handled once, at the window level.
    if (appShortcut(e, term.buffer.active.type === "alternate")) return false;

    if (e.key === "Backspace" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && !isMac && deletesWordWithAlt(id)) {
      e.preventDefault();
      term.input("\x1b\x7f"); // what Alt+Backspace sends
      return false;
    }

    const key = e.key.toLowerCase();
    const copyCombo = isMac
      ? e.metaKey && key === "c"
      : e.ctrlKey && key === "c" && (e.shiftKey || term.hasSelection());
    if (copyCombo && term.hasSelection()) {
      e.preventDefault();
      void writeText(term.getSelection()).catch(() => {});
      if (!e.shiftKey) term.clearSelection();
      return false;
    }
    const pasteCombo = isMac ? e.metaKey && key === "v" : e.ctrlKey && e.shiftKey && key === "v";
    if (pasteCombo) {
      // Returning false doesn't cancel the event, and the webview would then run its
      // own paste (WebKitGTK: Ctrl+Shift+V), which the paste listener above pastes again.
      e.preventDefault();
      void pasteInto(id);
      return false;
    }
    return true;
  });

  return term;
}

/**
 * Whether Ctrl+Backspace should be sent as Alt+Backspace, which Unix shells take
 * as "delete a word". Windows' own shells know Ctrl+Backspace already, and in
 * a program such as vim the Escape in it would mean something else.
 */
function deletesWordWithAlt(id: string): boolean {
  const shell = useStore.getState().tabs.find((t) => t.id === id)?.target.shell;
  return !runsFullScreen(id) && !["pwsh", "powershell", "cmd"].includes(shell ?? "");
}

/** True while a program such as vim or tmux has taken over the whole screen. */
export function runsFullScreen(id: string | null): boolean {
  return entries.get(id ?? "")?.term.buffer.active.type === "alternate";
}

/** True while the program running in the terminal handles mouse clicks itself. */
export function programWantsMouse(id: string): boolean {
  const mode = entries.get(id)?.term.modes.mouseTrackingMode;
  return mode !== undefined && mode !== "none";
}

export function getTerminal(id: string): Terminal | undefined {
  return entries.get(id)?.term;
}

export function disposeTerminal(id: string) {
  const e = entries.get(id);
  if (!e) return;
  e.term.dispose();
  e.host.remove();
  entries.delete(id);
}

/** Moves the terminal into `container` (opening it the first time). */
export function attachTerminal(id: string, container: HTMLElement) {
  const e = entries.get(id);
  if (!e) return;
  if (e.host.parentElement !== container) container.appendChild(e.host);
  if (!e.opened) {
    e.opened = true;
    e.term.open(e.host);
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      e.term.loadAddon(gl);
    } catch {
      /* no WebGL here (some Linux setups): xterm falls back to its DOM renderer */
    }
  }
  fitSoon(e);
}

const pendingFit = new WeakSet<Entry>();
function fitSoon(e: Entry) {
  if (pendingFit.has(e)) return;
  pendingFit.add(e);
  requestAnimationFrame(() => {
    pendingFit.delete(e);
    if (e.host.clientWidth === 0 || e.host.clientHeight === 0) return;
    try {
      e.fit.fit();
    } catch {
      /* container not measurable yet */
    }
  });
}

export function refit(id: string) {
  const e = entries.get(id);
  if (e) fitSoon(e);
}

export function focusTerminal(id: string) {
  entries.get(id)?.term.focus();
}

export function terminalSize(id: string): { cols: number; rows: number } {
  const t = entries.get(id)?.term;
  return { cols: t?.cols ?? 80, rows: t?.rows ?? 24 };
}

// Clipboard & search

// Pasted text loses control characters other than tab and line breaks. Copied web
// text can hide an "end of paste" sequence that makes the rest run as typed input.
// eslint-disable-next-line no-control-regex
const PASTE_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** The one way a block of text gets into a terminal. False if nothing was sent. */
async function guardedPaste(id: string, raw: string): Promise<boolean> {
  const targets = () =>
    [id, ...broadcastTargets(id)].map((pane) => entries.get(pane)?.term).filter((t): t is Terminal => Boolean(t));
  const panes = targets();
  const text = raw.replace(PASTE_CONTROL, "");
  if (!text || panes.length === 0) return false;

  // With bracketed paste a newline can't run the text. Otherwise ask first.
  const lines = text.replace(/\r?\n$/, "").split(/\r\n|\r|\n/).length;
  if (lines > 1 && panes.some((t) => !t.modes.bracketedPasteMode)) {
    const ok = await confirmAction({
      title: panes.length > 1 ? `Paste ${lines} lines into ${panes.length} panes?` : `Paste ${lines} lines?`,
      message:
        panes.length > 1
          ? "Each pane will run the lines as soon as they arrive. Check the text before you continue."
          : "This terminal will run each line as soon as it arrives. Check the text before you continue.",
      confirmLabel: "Paste",
    });
    if (!ok) return false;
  }
  // Each pane formats the paste for its own program.
  pasting = true;
  try {
    targets().forEach((t) => t.paste(text));
  } finally {
    pasting = false;
  }
  return true;
}

export const pasteText = guardedPaste;

export const pressEnter = (id: string) => entries.get(id)?.term.input("\r");

export async function pasteInto(id: string) {
  const text = await readText().catch(() => "");
  if (text) await guardedPaste(id, text);
}

export async function copySelection(id: string) {
  const term = entries.get(id)?.term;
  if (term?.hasSelection()) await writeText(term.getSelection()).catch(() => {});
}

export function hasSelection(id: string): boolean {
  return entries.get(id)?.term.hasSelection() ?? false;
}

export function selectAll(id: string) {
  entries.get(id)?.term.selectAll();
}

/** Everything in the terminal's scrollback, one line per line of output. */
export function terminalText(id: string): string {
  // Not the screen of a full-screen program, but what was printed before it.
  const buffer = entries.get(id)?.term.buffer.normal;
  if (!buffer) return "";
  const lines: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const row = buffer.getLine(y);
    if (!row) continue;
    // Spaces at the end only count if the line goes on in the next row.
    const text = row.translateToString(!buffer.getLine(y + 1)?.isWrapped);
    if (row.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n").trimEnd() + "\n";
}

export function clearTerminal(id: string) {
  entries.get(id)?.term.clear();
}

export interface SearchOptions {
  caseSensitive: boolean;
  regex: boolean;
}

export function findInTerminal(id: string, query: string, opts: SearchOptions, backwards = false): boolean {
  const e = entries.get(id);
  if (!e || !query) {
    e?.search.clearDecorations();
    return false;
  }
  const options = { ...opts, decorations: searchDecorations(useStore.getState().theme === "light") };
  return backwards ? e.search.findPrevious(query, options) : e.search.findNext(query, options);
}

export function clearSearch(id: string) {
  entries.get(id)?.search.clearDecorations();
}
