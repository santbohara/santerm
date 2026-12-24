import { create } from "zustand";
import { cleanSettings, type Settings } from "./settings";
import type { Theme } from "./theme";
import type {
  ConnectTarget,
  FileEntry,
  HostKeyPrompt,
  LocalShell,
  Recent,
  SessionView,
  Snippet,
  TransferEvent,
  VaultInfo,
} from "./types";

export type TabStatus = "connecting" | "connected" | "closed" | "error";

export interface Tab {
  id: string;
  /** Tabs with the same group are panes of one split tab, and sit together. */
  group: string;
  title: string;
  target: ConnectTarget;
  color?: string;
  /** Colours of its own, from its session. */
  palette?: string;
  /** Where this pane starts instead of the session's folder, for a duplicated tab. */
  openIn?: string;
  status: TabStatus;
  message?: string;
  /** The connection dropped and SanTerm keeps trying to get it back. */
  retry?: boolean;
  /** Something happened here while another tab was on screen. */
  activity?: "output" | "bell";
  cols: number;
  rows: number;
  /** Bumped on every (re)connect so late "closed" events from old links are ignored. */
  generation: number;
}

/** A tab that was closed and can be opened again. */
export interface ClosedTab {
  target: ConnectTarget;
  title: string;
  color?: string;
  palette?: string;
  /** Where each of its panes was, as far as known. */
  folders: (string | undefined)[];
}

/** State of a tab that is split into panes. */
export interface SplitState {
  /** The pane to return to. */
  focused: string;
  /** A pane enlarged over the others. */
  zoomed?: string;
  /** Typing goes to every pane. */
  broadcast: boolean;
}

export type SortKey = "name" | "size" | "modified";

export interface ExplorerState {
  cwd: string;
  entries: FileEntry[];
  loading: boolean;
  error?: string;
  selection: string[];
  showHidden: boolean;
  sortKey: SortKey;
  sortDir: "asc" | "desc";
}

export const newExplorer = (): ExplorerState => ({
  cwd: "",
  entries: [],
  loading: false,
  selection: [],
  showHidden: false,
  sortKey: "name",
  sortDir: "asc",
});

export interface SecretPromptState {
  title: string;
  message: string;
  kind: "password" | "passphrase";
  rememberable: boolean;
  resolve: (answer: { value: string; remember: boolean } | null) => void;
}

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  /** Offers "Don't ask again"; called if the user agrees and ticks it. */
  dontAskAgain?: () => void;
  resolve: (ok: boolean) => void;
}

export interface TextPromptState {
  title: string;
  label: string;
  initial: string;
  confirmLabel: string;
  resolve: (value: string | null) => void;
}

export interface Toast {
  id: number;
  kind: "error" | "info" | "success";
  text: string;
}

export type SettingsPage = "appearance" | "behavior" | "security";

export type Panel = "sessions" | "files" | "snippets" | "shortcuts" | "settings";

interface State {
  sessions: SessionView[];
  /** Servers connected to before without being saved, newest first. */
  recents: Recent[];
  snippets: Snippet[];
  /** The saved data has been read, for the first time in this run. */
  loaded: boolean;
  /** Shells found on this computer. */
  localShells: LocalShell[];
  windowsBuild?: number;
  tabs: Tab[];
  activeTabId: string | null;
  /** Newest first. */
  closedTabs: ClosedTab[];
  /** Keyed by group. */
  splits: Record<string, SplitState>;
  /** The sidebar was closed to make room for six or more panes. */
  sidebarHiddenForSplit: boolean;
  explorers: Record<string, ExplorerState>;
  transfers: TransferEvent[];
  /**
   * The "New tab" dashboard, shown as a tab next to the terminals: `active` is
   * on screen, `background` waits in the tab bar. Terminals keep running under it.
   */
  newTab: "closed" | "active" | "background";

  /** `null` until the backend has answered. Everything saved is hidden unless it is open. */
  vault: VaultInfo | null;
  settingsPage: SettingsPage;
  /** Lock after this many idle minutes (password mode only); 0 = never. */
  autoLockMinutes: number;
  /** The file browser goes to the folder the terminal is in. */
  followTerminal: boolean;

  panel: Panel;
  sidebarOpen: boolean;
  sidebarWidth: number;
  themeChoice: ThemeChoice;
  /** What is on screen: the choice, or what the system uses. */
  theme: Theme;
  settings: Settings;
  /** The list of open tabs at the top right. */
  tabListOpen: boolean;
  searchOpenFor: string | null;
  /** The Sessions panel should take the keyboard into its search box. */
  sessionSearch: boolean;

  /**
   * `session` edits a saved session. `tabId` saves an open (unsaved) tab, and
   * `recent` saves a recent connection, each as a new session prefilled from it.
   * `shell` starts a new session for a shell on this computer.
   */
  sessionEditor: { session?: SessionView; tabId?: string; recent?: Recent; shell?: string } | null;
  snippetEditor: { snippet?: Snippet } | null;
  importOpen: boolean;
  secretPrompt: SecretPromptState | null;
  confirm: ConfirmState | null;
  textPrompt: TextPromptState | null;
  hostKeys: HostKeyPrompt[];
  toasts: Toast[];
}

function read<T>(key: string, fallback: T, valid: (v: unknown) => boolean): T {
  try {
    const raw = localStorage.getItem(`santerm.${key}`);
    if (raw === null) return fallback;
    const value = JSON.parse(raw);
    return valid(value) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

export function persist(key: string, value: unknown) {
  try {
    localStorage.setItem(`santerm.${key}`, JSON.stringify(value));
  } catch {
    /* preferences just won't persist */
  }
}

export const systemTheme = (): Theme => (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark");

export type ThemeChoice = Theme | "system";

export function setTheme(themeChoice: ThemeChoice) {
  persist("theme", themeChoice);
  useStore.setState({ themeChoice, theme: themeChoice === "system" ? systemTheme() : themeChoice });
}

const savedTheme = read<ThemeChoice>("theme", "system", (v) => v === "dark" || v === "light" || v === "system");

export const useStore = create<State>(() => ({
  sessions: [],
  recents: [],
  snippets: [],
  loaded: false,
  localShells: [],
  tabs: [],
  activeTabId: null,
  closedTabs: [],
  splits: {},
  sidebarHiddenForSplit: false,
  explorers: {},
  transfers: [],
  newTab: "closed",

  vault: null,
  settingsPage: "appearance",
  autoLockMinutes: read("autoLock", 0, (v) => v === 0 || v === 5 || v === 15 || v === 30 || v === 60),
  followTerminal: read("followTerminal", false, (v) => typeof v === "boolean"),

  // Always start on Sessions; the last panel is not restored.
  panel: "sessions",
  sidebarOpen: read("sidebarOpen", true, (v) => typeof v === "boolean"),
  sidebarWidth: read("sidebarWidth", 300, (v) => typeof v === "number" && v >= 220 && v <= 700),
  themeChoice: savedTheme,
  theme: savedTheme === "system" ? systemTheme() : savedTheme,
  settings: cleanSettings(read<unknown>("settings", null, () => true)),
  tabListOpen: false,
  searchOpenFor: null,
  sessionSearch: false,

  sessionEditor: null,
  snippetEditor: null,
  importOpen: false,
  secretPrompt: null,
  confirm: null,
  textPrompt: null,
  hostKeys: [],
  toasts: [],
}));

export function changeSettings(patch: Partial<Settings>) {
  const settings = { ...useStore.getState().settings, ...patch };
  persist("settings", settings);
  useStore.setState({ settings });
}

/** Shows a panel, or closes the sidebar if that panel is already showing. */
export function choosePanel(id: Panel) {
  const { panel, sidebarOpen } = useStore.getState();
  const next = id === panel && sidebarOpen ? { sidebarOpen: false } : { panel: id, sidebarOpen: true };
  // Choosing for yourself overrides the sidebar hiding for a crowded split.
  useStore.setState({ ...next, sidebarHiddenForSplit: false });
}

export const getTab = (id: string) => useStore.getState().tabs.find((t) => t.id === id);

export function patchTab(id: string, patch: Partial<Tab>) {
  useStore.setState((s) => {
    const tabs = s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t));
    // Files only apply to a live session, so show Sessions when it ends or fails.
    // While reconnecting it may be back in a moment, so leave the sidebar alone.
    const ended = (patch.status === "closed" || patch.status === "error") && !patch.retry;
    return ended && s.activeTabId === id && s.panel === "files" ? { tabs, panel: "sessions" as const } : { tabs };
  });
}

export function patchExplorer(id: string, patch: Partial<ExplorerState>) {
  useStore.setState((s) => {
    const current = s.explorers[id];
    if (!current) return s;
    return { explorers: { ...s.explorers, [id]: { ...current, ...patch } } };
  });
}
