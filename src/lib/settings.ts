// The choices in the Settings panel.

export type CursorShape = "block" | "bar" | "underline";
export type RightClick = "paste" | "menu";

export interface Settings {
  /** A palette id from lib/theme.ts. */
  palette: string;
  /** Empty uses the system's own terminal font. */
  fontFamily: string;
  lineHeight: number;
  cursorShape: CursorShape;
  cursorBlink: boolean;
  copyOnSelect: boolean;
  rightClick: RightClick;
  scrollOnType: boolean;
  /** Lines each terminal keeps above the screen. */
  scrollback: number;
  /** Ask before closing a terminal that is in use. */
  confirmClose: boolean;
  /** Mark background tabs that have new output. */
  markActivity: boolean;
  /** Open the last tabs again at startup. */
  reopenTabs: boolean;
  /**
   * What to open at startup: the id of a saved session, or of a shell on this
   * computer. Empty shows the New tab page.
   */
  defaultSession: string;
  /** Reconnect after a dropped connection. */
  autoReconnect: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  palette: "gnome",
  fontFamily: "",
  lineHeight: 1,
  cursorShape: "bar",
  cursorBlink: true,
  copyOnSelect: true,
  rightClick: "paste",
  scrollOnType: true,
  scrollback: 10_000,
  confirmClose: true,
  markActivity: true,
  reopenTabs: false,
  defaultSession: "",
  autoReconnect: true,
};

export const SCROLLBACK_SIZES = [1_000, 10_000, 50_000, 100_000];
export const MIN_LINE_HEIGHT = 1;
export const MAX_LINE_HEIGHT = 2;

const VALID: { [K in keyof Settings]: (v: unknown) => boolean } = {
  palette: (v) => typeof v === "string",
  fontFamily: (v) => typeof v === "string",
  lineHeight: (v) => typeof v === "number" && v >= MIN_LINE_HEIGHT && v <= MAX_LINE_HEIGHT,
  cursorShape: (v) => v === "block" || v === "bar" || v === "underline",
  cursorBlink: (v) => typeof v === "boolean",
  copyOnSelect: (v) => typeof v === "boolean",
  rightClick: (v) => v === "paste" || v === "menu",
  scrollOnType: (v) => typeof v === "boolean",
  scrollback: (v) => SCROLLBACK_SIZES.includes(v as number),
  confirmClose: (v) => typeof v === "boolean",
  markActivity: (v) => typeof v === "boolean",
  reopenTabs: (v) => typeof v === "boolean",
  defaultSession: (v) => typeof v === "string",
  autoReconnect: (v) => typeof v === "boolean",
};

/** Stored settings, with the default for anything missing or not understood. */
export function cleanSettings(stored: unknown): Settings {
  if (typeof stored !== "object" || stored === null) return DEFAULT_SETTINGS;
  const known = Object.entries(stored).filter(([k, v]) => Object.hasOwn(VALID, k) && VALID[k as keyof Settings](v));
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(known) };
}
